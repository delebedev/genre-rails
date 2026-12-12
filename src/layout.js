// Turns the genre list into rails: one lane per genre, running from the year it
// started down to now, branching off the lane of the genre it mostly came from.

export const YEAR0 = 1900;
export const YEAR1 = 2027;
const EARLY = 0.4; // years before 1950 are squeezed: little is dated precisely there

// Time is measured in "units": one per year from 1950 on, EARLY per year before.
export function timeU(year) {
  const y = Math.max(YEAR0, Math.min(YEAR1, year));
  return y < 1950 ? (y - YEAR0) * EARLY : 50 * EARLY + (y - 1950);
}

export function yearAtU(u) {
  const split = 50 * EARLY;
  return u < split ? YEAR0 + u / EARLY : 1950 + (u - split);
}

const INKS = ['#c5412b', '#dba520', '#1f7f78', '#22305a', '#d9708f', '#2f7d3e', '#7a3fb0',
  '#e06a1b', '#0f8fa8', '#8a5a2b', '#b0306a', '#3a86c8'];

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l * 100];
  const s = d / (l > 0.5 ? 2 - max - min : max + min);
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}

const plain = (g) => ' ' + g.name.toLowerCase().replace(/[-–]/g, ' ');

// Infobox dates are loose: jungle and drum and bass are both "early 1990s". A
// genre that names another as its origin is placed after it, even when the
// dates tie or run a few years backwards.
function ages(genres, byId) {
  const age = new Map(genres.map((g) => [g.id, g.year]));
  for (let pass = 0; pass < 4; pass++) {
    for (const g of genres) {
      for (const pid of g.origins) {
        const p = byId.get(pid);
        if (!p || p.origins.includes(g.id)) continue;
        if (age.get(pid) >= age.get(g.id) && age.get(pid) - g.year < 4) age.set(g.id, age.get(pid) + 0.01);
      }
    }
  }
  return age;
}

// The parent a genre's rail branches from. Most genres name several origins;
// the rail follows the strongest claim: the parent lists it as a subgenre, its
// name says so ("acid house"), or its own infobox puts that origin first.
export function primaryParents(genres, byId) {
  const age = ages(genres, byId);
  const before = (p, c) => age.get(p.id) < age.get(c.id) || (age.get(p.id) === age.get(c.id) && p.id < c.id);
  const primary = new Map();
  for (const g of genres) {
    let best = null, bestScore = -Infinity;
    for (const pid of g.parents) {
      const p = byId.get(pid);
      if (!p || !before(p, g)) continue;
      const listed = g.origins.indexOf(pid);
      let score = Math.log10(p.pop + 1) * 0.3 + Math.exp(-(g.year - p.year) / 25);
      if (p.sub.includes(g.id)) score += 4;
      else if (p.deriv.includes(g.id)) score += 2;
      if (plain(g).endsWith(plain(p))) score += 3;
      else if (plain(g).includes(plain(p) + ' ')) score += 1.5;
      if (listed >= 0) score += 3 / (1 + listed * 0.5);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    primary.set(g.id, best ? best.id : null);
  }
  return primary;
}

// Ink per genre. A branch with enough descendants of its own (hip-hop, house,
// punk) gets its own ink; smaller ones wear their parent's. Decided over every
// dated genre, not just the ones on the sheet, so colours hold still as rails
// sprout.
const BRANCH = 8;
const MUTED = [38, 10, 50];
const inkCache = new WeakMap();

function inks(byId, primary) {
  if (inkCache.has(primary)) return inkCache.get(primary);
  const kids = new Map();
  const roots = [];
  for (const id of byId.keys()) {
    const p = primary.get(id);
    if (p) kids.set(p, [...(kids.get(p) || []), id]);
    else roots.push(id);
  }
  const size = new Map();
  const count = (id) => {
    let n = 1;
    for (const k of kids.get(id) || []) n += count(k);
    size.set(id, n);
    return n;
  };
  roots.forEach(count);
  const out = new Map();
  const paint = (id, ink) => {
    out.set(id, ink);
    for (const k of kids.get(id) || []) {
      if (size.get(k) < BRANCH) { paint(k, ink); continue; }
      let own = hash(k) % INKS.length;
      if (own === ink) own = (own + 1) % INKS.length;
      paint(k, own);
    }
  };
  for (const id of roots) paint(id, size.get(id) > 1 ? hash(id) % INKS.length : -1);
  inkCache.set(primary, out);
  return out;
}

// Lanes are ordered so a branch never crosses another rail: around each
// parent, the children born latest sit nearest, alternating left and right.
// A branch to an earlier child then passes only over lanes that start below it.
export function buildLayout(byId, primary, shown) {
  const kids = new Map();
  const roots = [];
  for (const id of shown) {
    const p = primary.get(id);
    if (p && shown.has(p)) {
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(id);
    } else roots.push(id);
  }
  // A rail starts when its genre does, and never before the rail it branches from.
  const start = new Map();
  const begin = (id, floor) => {
    const u = Math.max(timeU(byId.get(id).year), floor);
    start.set(id, u);
    for (const k of kids.get(id) || []) begin(k, u + 2);
  };
  roots.forEach((id) => begin(id, 0));
  const byAge = (a, b) => start.get(b) - start.get(a) || byId.get(b).pop - byId.get(a).pop;
  const block = (id) => {
    const left = [], right = [];
    (kids.get(id) || []).sort(byAge).forEach((k, i) => (i % 2 ? left : right).push(block(k)));
    return [...left.reverse().flat(), id, ...right.flat()];
  };
  const blocks = roots.map(block);
  // families first, oldest at the left; lone rails after them
  blocks.sort((a, b) => (b.length > 1) - (a.length > 1) || byId.get(rootOf(a)).year - byId.get(rootOf(b)).year);
  function rootOf(ids) { return ids.find((id) => roots.includes(id)); }

  const nodes = new Map();
  const ink = inks(byId, primary);
  let lane = 0;
  blocks.forEach((ids) => {
    const root = rootOf(ids);
    for (const id of ids) {
      const g = byId.get(id);
      const k = hash(id);
      const isRoot = id === root;
      const [h, s, l] = ink.get(id) < 0 ? MUTED : hexToHsl(INKS[ink.get(id)]);
      // siblings in one ink still differ a little, so neighbouring rails separate
      const color = `hsl(${h + ((k % 5) - 2) * 4} ${Math.max(10, s - (k % 3) * 4)}% ${Math.max(28, Math.min(64, l + (((k >> 3) % 5) - 2) * 4))}%)`;
      nodes.set(id, {
        id, g, lane, x: lane, u0: start.get(id), root, color, seed: k, ink: ink.get(id),
        parent: isRoot ? null : primary.get(id),
        w: Math.max(3, Math.min(13, 3 + Math.log10(g.pop + 1) * 2.3)),
      });
      lane++;
    }
    lane += ids.length > 1 ? 1 : 0; // a gap after each family
  });
  return { nodes, lanes: lane };
}
