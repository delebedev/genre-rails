#!/usr/bin/env python3
"""Build data/genres.json from Wikipedia's "Infobox music genre".

Every genre article carries an infobox naming its stylistic origins, when and
where it started, and what it led to. This script reads those infoboxes and
writes one flat list the page can lay out as rails through time.

Standard library only. Responses are cached in .cache/, so a re-run is offline.
Wikipedia throttles anonymous scripts hard, so the first full run takes a while;
--partial builds from whatever is already cached, without waiting.
Usage: python3 tools/build_data.py [--refresh] [--partial]
"""
import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache"
OUT = ROOT / "data" / "genres.json"
API = "https://en.wikipedia.org/w/api.php"
UA = "genre-rails-build/0.1 (static data build)"
REFRESH = "--refresh" in sys.argv
PARTIAL = "--partial" in sys.argv


class Missing(Exception):
    """Not cached, and --partial says not to wait for the network."""


def get(url, params, pause=0.6, always=False):
    """GET JSON with an on-disk cache keyed by the full request."""
    full = url + "?" + urllib.parse.urlencode(params)
    path = CACHE / (hashlib.sha1(full.encode()).hexdigest() + ".json")
    if path.exists() and not REFRESH:
        return json.loads(path.read_text())
    if PARTIAL and not always:
        raise Missing(full)
    for attempt in range(6):
        try:
            req = urllib.request.Request(full, headers={"User-Agent": UA, "Accept": "application/sparql-results+json, application/json"})
            with urllib.request.urlopen(req, timeout=90) as res:
                data = json.loads(res.read().decode())
            break
        except Exception as err:  # network hiccup or throttle: back off and retry
            if attempt == 5:
                raise
            wait = 15 * (attempt + 1)
            if isinstance(err, urllib.error.HTTPError) and err.headers.get("Retry-After", "").isdigit():
                wait = min(120, max(wait, int(err.headers["Retry-After"]) + 1))
            print(f"  {err!r}: waiting {wait}s", file=sys.stderr, flush=True)
            time.sleep(wait)
    CACHE.mkdir(exist_ok=True)
    path.write_text(json.dumps(data))
    time.sleep(pause)
    return data


def chunks(items, size):
    items = list(items)
    for i in range(0, len(items), size):
        yield items[i:i + size]


def genre_titles():
    """Every article that uses the genre infobox."""
    titles, cont = [], {}
    while True:
        data = get(API, {"action": "query", "list": "embeddedin", "eititle": "Template:Infobox music genre",
                         "einamespace": 0, "eilimit": 500, "format": "json", **cont})
        titles += [p["title"] for p in data["query"]["embeddedin"]]
        if "continue" not in data:
            return titles
        cont = data["continue"]


def lead_wikitext(titles):
    """Lead section wikitext per title."""
    out = {}
    for batch in chunks(titles, 50):
        try:
            data = get(API, {"action": "query", "prop": "revisions", "rvprop": "content", "rvslots": "main",
                             "rvsection": 0, "titles": "|".join(batch), "format": "json", "formatversion": 2})
        except Missing:
            continue
        for page in data["query"]["pages"]:
            revs = page.get("revisions")
            if revs:
                out[page["title"]] = revs[0]["slots"]["main"]["content"]
    return out


def resolve(titles):
    """Map link targets to canonical article titles (follows redirects)."""
    out = {}
    for batch in chunks(sorted(titles), 50):
        try:
            data = get(API, {"action": "query", "redirects": 1, "titles": "|".join(batch),
                             "format": "json", "formatversion": 2})
        except Missing:
            out.update((t, t) for t in batch)
            continue
        q = data["query"]
        step = {}
        for key in ("normalized", "redirects"):
            for r in q.get(key, []):
                step[r["from"]] = r["to"]
        for t in batch:
            seen = t
            for _ in range(4):
                if seen not in step:
                    break
                seen = step[seen]
            out[t] = seen
    return out


def infobox(text):
    """Parameters of the genre infobox as {name: raw value}."""
    start = re.search(r"\{\{\s*Infobox music genre", text, re.I)
    if not start:
        return {}
    depth, i, end = 0, start.start(), len(text)
    while i < len(text) - 1:
        two = text[i:i + 2]
        if two == "{{":
            depth += 1
            i += 2
        elif two == "}}":
            depth -= 1
            i += 2
            if depth == 0:
                end = i
                break
        else:
            i += 1
    body = text[start.end():end - 2]
    # split on top-level pipes only
    parts, depth, cur = [], 0, []
    i = 0
    while i < len(body):
        two = body[i:i + 2]
        if two in ("{{", "[["):
            depth += 1
            cur.append(two)
            i += 2
        elif two in ("}}", "]]"):
            depth -= 1
            cur.append(two)
            i += 2
        elif body[i] == "|" and depth == 0:
            parts.append("".join(cur))
            cur = []
            i += 1
        else:
            cur.append(body[i])
            i += 1
    parts.append("".join(cur))
    params = {}
    for part in parts:
        if "=" in part:
            key, value = part.split("=", 1)
            params[key.strip().lower().replace(" ", "_")] = value.strip()
    return params


LINK = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]")
STRIP = re.compile(r"<ref[^>]*/>|<ref[^>]*>.*?</ref>|<!--.*?-->", re.S)
CENTURY = re.compile(r"(early|mid|late)?[\s-]*(\d{1,2})(?:st|nd|rd|th)[\s-]+century", re.I)
DECADE = re.compile(r"(early|mid|late)?[\s-]*(?:to[\s-]+(?:early|mid|late)[\s-]+)?((?:1[5-9]|20)\d0)s", re.I)
YEAR = re.compile(r"\b((?:1[5-9]|20)\d\d)\b")


def links(value):
    return [m.group(1).strip().replace("_", " ") for m in LINK.finditer(STRIP.sub("", value or ""))]


def plain(value):
    """Infobox value as readable text."""
    text = STRIP.sub("", value or "")
    text = re.sub(r"\{\{(?:hlist|flatlist|plainlist|ubl|unbulleted list)\s*\|?", "", text, flags=re.I)
    text = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", text)
    text = re.sub(r"\{\{[^{}|]*\|([^{}]*)\}\}", r"\1", text)
    text = re.sub(r"[{}]|'''?|<[^>]+>", " ", text)
    text = re.sub(r"\s*[*|]\s*", ", ", text)
    return re.sub(r"\s+", " ", text).strip(" ,")


def origin_year(value):
    """First date named in a "cultural origins" field, as a year."""
    text = STRIP.sub("", value or "")
    found = []
    for m in DECADE.finditer(text):
        shift = {"early": 1, "mid": 5, "late": 8}.get((m.group(1) or "").lower(), 3)
        found.append((m.start(), int(m.group(2)) + shift))
    for m in CENTURY.finditer(text):
        shift = {"early": 10, "mid": 50, "late": 85}.get((m.group(1) or "").lower(), 50)
        found.append((m.start(), (int(m.group(2)) - 1) * 100 + shift))
    for m in YEAR.finditer(text):
        # a bare year not already read as part of a decade ("1990s")
        if not text[m.end():m.end() + 1] == "s":
            found.append((m.start(), int(m.group(1))))
    return min(found)[1] if found else None


def popularity():
    """How many artists DBpedia files under each genre: a rough size."""
    query = ("SELECT ?g (COUNT(?a) AS ?n) WHERE { ?a dbo:genre ?g . ?g a dbo:MusicGenre } "
             "GROUP BY ?g ORDER BY DESC(?n) LIMIT 10000")
    data = get("https://dbpedia.org/sparql", {"query": query, "format": "application/sparql-results+json"}, always=True)
    out = {}
    for row in data["results"]["bindings"]:
        name = urllib.parse.unquote(row["g"]["value"].rsplit("/", 1)[1]).replace("_", " ")
        out[name] = int(row["n"]["value"])
    return out


def display(title):
    """Article title as a genre name: "Grime music" -> "Grime", "Drill (music genre)" -> "Drill"."""
    name = re.sub(r"\s*\([^)]*\)$", "", title)
    return re.sub(r"\s+music$", "", name, flags=re.I) if len(name.split()) > 1 else name


def slug(title):
    return re.sub(r"[^a-z0-9]+", "-", display(title).lower()).strip("-")


def main():
    titles = genre_titles()
    print(f"{len(titles)} articles use the genre infobox")
    texts = lead_wikitext(titles)
    boxes = {t: infobox(texts.get(t, "")) for t in titles}

    raw = {}
    targets = set()
    for title, box in boxes.items():
        fields = {
            "origins": links(box.get("stylistic_origins")),
            "sub": links(box.get("subgenres")),
            "deriv": links(box.get("derivatives")) + links(box.get("fusiongenres")),
        }
        raw[title] = fields
        targets.update(*fields.values())
    known = set(titles)
    # only names that are not already article titles need a redirect lookup
    canon = resolve(targets - known)
    pop_raw = popularity()
    big = sorted(pop_raw, key=pop_raw.get, reverse=True)[:2000]
    pop_canon = resolve(set(big) - known)
    pop = {}
    for name, n in pop_raw.items():
        key = pop_canon.get(name, name)
        pop[key] = pop.get(key, 0) + n

    # what each infobox says, as article titles, in the order the infobox lists them
    said = {t: {"origins": [], "sub": [], "deriv": []} for t in titles}
    for title, fields in raw.items():
        for kind, names in fields.items():
            for name in names:
                other = canon.get(name, name)
                if other in known and other != title and other not in said[title][kind]:
                    said[title][kind].append(other)
    # a genre's parents: its own origins first, then whoever lists it as a subgenre or derivative
    parents = {t: list(said[t]["origins"]) for t in titles}
    for title in titles:
        for child in said[title]["sub"] + said[title]["deriv"]:
            if title not in parents[child]:
                parents[child].append(title)

    genres = []
    for title in titles:
        box = boxes[title]
        genres.append({
            "id": slug(title),
            "name": display(title),
            "wiki": title,
            "year": origin_year(box.get("cultural_origins")),
            "where": plain(box.get("cultural_origins"))[:140],
            "pop": pop.get(title, 0),
            "parents": [slug(p) for p in parents[title]],
            "origins": [slug(p) for p in said[title]["origins"]],
            "sub": [slug(p) for p in said[title]["sub"]],
            "deriv": [slug(p) for p in said[title]["deriv"]],
        })
    # two articles can collapse to one id; keep the bigger
    by_id = {}
    for g in sorted(genres, key=lambda g: -g["pop"]):
        by_id.setdefault(g["id"], g)
    genres = sorted(by_id.values(), key=lambda g: (g["year"] or 9999, g["name"]))
    for g in genres:
        # An origin cannot be much younger than what came out of it: such links are
        # infobox noise. A few years of slack, because the dates are loose.
        g["parents"] = [p for p in dict.fromkeys(g["parents"]) if p in by_id and p != g["id"]
                        and not (g["year"] and by_id[p]["year"] and by_id[p]["year"] > g["year"] + 3)]
        for kind in ("origins", "sub", "deriv"):
            g[kind] = [p for p in dict.fromkeys(g[kind]) if p in by_id and p != g["id"]]

    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(genres, ensure_ascii=False, separators=(",", ":")))
    dated = [g for g in genres if g["year"]]
    linked = [g for g in genres if g["parents"]]
    print(f"{len(genres)} genres, {len(dated)} dated, {len(linked)} with a parent, "
          f"{sum(len(g['parents']) for g in genres)} links -> {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
