// Finds something to play for "this genre, this year", with no API keys.
// MusicBrainz knows which recordings are tagged with a genre and when they came
// out; iTunes has a 30-second preview for most of them.

const found = new Map();
const STORE = 'rails.tracks';
let limited = false; // iTunes has just refused a search: about 20 a minute are allowed

function remember(key, list) {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) || '{}');
    all[key] = list;
    const keys = Object.keys(all);
    for (const old of keys.slice(0, Math.max(0, keys.length - 300))) delete all[old];
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch { /* storage full or off: the lookup just repeats next time */ }
}

function recall(key) {
  try { return JSON.parse(localStorage.getItem(STORE) || '{}')[key] || null; } catch { return null; }
}

async function getJSON(url, ms = 7000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const fold = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const loose = (text) => fold(text).toLowerCase().replace(/[^a-z0-9]+/g, '');

// Songs with a preview from an iTunes request. Never ask with media=music:
// iTunes then answers an iPhone with a redirect into the Music app
// (musics://), which a page cannot follow.
async function itunes(path) {
  let data;
  try {
    data = await getJSON(`https://itunes.apple.com/${path}`);
  } catch (err) {
    if (/HTTP (403|429)/.test(err.message)) limited = true;
    throw err;
  }
  return (data.results || []).filter((r) => r.previewUrl);
}

const asTrack = (r) => ({
  title: r.trackName,
  artist: r.artistName,
  year: Number(String(r.releaseDate || '').slice(0, 4)) || null,
  art: (r.artworkUrl100 || '').replace('100x100', '300x300'),
  preview: r.previewUrl,
});

async function previews(term, limit) {
  return (await itunes(`search?entity=song&limit=${limit}&term=${encodeURIComponent(term)}`)).map(asTrack);
}

const byArtist = (name) => itunes(`search?entity=song&attribute=artistTerm&limit=200&term=${encodeURIComponent(name)}`);

function commonest(values) {
  const count = new Map();
  for (const v of values) count.set(v, (count.get(v) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]);
}

// How iTunes spells an artist: it forgives typos ("boris brecha") that
// Wikipedia's search does not.
export async function spelling(text) {
  const [top] = commonest((await byArtist(text)).map((r) => r.artistName));
  return top && top[1] >= 3 ? top[0] : null;
}

// An artist's records, most popular first. Two artists can share a name
// (there are two Tommy Cashes): `hints` are genre words that tell them apart.
export async function findArtist(name, hints = []) {
  const words = (text) => fold(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const wanted = new Set(hints.flatMap(words));
  const groups = new Map();
  for (const r of await byArtist(name)) {
    if (!groups.has(r.artistId)) groups.set(r.artistId, []);
    groups.get(r.artistId).push(r);
  }
  const rated = [...groups].map(([id, songs]) => ({
    id,
    songs,
    named: loose(commonest(songs.map((r) => r.artistName))[0][0]).includes(loose(name)),
    fits: songs.some((r) => words(r.primaryGenreName || '').some((w) => wanted.has(w))),
  })).sort((a, b) => b.named - a.named || b.fits - a.fits || b.songs.length - a.songs.length);
  const best = rated[0];
  if (!best || !best.named) return null; // nobody by that name: better silence than a stranger's records
  let more = [];
  try { more = await itunes(`lookup?id=${best.id}&entity=song&limit=200`); } catch { /* the search results will do */ }
  const seen = new Set();
  const tracks = [];
  for (const r of [...best.songs, ...more]) {
    const key = loose(r.trackName || '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    tracks.push(asTrack(r));
  }
  return { tracks, genreNames: commonest(best.songs.map((r) => r.primaryGenreName).filter(Boolean)).map((c) => c[0]) };
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// Preview files fetched ahead of need. The scene measures them, and the player
// can start one at once from memory, which is what lets a phone with its
// screen off go on to the next record without waiting on the network.
const files = new Map();  // preview url -> Promise of its bytes, or of null
const ready = new Map();  // preview url -> a local address for those bytes
let current = '';         // what the player is on: never thrown away

export function previewFile(url) {
  if (!files.has(url)) {
    files.set(url, fetch(url).then((res) => (res.ok ? res.arrayBuffer() : null)).catch(() => null).then((file) => {
      if (!file) files.delete(url); // a bad moment: ask again next time
      return file;
    }));
    for (const old of [...files.keys()].slice(0, Math.max(0, files.size - 8))) {
      if (ready.has(old) && ready.get(old) === current) continue;
      files.delete(old);
      if (ready.has(old)) URL.revokeObjectURL(ready.get(old));
      ready.delete(old);
    }
  }
  return files.get(url);
}

// Have a track's sound in hand before it is asked for.
export function warm(track) {
  const url = track.preview;
  previewFile(url).then((file) => {
    if (file && files.has(url) && !ready.has(url)) ready.set(url, URL.createObjectURL(new Blob([file], { type: 'audio/mp4' })));
  });
}

// MusicBrainz turns anonymous callers away with "busy" quite often; a second
// try a moment later usually gets through.
async function musicbrainz(kind, query) {
  const url = `https://musicbrainz.org/ws/2/${kind}?fmt=json&limit=40&query=${encodeURIComponent(query)}`;
  for (let attempt = 0; ; attempt++) {
    try {
      return await getJSON(url, 5000);
    } catch (err) {
      if (attempt === 2) throw err;
      await pause(1300);
    }
  }
}

// Albums and recordings people tagged with exactly this genre, first released
// that year. Albums come first: far more of them carry genre tags.
async function tagged(name, year) {
  const tag = name.toLowerCase().replace(/-/g, ' ');
  const query = `tag:"${tag}" AND firstreleasedate:${year}`;
  // the search matches loosely ("drill" finds "drill and bass"): keep exact tags only
  const exact = (rows) => (rows || [])
    .filter((r) => (r.tags || []).some((t) => t.name.toLowerCase() === tag))
    .map((r) => ({ title: r.title, artist: r['artist-credit']?.[0]?.name }))
    .filter((r) => r.artist && r.artist !== 'Various Artists');
  const out = exact((await musicbrainz('release-group', query))['release-groups']);
  if (out.length < 3) {
    await pause(1100); // MusicBrainz asks for one request a second
    try { out.push(...exact((await musicbrainz('recording', query)).recordings)); } catch { /* albums will do */ }
  }
  return out;
}

// Tracks for a genre and year, best first. `sure` marks ones a person tagged
// with the genre; the rest are a text match and can be off. The list carries
// `limited` when it is empty only because iTunes refused the searches.
export function tracksFor(genre, year) {
  const key = `${genre.id}|${year}`;
  if (found.has(key)) return found.get(key);
  const kept = recall(key);
  if (kept) {
    found.set(key, Promise.resolve(kept));
    return found.get(key);
  }
  const work = (async () => {
    const out = [];
    limited = false;
    try {
      const releases = await tagged(genre.name, year);
      // iTunes allows about 20 searches a minute, so look up only a few
      for (const rel of releases.slice(0, 3)) {
        try {
          const hit = (await previews(`${rel.artist} ${rel.title}`, 8)).find((h) => loose(h.artist).includes(loose(rel.artist).slice(0, 8)));
          if (hit && !out.some((o) => o.preview === hit.preview)) out.push({ ...hit, year, sure: true });
        } catch { /* one miss is fine */ }
        if (out.length >= 2) break;
      }
    } catch { /* MusicBrainz is often busy: fall through */ }
    if (out.length < 2) {
      try {
        const hits = await previews(`${genre.name} ${year}`, 50);
        out.push(...hits.filter((h) => h.year && Math.abs(h.year - year) <= 1).slice(0, 6));
      } catch { /* fall through */ }
    }
    if (!out.length) {
      try {
        const hits = await previews(genre.name, 50);
        hits.sort((a, b) => Math.abs((a.year || 0) - year) - Math.abs((b.year || 0) - year));
        out.push(...hits.slice(0, 5));
      } catch { /* nothing to play */ }
    }
    if (out.length) remember(key, out);
    else {
      found.delete(key); // a miss may be a bad moment: look again next time
      out.limited = limited;
    }
    return out;
  })();
  found.set(key, work);
  return work;
}

// A tenth of a second of silence. Playing it inside a tap is what lets an
// iPhone play real tracks later, when they arrive outside any tap.
function silence() {
  const samples = 800;
  const bytes = new Uint8Array(44 + samples).fill(128);
  const view = new DataView(bytes.buffer);
  const text = (at, word) => [...word].forEach((ch, i) => { bytes[at + i] = ch.charCodeAt(0); });
  text(0, 'RIFF'); view.setUint32(4, 36 + samples, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  text(36, 'data'); view.setUint32(40, samples, true);
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
}

// One audio element for the whole page. onChange reports what it is really
// doing: 'playing', 'loading', 'paused', 'ended', 'failed' (this preview will
// not load) or 'blocked' (the browser refused: sound needs another tap).
export class Player {
  constructor(onChange) {
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.setAttribute('playsinline', '');
    this.on = false; // the listener has turned sound on
    this.track = null;
    this.quiet = silence();
    this.onChange = onChange;
    const mine = () => this.track && (this.audio.src === this.track.preview || this.audio.src === ready.get(this.track.preview));
    const real = (state) => () => { if (mine()) this.onChange(state); };
    this.audio.addEventListener('ended', real('ended'));
    this.audio.addEventListener('playing', real('playing'));
    this.audio.addEventListener('waiting', real('loading'));
    this.audio.addEventListener('pause', real('paused'));
    this.audio.addEventListener('error', () => {
      if (!mine()) return;
      if (this.audio.src === this.track.preview) return this.onChange('failed');
      // the copy in memory would not play: go back to the address it came from
      ready.delete(this.track.preview);
      if (this.on) this.start(this.track.preview);
    });
  }

  get playing() { return this.on && !this.audio.paused && !!this.track; }

  // Whether this very track is coming out of the speaker now.
  sounding(track) { return this.playing && this.track === track; }

  // The fetched copy if there is one, unless the original is already loaded.
  source(track) {
    const file = ready.get(track.preview);
    return !file || this.audio.src === track.preview ? track.preview : file;
  }

  start(src) {
    if (this.audio.src !== src) this.audio.src = src;
    current = src;
    const started = this.audio.play();
    if (!started) return;
    started.catch((err) => {
      // AbortError only means a newer track took over
      if (err.name === 'NotAllowedError') this.onChange('blocked');
    });
  }

  // Must be called from a tap: browsers only let a page make sound after one.
  // Something is played right here, silence if no track is ready, so that the
  // element is allowed to play whatever comes next.
  switchOn() {
    this.on = true;
    this.start(this.track ? this.source(this.track) : this.quiet);
    if (this.track) this.onChange('loading');
  }

  switchOff() {
    this.on = false;
    this.audio.pause();
  }

  play(track) {
    this.track = track;
    if (!this.on || !track) return;
    this.onChange('loading');
    this.start(this.source(track));
  }

  stop() {
    this.track = null;
    this.audio.pause();
  }
}
