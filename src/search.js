// Search takes a starting point: a genre ("drill"), a place ("detroit",
// "germany"), a year, or anything Wikipedia knows that has a genre: an artist,
// a DJ, a label, an album, a club night ("pirate station 2013").

const NOW = new Date().getFullYear();
const YEAR = /\b(19\d\d|20[0-2]\d)\b/;
const fold = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '');
export const norm = (text) => fold(text).toLowerCase().replace(/[-–]/g, ' ').replace(/\s+/g, ' ').trim();
// text as plain words with a space either side, for whole-word matching
const spaced = (text) => ' ' + fold(text).toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim() + ' ';

export function parseQuery(raw) {
  const m = raw.match(YEAR);
  return { text: norm(raw.replace(YEAR, ' ')), year: m ? Number(m[1]) : null };
}

// Genres whose name matches the typed text, best first.
export function rankGenres(genres, text, limit = 7) {
  if (!text) return [];
  const scored = [];
  for (const g of genres) {
    if (!g.year) continue;
    const name = norm(g.name);
    let rank;
    if (name === text) rank = 0;
    else if (name.startsWith(text)) rank = 1;
    else if (name.includes(' ' + text)) rank = 2;
    else if (name.includes(text)) rank = 3;
    else continue;
    scored.push([rank, -g.pop, g]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return scored.slice(0, limit).map((s) => s[2]);
}

// ---------- places ----------

// Countries the infoboxes spell several ways: [what people type, what to look for, label].
const COUNTRIES = [
  [['uk', 'u k', 'britain', 'great britain', 'united kingdom', 'british'],
    ['united kingdom', 'uk', 'u k', 'england', 'scotland', 'wales', 'northern ireland', 'britain'], 'United Kingdom'],
  [['usa', 'us', 'u s', 'u s a', 'america', 'american', 'united states', 'the states'],
    ['united states', 'u s', 'us', 'usa'], 'United States'],
  [['russia', 'russian', 'ussr', 'soviet', 'soviet union'], ['russia', 'soviet union', 'ussr'], 'Russia'],
  [['netherlands', 'the netherlands', 'holland', 'dutch'], ['netherlands'], 'Netherlands'],
  [['korea', 'korean', 'south korea'], ['korea'], 'Korea'],
];
const DEMONYMS = {
  german: 'germany', french: 'france', jamaican: 'jamaica', brazilian: 'brazil', japanese: 'japan',
  italian: 'italy', spanish: 'spain', swedish: 'sweden', norwegian: 'norway', belgian: 'belgium',
  cuban: 'cuba', nigerian: 'nigeria', irish: 'ireland', canadian: 'canada', australian: 'australia',
  mexican: 'mexico', indian: 'india', chinese: 'china', greek: 'greece', turkish: 'turkey',
  polish: 'poland', portuguese: 'portugal', finnish: 'finland', danish: 'denmark', estonian: 'estonia',
  ukrainian: 'ukraine', english: 'england', scottish: 'scotland', welsh: 'wales', haitian: 'haiti',
  colombian: 'colombia', argentine: 'argentina', ghanaian: 'ghana', 'south african': 'south africa',
};
// words in "early 1990s, southern United States" that are not places
const NOT_PLACES = new Set(['early', 'late', 'mid', 'century', 'and', 'the', 'from', 'origins', 'present',
  'new', 'south', 'north', 'east', 'west', 'southern', 'northern', 'eastern', 'western', 'city', 'states']);

const whereWords = new WeakMap();

// Genres that started in a place, biggest first. The place is whatever the
// genre's infobox names: a country, a state, a city, a neighbourhood.
export function placeMatch(genres, text) {
  const key = spaced(text).trim();
  const country = COUNTRIES.find((c) => c[0].includes(key));
  const terms = country ? country[1] : [DEMONYMS[key] || key];
  if (!country && (terms[0].length < 3 || NOT_PLACES.has(terms[0]))) return null;
  const hits = [];
  for (const g of genres) {
    if (!g.year || !g.where) continue;
    if (!whereWords.has(g)) whereWords.set(g, spaced(g.where));
    const where = whereWords.get(g);
    if (terms.some((t) => where.includes(` ${t} `))) hits.push(g);
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.pop - a.pop);
  const label = country ? country[2] : terms[0].replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  return { label, ids: hits.map((g) => g.id) };
}

// ---------- everything else: ask Wikipedia ----------

const API = 'https://en.wikipedia.org/w/api.php?format=json&formatversion=2&origin=*&action=query';

async function wiki(params) {
  const res = await fetch(`${API}&${params}`);
  if (!res.ok) throw new Error(`Wikipedia answered ${res.status}`);
  return res.json();
}

// The id a genre article gets in data/genres.json (see slug() in tools/build_data.py).
function slug(title) {
  let name = title.replace(/_/g, ' ').replace(/\s*\([^)]*\)$/, '').trim();
  if (name.split(' ').length > 1) name = name.replace(/\s+music$/i, '');
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// The genre named earliest in a piece of text; longer names win a tie, so
// "drum and bass" beats "bass".
function genreIn(text, genres) {
  const hay = spaced(text);
  let best = null;
  for (const g of genres) {
    const name = norm(g.name);
    if (name.length < 4) continue;
    const at = hay.indexOf(' ' + name + ' ');
    if (at < 0) continue;
    if (!best || at < best.at || (at === best.at && name.length > best.len)) best = { g, at, len: name.length };
  }
  return best && best.g;
}

// What Wikipedia has for the text, as candidates with genres we can place:
// { title, name, desc, artist, genres, years, year }. Artists (and bands, DJs)
// carry the years they were active; albums and songs the year they came out.
export async function lookup(text, allGenres) {
  const genres = allGenres.filter((g) => g.year);
  const byId = new Map(genres.map((g) => [g.id, g]));
  const data = await wiki(`generator=search&gsrlimit=6&gsrsearch=${encodeURIComponent(text)}`
    + '&prop=revisions|description|extracts&rvprop=content&rvslots=main&rvsection=0&exintro=1&explaintext=1&exlimit=6');
  const pages = (data.query?.pages || []).sort((a, b) => a.index - b.index).map((page) => {
    const source = page.revisions?.[0]?.slots?.main?.content || '';
    // the infobox's "genre" field, up to the next field
    const field = source.match(/\|\s*genres?\s*=([\s\S]*?)(?=\n\s*\|\s*[a-z_ ]+\s*=|\n\s*\}\})/i);
    const links = field ? [...field[1].matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim()) : [];
    return { page, source, links };
  });

  // links can be redirects ("EDM"): ask where the unknown ones lead
  const unknown = [...new Set(pages.flatMap((p) => p.links).filter((l) => !byId.has(slug(l))))].slice(0, 50);
  const leadsTo = new Map();
  if (unknown.length) {
    try {
      const q = (await wiki(`redirects=1&titles=${encodeURIComponent(unknown.join('|'))}`)).query || {};
      const step = new Map([...(q.normalized || []), ...(q.redirects || [])].map((r) => [r.from, r.to]));
      for (const link of unknown) {
        let at = link;
        for (let i = 0; i < 4 && step.has(at); i++) at = step.get(at);
        leadsTo.set(link, at);
      }
    } catch { /* direct links still work */ }
  }

  const out = [];
  for (const { page, source, links } of pages) {
    const found = [];
    for (const link of links) {
      const g = byId.get(slug(link)) || byId.get(slug(leadsTo.get(link) || ''));
      if (g && !found.includes(g)) found.push(g);
    }
    if (!found.length) continue;
    const active = source.match(/\|\s*years[_ ]active\s*=([^\n]*)/i);
    let years = null;
    if (active) {
      const named = (active[1].match(/\b(?:19|20)\d\d\b/g) || []).map(Number);
      const ongoing = /present|now|[–-]\s*(?:<|$|\})/i.test(active[1]);
      if (named.length) years = [named[0], ongoing ? NOW : named[named.length - 1]];
    }
    const released = source.match(/\|\s*released\s*=[^\n]*?\b((?:19|20)\d\d)\b/i);
    out.push({
      title: page.title,
      name: page.title.replace(/\s*\([^)]*\)$/, ''),
      desc: page.description || '',
      // a festival or label also has "years active", but no records of its own to play
      artist: /\{\{\s*Infobox (?:musical artist|person)/i.test(source),
      genres: found,
      years,
      year: released ? Number(released[1]) : null,
    });
  }
  if (out.length) return out.slice(0, 4);

  // No infobox to go on: read a genre out of the first paragraph instead, but
  // only on a page that is about what was typed. Search always returns
  // something, and most first paragraphs mention some genre ("Latin").
  const asked = norm(text);
  for (const { page } of pages) {
    const title = norm(page.title);
    if (!title.includes(asked) && !asked.includes(title)) continue;
    const g = genreIn(page.extract || '', genres);
    if (g) return [{ title: page.title, name: page.title, desc: page.description || '', artist: false, genres: [g], years: null, year: null }];
  }
  return [];
}
