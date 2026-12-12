import { buildLayout, primaryParents, timeU, yearAtU, YEAR0, YEAR1 } from './layout.js';
import { findArtist, Player, spelling, tracksFor, warm } from './sound.js';
import { lookup, norm, parseQuery, placeMatch, rankGenres } from './search.js';
import { Scene } from './scene.js';
import { analyse, hear } from './vibe.js';

// The chart is a fixed needle over a sliding sheet: a horizontal line marks
// "now playing", dragging the sheet sideways tunes across genres and dragging
// it up moves forward in time. Whatever rail sits under the needle is in focus.

const INK = '#151515';
const PAPER = '#f0e9d6';
const LANE = 26;      // px between rails at zoom 1
const UNIT = 13;      // px per year (after 1950) at zoom 1
const NOW = new Date().getFullYear();
const DECADES = [1900, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020];
const DISPLAY = '"DIN Condensed","Avenir Next Condensed","Arial Narrow",sans-serif';
const START_COUNT = 240; // rails on the sheet at first; more sprout as you go

const $ = (id) => document.getElementById(id);
const cv = $('chart');
const ctx = cv.getContext('2d');

let W = 0, H = 0, DPR = 1, needleX = 0, needleY = 0;
let genres = [];
let dated = [];                  // the ones with a start year: only these get a rail
let lens = null;                  // what search pinned: an artist or a place
const byId = new Map();
let primary = new Map();          // genre id -> the parent its rail branches from
const branches = new Map();       // genre id -> genres whose rail branches from it
const offspring = new Map();      // genre id -> every genre that names it as an origin
const shown = new Set();
let layout = { nodes: new Map(), lanes: 0 };
let focus = null;
const cam = { x: 0, u: 0, z: 1, tx: 0, tu: 0, tz: 1 };
let likes = JSON.parse(localStorage.getItem('rails.likes') || '[]');

let failures = 0;
const player = new Player((what) => {
  if (what === 'ended') advance();
  if (what === 'blocked') setSound(false, 'Tap again to turn the sound on');
  if (what === 'playing') {
    failures = 0;
    soundLabel('playing');
    if (ride) rideAfter(LISTEN);
  }
  if (what === 'loading') soundLabel('loading…');
  if (what === 'failed') {
    // this preview will not load: try the others once each, then say so
    if (++failures < queue.length) nextTrack();
    else soundLabel('this preview will not load');
  }
});
let queue = [], queueAt = 0, panelKey = '', panelGenre = '';
let playing = null;               // where the queue came from: { g, year, key }. The needle may have moved on.
let lineup = [];                  // the next stops, records found ahead of time: { id, year, tracks }
let trackTimer = 0, sproutTimer = 0, hashTimer = 0, toastTimer = 0, aboutTimer = 0, rideTimer = 0, aheadTimer = 0;
let stage = null, staged = false; // the scene that shows a record, and whether it is open
// For tools/shots.mjs: "?scene=12" opens the scene on arrival, without a tap
// and without sound, as if 12 seconds into the track. "?sound" asks for sound
// on arrival, which only a browser told to allow that will give.
let shot = new URLSearchParams(location.search).get('scene');
let groove = null;                // the record now sounding, measured and cut into its rail: { key, id, u, a, grown }
let ride = null;                  // the chart is carrying the listener: { stops, streak, seen }
let hurry = false;                // the needle was sent somewhere, not dragged: no need to wait for it to settle
let arrivedAt = 0;
const heard = new Set();          // previews already played, so an artist's records do not repeat
const passed = new Map();         // genre id -> times the listener moved on at once while riding
const LISTEN = 18000;             // ms of a record before the ride moves on

// ---------- geometry ----------

const sx = (laneX) => (laneX * LANE - cam.x) * cam.z + needleX;
const sy = (u) => (u - cam.u) * UNIT * cam.z + needleY;
const clampU = (u) => Math.max(0, Math.min(timeU(NOW) + 0.5, u));
const clampX = (x) => Math.max(-LANE, Math.min(layout.lanes * LANE, x));
const yearNow = () => Math.round(yearAtU(cam.u));

function resize() {
  DPR = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  needleY = Math.round(H * (W < 700 ? 0.3 : 0.42));
  needleX = Math.round(W < 700 ? W / 2 : (W - 360) / 2); // clear of the card on the right
  cv.width = Math.round(W * DPR);
  cv.height = Math.round(H * DPR);
}

// ---------- which rails are on the sheet ----------

function show(id) {
  let added = false;
  for (let at = id; at && !shown.has(at); at = primary.get(at)) {
    if (!byId.get(at)?.year) break;
    shown.add(at);
    added = true;
  }
  return added;
}

function relayout(at = performance.now()) {
  const old = layout.nodes;
  const anchor = focus && old.get(focus.id);
  const next = buildLayout(byId, primary, shown);
  for (const n of next.nodes.values()) {
    n.t0 = old.get(n.id)?.t0 ?? at;
    n.inked = old.get(n.id)?.inked ?? 0;
  }
  if (anchor && next.nodes.has(anchor.id)) {
    // keep the rail under the needle where it is; the rest shuffles around it
    const shift = (next.nodes.get(anchor.id).x - anchor.x) * LANE;
    cam.x += shift;
    cam.tx += shift;
  }
  layout = next;
  if (focus) focus = layout.nodes.get(focus.id) || null;
}

function flyTo(id, year) {
  if (show(id)) relayout();
  const n = layout.nodes.get(id);
  if (!n) return;
  cam.tx = n.x * LANE;
  cam.tu = clampU(Math.max(n.u0, timeU(Math.min(NOW, year ?? n.g.year + 2))));
}

// Rails that branch off the focused one appear once you linger on it.
function sprout() {
  if (!focus) return;
  const fresh = (branches.get(focus.id) || []).filter((id) => !shown.has(id))
    .sort((a, b) => byId.get(b).pop - byId.get(a).pop).slice(0, 6);
  if (!fresh.length) return;
  fresh.forEach((id) => shown.add(id));
  relayout();
}

function pickFocus() {
  let best = null, bestD = Infinity;
  for (const n of layout.nodes.values()) {
    if (n.u0 > cam.u + 0.01) continue;
    const d = Math.abs(n.x * LANE - cam.x);
    if (d < bestD) { bestD = d; best = n; }
  }
  return best;
}

// ---------- drawing ----------

function trace(x, yStart, parentX, elbow, yEnd) {
  if (parentX !== x) {
    const dir = Math.sign(x - parentX);
    const r = Math.min(elbow / 2, Math.abs(x - parentX) / 2);
    const mid = yStart - elbow / 2;
    ctx.moveTo(parentX, yStart - elbow);
    ctx.quadraticCurveTo(parentX, mid, parentX + dir * r, mid);
    ctx.lineTo(x - dir * r, mid);
    ctx.quadraticCurveTo(x, mid, x, yStart);
  } else {
    ctx.moveTo(x, yStart);
  }
  ctx.lineTo(x, yEnd);
}

// A rail off the route is printed as a tint: a screen of dots in its ink, the
// way a press makes a lighter colour. Each ink has its own screen angle, so
// two tints crossing make a rosette instead of a blot. The screen belongs to
// the sheet: it moves with the rails and its dots grow as you zoom in.
const SCREEN_ANGLES = [15, 75, 0, 45].map((deg) => deg * Math.PI / 180);
const screens = new Map();
let screenCell = 0;
// A device that cannot keep up gets flat tints instead (see `frame`).
// "?tints=flat" or "?tints=screen" in the address settles it by hand.
const tintsAsked = new URLSearchParams(location.search).get('tints');
let plainTints = tintsAsked === 'flat';

function screen(color, ink, z) {
  const pitch = Math.max(3, Math.min(9, 4.2 * z));
  const cell = Math.max(4, Math.round(pitch * DPR));
  if (cell !== screenCell) {
    screens.clear();
    screenCell = cell;
  }
  let pattern = screens.get(color);
  if (!pattern) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = cell;
    const c = tile.getContext('2d');
    c.fillStyle = color;
    c.beginPath();
    c.arc(cell / 2, cell / 2, cell * 0.41, 0, Math.PI * 2); // prints at about half strength
    c.fill();
    pattern = ctx.createPattern(tile, 'repeat');
    screens.set(color, pattern);
  }
  const angle = SCREEN_ANGLES[(ink + 4) % 4];
  pattern.setTransform(new DOMMatrix().translateSelf(sx(0), sy(0)).rotateSelf(0, 0, angle * 180 / Math.PI).scaleSelf(pitch / cell));
  return pattern;
}

// The record that is sounding is cut into its rail like a groove: the rail
// swells with how loud each moment is, and the whole record slides up under
// the needle as it plays, so what you hear is what is passing the line.
function cutGroove() {
  const track = queue[queueAt];
  if (!track || !playing || !player.on || player.track !== track) return null;
  if (groove?.key !== track.preview) {
    const u = Math.abs(cam.tu - timeU(playing.year)) < 1 ? cam.tu : timeU(playing.year);
    const mine = groove = { key: track.preview, id: playing.g.id, u, a: null, grown: 0 };
    analyse(track.preview, tempoOf(playing.g)).then((a) => { mine.a = a; });
  }
  return groove.a ? groove : null;
}

function drawGroove(cut, z) {
  const n = layout.nodes.get(cut.id);
  if (!n || n.sw === undefined || n.dim) return;
  const { a } = cut;
  cut.grown += (1 - cut.grown) * 0.08;
  const now = player.audio.currentTime || 0;
  const perSecond = 15 * z; // px of rail for a second of record
  const fps = a.frames / a.duration;
  const x = sx(n.x), y0 = sy(cut.u);
  const top = Math.max(-20, y0 - now * perSecond), bottom = Math.min(H + 20, y0 + (a.duration - now) * perSecond);
  if (bottom <= top) return;
  const edge = [];
  for (let y = top; y <= bottom; y += 1.5) {
    const s = now + (y - y0) / perSecond;
    const f = Math.max(0, Math.min(a.frames - 1, Math.round(s * fps)));
    const ends = Math.min(1, s / 0.5, (a.duration - s) / 0.5); // tapers in and out
    edge.push(y, n.sw / 2 + Math.max(0, ends) * cut.grown * (1.5 + (a.loud[f] ** 2 * 12 + a.thump[f] * 7) * z));
  }
  ctx.fillStyle = n.color;
  ctx.beginPath();
  for (let i = 0; i < edge.length; i += 2) ctx.lineTo(x + edge[i + 1], edge[i]);
  for (let i = edge.length - 2; i >= 0; i -= 2) ctx.lineTo(x - edge[i + 1], edge[i]);
  ctx.fill();
}

function draw(t) {
  const z = cam.z;
  const elbow = 26 * z;
  const bottomU = timeU(YEAR1);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);

  // The line you are on is printed solid: the way history got here from the
  // root, this rail to the end of the sheet, and what branches off it.
  const solidTo = new Map(); // rail id -> the height on screen where its solid ink stops
  for (let n = focus, child = null; n; child = n, n = n.parent && layout.nodes.get(n.parent)) {
    solidTo.set(n.id, child ? sy(child.u0) - elbow / 2 : Infinity);
  }
  if (focus) for (const id of branches.get(focus.id) || []) solidTo.set(id, Infinity);

  ctx.strokeStyle = 'rgba(0,0,0,.13)';
  ctx.lineWidth = 1;
  for (const year of DECADES) {
    const y = Math.round(sy(timeU(year))) + 0.5;
    if (y < -2 || y > H + 2) continue;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // rails, printed like overlapping inks
  ctx.globalCompositeOperation = 'multiply';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  const visible = [];
  const place = lens?.kind === 'place' ? lens.set : null;
  for (const n of layout.nodes.values()) {
    if (t < n.t0) continue;
    const x = sx(n.x), yStart = sy(n.u0);
    const yEnd = sy(Math.min(bottomU, n.u0 + (t - n.t0) * 0.07)); // rails grow downwards when they appear
    const parent = n.parent && layout.nodes.get(n.parent);
    const parentX = parent ? sx(parent.x) : x;
    if (Math.max(x, parentX) < -40 || Math.min(x, parentX) > W + 40 || yEnd < -40 || yStart - elbow > H + 40) continue;
    n.sx = x; n.sy0 = yStart; n.sy1 = yEnd; n.sw = Math.max(1.5, n.w * z);
    n.dim = !!place && !place.has(n.id);
    const cut = solidTo.get(n.id);
    n.inked += ((cut === undefined ? 0 : 1) - n.inked) * 0.2;
    if (n.inked < 0.01) n.inked = 0; else if (n.inked > 0.99) n.inked = 1;
    const strength = n.dim ? 0.14 : 1;
    const tint = plainTints ? n.color : screen(n.color, n.ink, z);
    ctx.lineWidth = n.sw;
    ctx.beginPath();
    trace(x, yStart, parentX, elbow, yEnd);
    if (n.inked < 1) {
      ctx.globalAlpha = strength * (1 - n.inked) * (plainTints ? 0.45 : 1);
      ctx.strokeStyle = tint;
      ctx.stroke();
    }
    if (n.inked > 0) {
      const split = cut !== undefined && cut < yEnd;
      for (const part of split ? ['solid', 'tint'] : ['solid']) {
        if (split) {
          ctx.save();
          ctx.beginPath();
          if (part === 'solid') ctx.rect(-9999, -9999, 19998, cut + 9999); else ctx.rect(-9999, cut, 19998, 9999);
          ctx.clip();
          ctx.beginPath();
          trace(x, yStart, parentX, elbow, yEnd);
        }
        ctx.globalAlpha = strength * n.inked * (part === 'tint' && plainTints ? 0.45 : 1);
        ctx.strokeStyle = part === 'solid' ? n.color : tint;
        ctx.stroke();
        if (split) ctx.restore();
      }
    }
    n.solidTo = n.inked > 0.5 ? (cut ?? Infinity) : -Infinity;
    visible.push(n);
  }
  ctx.globalAlpha = 1;
  const cut = cutGroove();
  if (cut) drawGroove(cut, z);
  ctx.globalCompositeOperation = 'source-over';

  // something is always moving down the line
  ctx.strokeStyle = 'rgba(240,233,214,.75)';
  for (const n of visible) {
    if (n.dim || n.sy1 - n.sy0 < 24 || n.solidTo !== Infinity) continue;
    ctx.lineWidth = Math.max(1, n.sw * 0.3);
    ctx.setLineDash([9 * z, 150 * z]);
    ctx.lineDashOffset = -((t * 0.035 + (n.seed % 160)) * z);
    ctx.beginPath();
    ctx.moveTo(n.sx, n.sy0);
    ctx.lineTo(n.sx, n.sy1);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  if (lens?.kind === 'artist') {
    // the years the artist was at work, inlaid on each of their rails;
    // a dot for every year there is a record to hear
    const from = timeU(lens.years[0]), to = timeU(Math.min(YEAR1, lens.years[1] + 1));
    for (const id of lens.ids) {
      const n = layout.nodes.get(id);
      if (!n || t < n.t0) continue;
      const x = sx(n.x), y0 = sy(Math.max(n.u0, from)), y1 = sy(Math.max(n.u0, to));
      const sw = Math.max(1.5, n.w * z);
      ctx.strokeStyle = PAPER;
      ctx.lineWidth = Math.max(2, sw * 0.5);
      ctx.beginPath();
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
      ctx.stroke();
      ctx.fillStyle = INK;
      for (const year of lens.trackYears) {
        const y = sy(timeU(year) + 0.5);
        if (y < y0 || y > y1) continue;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1.3, sw * 0.17), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  if (ride) {
    // the trip so far, drawn like a road on a map, and a ring where it goes next
    const spot = (stop) => {
      const n = layout.nodes.get(stop.id);
      return n && [sx(n.x), sy(timeU(stop.year))];
    };
    const stops = ride.stops.map(spot).filter(Boolean);
    ctx.beginPath();
    stops.forEach(([x, y], i) => {
      if (!i) return ctx.moveTo(x, y);
      const [px, py] = stops[i - 1];
      if (px !== x) {
        ctx.lineTo(px, (py + y) / 2);
        ctx.lineTo(x, (py + y) / 2);
      }
      ctx.lineTo(x, y);
    });
    ctx.strokeStyle = INK;
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = INK;
    for (const [x, y] of stops) ctx.fillRect(x - 3.5, y - 3.5, 7, 7);
    const next = lineup[0] && spot(lineup[0]);
    if (next) {
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.lineDashOffset = -t * 0.02;
      ctx.beginPath();
      ctx.arc(next[0], next[1], 9 + 2 * Math.sin(t * 0.005), 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  if (focus) {
    // the route that led here, back to the root
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let child = null;
    for (let n = focus; n; n = n.parent && layout.nodes.get(n.parent)) {
      const yStart = sy(n.u0);
      const parent = n.parent && layout.nodes.get(n.parent);
      const end = child ? sy(child.u0) - elbow : needleY;
      trace(sx(n.x), yStart, parent ? sx(parent.x) : sx(n.x), elbow, Math.max(end, yStart));
      child = n;
    }
    ctx.stroke();
    // its other origins, as dotted feeders
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.55;
    ctx.setLineDash([1.5, 5]);
    ctx.beginPath();
    for (const pid of focus.g.parents) {
      const other = pid !== focus.parent && layout.nodes.get(pid);
      if (other && other.u0 < focus.u0) trace(sx(focus.x), sy(focus.u0), sx(other.x), elbow, sy(focus.u0));
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  // names run down the rails; the busiest genres get first pick of the space
  const size = Math.max(9, Math.min(13, LANE * z * 0.5));
  ctx.font = `700 ${size}px ${DISPLAY}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '1px';
  const taken = [];
  const order = visible.slice().sort((a, b) => (b === focus) - (a === focus) || b.g.pop - a.g.pop);
  for (const n of order) {
    if (n.dim || n === focus) continue; // the rail in focus is named on the needle
    const text = n.g.name.toUpperCase();
    const length = ctx.measureText(text).width + 10;
    const top = Math.max(n.sy0 + 6, 62);
    if (top + length > n.sy1 || top > H) continue;
    const left = n.sx + n.sw / 2 + size * 0.2;
    if (taken.some((b) => left < b.left + b.w && left + size > b.left && top < b.top + b.h && top + length > b.top)) continue;
    taken.push({ left, top, w: size * 1.15, h: length });
    ctx.save();
    ctx.translate(left + size / 2, top);
    ctx.rotate(Math.PI / 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = PAPER;
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = INK;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  // what you kept
  for (const like of likes) {
    const n = layout.nodes.get(like.id);
    if (!n) continue;
    const x = sx(n.x), y = sy(timeU(like.year));
    if (x < -10 || x > W + 10 || y < -10 || y > H + 10) continue;
    ctx.fillStyle = PAPER;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // the needle
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, needleY);
  ctx.lineTo(W, needleY);
  ctx.stroke();
  ctx.fillStyle = INK;
  for (const n of visible) {
    if (n === focus || n.dim || n.sy0 > needleY || n.sy1 < needleY) continue;
    ctx.beginPath();
    ctx.arc(n.sx, needleY, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  if (focus) {
    // the dot kicks with the drum once the record has been measured
    const beat = !player.playing ? 0 : cut ? 4 * hear(cut.a, player.audio.currentTime).kick : 2.5 * Math.abs(Math.sin(t * 0.006));
    ctx.beginPath();
    ctx.arc(sx(focus.x), needleY, 8 + beat, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = PAPER;
    ctx.stroke();
  }
  // decades in the margin
  ctx.font = `700 30px ${DISPLAY}`;
  for (const year of DECADES) {
    const y = sy(timeU(year));
    if (y < 70 || y > H + 20 || Math.abs(y - needleY) < 30) continue;
    ctx.lineWidth = 5;
    ctx.strokeStyle = PAPER;
    ctx.strokeText(String(year), 14, y + 2);
    ctx.fillStyle = INK;
    ctx.fillText(String(year), 14, y + 2);
  }

  // two black tags on the needle say where it is: when, and on which rail
  const label = String(yearNow());
  ctx.font = `700 22px ${DISPLAY}`;
  const tagW = ctx.measureText(label).width + 20;
  ctx.fillStyle = INK;
  ctx.fillRect(12, needleY - 17, tagW, 34);
  if (focus) {
    const name = focus.g.name.toUpperCase();
    if ('letterSpacing' in ctx) ctx.letterSpacing = '1px';
    const nameW = ctx.measureText(name).width + 20;
    const x = sx(focus.x);
    // to the right of the dot, or to its left if that would run off the sheet
    const left = x + 18 + nameW > W - 8 ? x - 18 - nameW : x + 18;
    ctx.fillRect(left, needleY - 17, nameW, 34);
    ctx.fillStyle = PAPER;
    ctx.fillText(name, left + 10, needleY + 2);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  }
  ctx.fillStyle = PAPER;
  ctx.fillText(label, 22, needleY + 2);
}

let lastFrame = 0, frames = 0, slowFrames = 0;

function frame(t) {
  // Screens cost more to draw than flat ink. A device that spends most of two
  // seconds under 25 frames a second with them gets flat tints for the rest
  // of the visit. One long frame (a record being measured) does not count.
  const gap = t - lastFrame;
  lastFrame = t;
  if (!plainTints && !tintsAsked && !staged && gap < 250) {
    if (gap > 40) slowFrames++;
    if (++frames === 90) {
      if (slowFrames > 60) plainTints = true;
      frames = slowFrames = 0;
    }
  }
  const k = dragging ? 1 : 0.16;
  cam.x += (cam.tx - cam.x) * k;
  cam.u += (cam.tu - cam.u) * k;
  cam.z += (cam.tz - cam.z) * 0.25;
  const next = pickFocus();
  if (next !== focus) focus = next;
  refreshPanel();
  if (staged) stage.render(t, player.audio, player.sounding(queue[queueAt]));
  else draw(t);
  requestAnimationFrame(frame);
}

// ---------- the card ----------

function chips(el, ids, yearFor, keepOrder = false) {
  el.textContent = '';
  let list = ids.map((id) => byId.get(id)).filter((g) => g && g.year);
  if (!keepOrder) list = list.sort((a, b) => b.pop - a.pop).slice(0, 8);
  if (!list.length) {
    const none = document.createElement('em');
    none.textContent = el.id === 'from' ? 'nothing on record' : 'nothing yet';
    el.append(none);
  }
  for (const g of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = g.name;
    b.onclick = () => flyTo(g.id, yearFor(g));
    el.append(b);
  }
}

function suggestions() {
  const liked = new Set(likes.map((l) => l.id));
  const score = new Map();
  for (const id of liked) {
    const g = byId.get(id);
    if (!g) continue;
    for (const near of [...g.parents, ...(offspring.get(id) || [])]) {
      const other = byId.get(near);
      if (!other?.year || liked.has(near)) continue;
      score.set(near, (score.get(near) || 0) + 1 + Math.log10(other.pop + 1) / 10);
    }
  }
  return [...score].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id);
}

function refreshNext() {
  const ids = suggestions();
  $('nextwrap').hidden = !ids.length;
  chips($('next'), ids, (g) => g.year + 2);
}

async function describe(g) {
  try {
    const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(g.wiki.replace(/ /g, '_'))}`);
    const data = await res.json();
    if (panelGenre !== g.id || !data.extract) return;
    const first = data.extract.match(/^.*?[.!?](?=\s+[A-Z]|$)/);
    $('about').textContent = (first ? first[0] : data.extract).slice(0, 260);
  } catch { /* the card works without it */ }
}

function refreshPanel() {
  if (!focus) return;
  const year = yearNow();
  const key = `${focus.id}|${year}`;
  if (key === panelKey) return;
  panelKey = key;
  const g = focus.g;
  if (panelGenre !== g.id) {
    panelGenre = g.id;
    $('name').textContent = g.name;
    $('where').textContent = g.where || `from ${g.year}`;
    $('wiki').href = `https://en.wikipedia.org/wiki/${encodeURIComponent(g.wiki.replace(/ /g, '_'))}`;
    chips($('from'), g.parents, () => yearNow());
    chips($('to'), offspring.get(g.id) || [], (child) => Math.max(child.year + 1, yearNow()));
    $('about').textContent = '';
    clearTimeout(aboutTimer);
    aboutTimer = setTimeout(() => describe(g), 350); // not for every rail the needle flies over
    clearTimeout(sproutTimer);
    sproutTimer = setTimeout(sprout, 900);
  }
  $('shorts').href = `https://www.youtube.com/results?search_query=${encodeURIComponent(`${g.name} ${year} #shorts`)}`;
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => history.replaceState(null, '', `#${g.id}@${year}`), 400);
  // only look for a record once the needle has settled
  clearTimeout(trackTimer);
  trackTimer = setTimeout(() => loadTracks(g, year, key), hurry ? 350 : 900);
}

async function loadTracks(g, year, key) {
  hurry = false;
  if (playing?.key === key && queue.length) return; // already playing from here
  // on a pinned artist's own rails the records are theirs
  const own = lens?.kind === 'artist' && lens.set.has(g.id) && lens.tracks.length > 0;
  if (!own) $('match').textContent = 'looking for a record…';
  const list = own ? nearestTracks(lens.tracks, year) : await tracksFor(g, year);
  if (key !== panelKey) return;
  setQueue(g, year, list);
}

function showTrack() {
  const track = queue[queueAt];
  if (!track) {
    $('title').textContent = queue.limited ? 'iTunes is turning searches away' : 'No preview found';
    $('artist').textContent = '';
    $('match').textContent = queue.limited ? 'it allows about 20 a minute: wait a little' : 'try a year either side';
    soundLabel('nothing to play here');
    $('art').removeAttribute('src');
    player.stop();
    $('like').setAttribute('aria-pressed', 'false');
    stageTrack();
    return;
  }
  $('title').textContent = track.title;
  $('artist').textContent = `${track.artist}${track.year ? ' · ' + track.year : ''}`;
  if (track.pinned) $('match').textContent = track.year === playing.year ? `their ${track.year}` : `their nearest record to ${playing.year}`;
  else $('match').textContent = track.sure ? `tagged ${playing.g.name.toLowerCase()}` : 'matched by name, may be off';
  if (track.art) $('art').src = track.art; else $('art').removeAttribute('src');
  $('like').setAttribute('aria-pressed', String(likes.some((l) => l.preview === track.preview)));
  heard.add(track.preview);
  player.play(track);
  announce(track);
  stageTrack();
}

// What the phone shows on its lock screen, and what its buttons there do.
function announce(track) {
  if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: `${playing.g.name} · ${playing.year}`,
    artwork: track.art ? [{ src: track.art, sizes: '300x300', type: 'image/jpeg' }] : [],
  });
}

if ('mediaSession' in navigator) {
  const on = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch { /* not offered here */ } };
  on('nexttrack', () => advance(true));
  on('play', () => setSound(true));
  on('pause', () => setSound(false));
}

function nextTrack() {
  if (!queue.length) return;
  queueAt = (queueAt + 1) % queue.length;
  showTrack();
}

// ---------- moving on ----------

// The needle was sent somewhere rather than dragged there.
function goTo(id, year) {
  hurry = true;
  flyTo(id, year);
}

const ownRail = (id) => lens?.kind === 'artist' && lens.set.has(id) && lens.tracks.length > 0;

// Some way further down the sheet. Before 1950 the years are squeezed
// together, so a step there covers more of them.
const laterYear = (year, steps) => Math.max(year + 1, Math.round(yearAtU(timeU(year) + steps)));

// The next few stops are worked out ahead, and their records found, so that
// moving on does not wait for a search. It is also what lets a phone carry on
// with its screen off: a page in the background cannot animate or be relied on
// to search, but it can start a record it already has.
function lineUp() {
  const here = { id: playing.g.id, year: playing.year };
  if (lineup[0]?.id === here.id && lineup[0].year === here.year) lineup.shift();
  else lineup = [];
  extend(here);
}

function extend(here) {
  let last = lineup[lineup.length - 1] || here;
  let streak = ride ? ride.streak : 0;
  for (let i = 0, prev = here; i < lineup.length; prev = lineup[i++]) streak = lineup[i].id === prev.id ? streak + 1 : 0;
  const seen = ride && new Set([...ride.seen, ...lineup.map((stop) => stop.id)]);
  while (lineup.length < (ride ? 3 : 2) && !last.fresh) {
    let next = null;
    if (ride) next = planNext(byId.get(last.id), last.year, streak, seen);
    else if (ownRail(last.id)) {
      // an artist's rail: on to the next year they put a record out
      const from = last === here ? Math.max(last.year, queue[queueAt]?.year || 0) : last.year;
      const year = lens.trackYears.find((y) => y > from);
      if (year) next = { id: last.id, year };
    } else if (laterYear(last.year, 1) <= NOW) next = { id: last.id, year: laterYear(last.year, 1) };
    if (!next) break;
    if (ownRail(next.id)) next.tracks = nearestTracks(lens.tracks, next.year);
    streak = next.id === last.id ? streak + 1 : 0;
    if (seen) seen.add(next.id);
    lineup.push(next);
    last = next;
  }
  fill();
}

// Finds the records for the stops ahead, one at a time and unhurried, and
// fetches the sound of the very next one.
function fill() {
  clearTimeout(aheadTimer);
  if (lineup[0]?.tracks?.[0]) warm(lineup[0].tracks[0]);
  const todo = lineup.find((stop) => !stop.tracks);
  if (!todo) return;
  aheadTimer = setTimeout(async () => {
    const list = await tracksFor(byId.get(todo.id), todo.year);
    if (!lineup.includes(todo)) return;
    todo.tracks = list;
    fill();
  }, todo !== lineup[0] ? 3500 : ride ? 3000 : 8000);
}

// The next record is always further down the line: a later year on this rail
// (for a pinned artist, their next record), or wherever the ride goes next.
// Only at the end of the line does it go round what is here.
function advance(byHand = false) {
  if (!playing) {
    if (focus) goTo(focus.id, laterYear(Math.round(yearAtU(cam.tu)), 1));
    return;
  }
  if (ride) {
    if (dragging) return rideAfter(3000); // the listener is steering: wait
    if (byHand && performance.now() - arrivedAt < 8000 && queue.length) {
      passed.set(playing.g.id, (passed.get(playing.g.id) || 0) + 1);
      toast(`Less ${playing.g.name} from here on.`);
    }
    if (lineup[0]?.fresh) toast(`End of the line. On to ${byId.get(lineup[0].id).name}, from its start.`);
  } else if (ownRail(playing.g.id)) {
    // another of theirs from the same year first
    const now = queue[queueAt];
    const same = queue.findIndex((t) => now && t.year === now.year && !heard.has(t.preview));
    if (same >= 0) {
      queueAt = same;
      return showTrack();
    }
  }
  moveOn(0);
}

function moveOn(tries) {
  if (!lineup.length) extend({ id: playing.g.id, year: playing.year });
  const next = lineup[0];
  if (next?.tracks?.length) return jumpTo(next);
  if (!document.hidden) {
    // nothing found ahead yet: send the needle and let it look on arrival
    if (ride) {
      if (!next) return;
      goTo(next.id, next.year);
      return rideAfter(30000); // in case nothing arrives
    }
    const later = laterYear(Math.round(yearAtU(cam.tu)), 1);
    if (later > NOW || !focus) return nextTrack();
    return goTo(focus.id, later);
  }
  // In the background nothing animates, so the record has to be in hand
  // before the needle is moved. A stop with nothing to play is passed over.
  if (!next) return nextTrack();
  if (tries > 5) return;
  tracksFor(byId.get(next.id), next.year).then((list) => {
    if (lineup[0] !== next) return;
    next.tracks = list;
    if (!list.length) {
      lineup.shift();
      extend(next);
    }
    moveOn(tries + 1);
  });
}

// Arrive somewhere with its records already known.
function jumpTo(stop) {
  hurry = true;
  flyTo(stop.id, stop.year);
  if (document.hidden) { cam.x = cam.tx; cam.u = cam.tu; }
  setQueue(byId.get(stop.id), stop.year, stop.tracks);
}

function setQueue(g, year, list) {
  playing = { g, year, key: `${g.id}|${year}` };
  queue = list;
  queueAt = 0;
  failures = 0;
  showTrack();
  arrived();
  if (shot !== null && setStage(true, true)) {
    stage.seek = Number(shot) || 0;
    shot = null;
  }
}

// A record has been found (or not) for a stop.
function arrived() {
  arrivedAt = performance.now();
  if (!playing) return;
  if (ride) {
    const last = ride.stops[ride.stops.length - 1];
    if (!last || last.id !== playing.g.id || last.year !== playing.year) {
      ride.streak = last && last.id === playing.g.id ? ride.streak + 1 : 0;
      ride.stops.push({ id: playing.g.id, year: playing.year });
      if (ride.stops.length > 80) ride.stops.shift();
    }
    ride.seen.add(playing.g.id);
  }
  lineUp();
  showRide();
  // with nothing to hear there is no reason to stay, unless iTunes needs a rest
  if (ride) rideAfter(queue.length ? (player.on ? LISTEN + 8000 : 9000) : queue.limited ? 20000 : 2500);
}

// ---------- the ride ----------

function rideAfter(ms) {
  clearTimeout(rideTimer);
  rideTimer = setTimeout(() => advance(), ms);
}

function pickOne(options) {
  let r = Math.random() * options.reduce((sum, o) => sum + o.w, 0);
  for (const o of options) {
    r -= o.w;
    if (r <= 0) return o;
  }
  return options[options.length - 1];
}

// Where the ride goes from a stop. Time only moves forward. It can stay on the
// rail, take a switch onto a rail that came out of this one, or cross to a
// relative; what the listener kept pulls it, what they skipped at once pushes it.
// `streak` is how many stops in a row it has already stayed on this rail.
function planNext(g, year, streak, seen) {
  const liked = new Set(likes.map((l) => l.id));
  const wanted = new Set(suggestions());
  const taste = (id) => {
    let w = 1 + Math.log10(byId.get(id).pop + 1) / 2;
    if (wanted.has(id)) w *= 2.5;
    if (liked.has(id)) w *= 1.6;
    if (lens?.set.has(id)) w *= 3;
    if (seen.has(id)) w *= 0.12;
    return w / (1 + 2 * (passed.get(id) || 0));
  };
  if (year >= NOW) {
    // end of the line: start again at the beginning of something not yet heard
    const pool = (lens ? lens.ids : wanted.size ? [...wanted] : []).filter((id) => !seen.has(id) && byId.get(id)?.year);
    const from = pool.length ? pool : dated.slice().sort((a, b) => b.pop - a.pop).slice(0, 300).map((x) => x.id);
    const id = pickOne(from.map((x) => ({ id: x, w: taste(x) }))).id;
    return { id, year: Math.min(NOW, byId.get(id).year + 1), fresh: true };
  }
  const later = Math.min(NOW, laterYear(year, 1 + Math.random() * 2));
  const exists = (id) => byId.get(id)?.year && id !== g.id;
  // rails that came out of this one: best taken soon after they branch
  const switches = (offspring.get(g.id) || []).filter((id) => exists(id) && byId.get(id).year <= year + 6)
    .map((id) => ({ id, year: Math.min(NOW, Math.max(byId.get(id).year + 1, later)), w: taste(id) * (byId.get(id).year >= year - 2 ? 2 : 1) }));
  // its origins, and rails that branch from the same place
  const kin = [...g.parents, ...(branches.get(primary.get(g.id)) || [])]
    .filter((id) => exists(id) && byId.get(id).year < later).map((id) => ({ id, year: later, w: taste(id) }));
  const ways = [{ list: [{ id: g.id, year: later, w: 1 }], w: 1.6 / (1 + streak) / (1 + 2 * (passed.get(g.id) || 0)) }];
  if (switches.length) ways.push({ list: switches, w: 2.2 });
  if (kin.length) ways.push({ list: kin, w: 0.4 });
  const { id, year: when } = pickOne(pickOne(ways).list);
  return { id, year: when };
}

function showRide() {
  const next = ride && lineup[0] && byId.get(lineup[0].id);
  $('ride').setAttribute('aria-pressed', String(!!ride));
  $('ridelabel').textContent = ride ? 'Riding' : 'Ride the rails';
  $('ridenote').textContent = !ride ? 'let it carry you'
    : next ? `next: ${next.name}, ${lineup[0].year} · tap to get off` : 'tap to get off';
}

// Called from a tap, so the sound can be switched on with it.
function setRide(on) {
  clearTimeout(rideTimer);
  ride = on ? { stops: [], streak: 0, seen: new Set() } : null;
  lineup = []; // the way ahead is a different one now
  if (on) {
    if (!player.on) setSound(true);
    toast('Riding. ♥ pulls it towards what you keep, ↓ moves on, and you can still steer.');
  }
  if (playing) arrived();
  showRide();
}

// ---------- the record, seen ----------

// Genres that are partly defined by their tempo. A breakbeat at 165 also
// lines up at two thirds of that, so the listener is told what to expect.
const TEMPOS = [['hip-hop', 92], ['hip hop', 92], ['drum and bass', 172], ['jungle', 165], ['breakcore', 180],
  ['hardcore', 170], ['gabber', 180], ['footwork', 160], ['juke', 160], ['dubstep', 140], ['grime', 140],
  ['trance', 138], ['hardstyle', 150], ['techno', 130], ['uk garage', 132], ['step garage', 132],
  ['speed garage', 134], ['house', 124], ['disco', 118], ['drill', 142], ['trap', 140], ['reggaeton', 94],
  ['dancehall', 98], ['dub', 75], ['reggae', 78]];

function tempoOf(g) {
  for (const name of lineage(g)) {
    const hit = TEMPOS.find(([word]) => name.toLowerCase().includes(word));
    if (hit) return hit[1];
  }
  return null;
}

// Hands the scene whatever is on the card now. The preview is measured on the
// side; until that is done the scene moves by guesswork.
function stageTrack() {
  const at = playing || (focus && { g: focus.g, year: yearNow() });
  if (!staged || !at) return;
  const track = queue[queueAt];
  $('scenewhere').textContent = `${at.g.name} · ${at.year}`;
  $('scenetitle').textContent = track ? track.title : at.g.name;
  $('sceneartist').textContent = track ? `${track.artist}${track.year ? ' · ' + track.year : ''}` : 'no preview here';
  $('scenevibe').textContent = track ? 'listening…' : '';
  $('scenelike').setAttribute('aria-pressed', $('like').getAttribute('aria-pressed'));
  const key = track ? track.preview : at.g.id;
  stage.setTrack({ key, art: track?.art, word: at.g.name, colour: layout.nodes.get(at.g.id)?.color || INK });
  if (!track) return;
  analyse(track.preview, tempoOf(at.g)).then((heardIt) => {
    if (queue[queueAt] !== track) return;
    stage.setAnalysis(key, heardIt);
    $('scenevibe').textContent = heardIt ? heardIt.words.join(' · ') : 'could not read this one, so it moves by guesswork';
  });
}

// Called from a tap, so the sound can be switched on with it.
function setStage(open, quiet = false) {
  if (open && !stage) {
    try {
      stage = new Scene($('stage'));
    } catch (err) {
      console.warn(err);
      toast('This browser cannot draw the record.');
      return false;
    }
  }
  staged = open;
  $('scene').hidden = !open;
  if (!open) return false;
  stage.resize();
  if (!player.on && !quiet) setSound(true);
  stageTrack();
  return true;
}

// The button says what the sound is doing, not just that the switch is on.
function soundLabel(state) {
  if (player.on) $('sound').textContent = `Sound on · ${state}`;
}

function setSound(on, offLabel = 'Turn the sound on') {
  $('sound').classList.toggle('on', on);
  $('sound').textContent = on ? 'Sound on · nothing to play yet' : offLabel;
  if (on) player.switchOn(); else player.switchOff();
}

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}

// ---------- hands ----------

const pointers = new Map();
let dragging = false, moved = false, grab = null, pinch = null, wheelTimer = 0;

function settle() {
  // the needle clicks onto the nearest rail, like a dial finding a station
  const n = pickFocus();
  if (n) cam.tx = n.x * LANE;
}

function railAt(px, py) {
  const u = cam.u + (py - needleY) / (UNIT * cam.z);
  const wx = cam.x + (px - needleX) / cam.z;
  let best = null, bestD = 40 / cam.z;
  for (const n of layout.nodes.values()) {
    if (n.u0 > u + 2) continue;
    const d = Math.abs(n.x * LANE - wx);
    if (d < bestD) { bestD = d; best = n; }
  }
  return best && { n: best, u: Math.max(u, best.u0) };
}

cv.addEventListener('pointerdown', (e) => {
  cv.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) {
    dragging = true;
    hurry = false;
    moved = false;
    grab = { x: e.clientX, y: e.clientY, cx: cam.x, cu: cam.u };
    cam.tx = cam.x;
    cam.tu = cam.u;
    cv.classList.add('dragging');
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: cam.z };
    moved = true;
  }
});

cv.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    cam.tz = cam.z = Math.max(0.3, Math.min(2.6, pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
    return;
  }
  if (!grab) return;
  const dx = e.clientX - grab.x, dy = e.clientY - grab.y;
  if (Math.hypot(dx, dy) > 5) moved = true;
  cam.x = cam.tx = clampX(grab.cx - dx / cam.z);
  cam.u = cam.tu = clampU(grab.cu - dy / (UNIT * cam.z));
});

function release(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (pointers.size) return;
  cv.classList.remove('dragging');
  dragging = false;
  grab = null;
  if (!moved && e.type === 'pointerup') {
    const hit = railAt(e.clientX, e.clientY);
    if (hit) {
      cam.tx = hit.n.x * LANE;
      cam.tu = clampU(hit.u);
    }
  } else settle();
}
cv.addEventListener('pointerup', release);
cv.addEventListener('pointercancel', release);

cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    cam.tz = Math.max(0.3, Math.min(2.6, cam.tz * Math.exp(-e.deltaY * 0.01)));
    return;
  }
  cam.tu = clampU(cam.tu + e.deltaY / (UNIT * cam.z));
  cam.tx = clampX(cam.tx + e.deltaX / cam.z);
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(settle, 260);
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (e.target === $('q')) return;
  if (e.key === 'Escape' && staged) return setStage(false);
  if (e.key === '/') { e.preventDefault(); $('q').focus(); return; }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    cam.tu = clampU(timeU(yearNow() + (e.key === 'ArrowDown' ? 1 : -1)));
  }
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && focus) {
    e.preventDefault();
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    let best = null;
    for (const n of layout.nodes.values()) {
      if (n.u0 > cam.u || (n.x - focus.x) * dir <= 0) continue;
      if (!best || Math.abs(n.x - focus.x) < Math.abs(best.x - focus.x)) best = n;
    }
    if (best) cam.tx = best.x * LANE;
  }
});

// ---------- search ----------

let rows = [], rowAt = 0;

// What can be offered without asking anyone: genres by name, a place, a year.
function localRows(raw) {
  const { text, year } = parseQuery(raw);
  if (!text) return year ? [{ kind: 'year', year }] : [];
  const out = rankGenres(dated, text, 6).map((g) => ({ kind: 'genre', g }));
  const place = placeMatch(dated, text);
  if (place) out.splice(out.length && norm(out[0].g.name) === text ? 1 : 0, 0, { kind: 'place', place });
  out.push({ kind: 'ask', text });
  return out;
}

function rowText(row) {
  if (row.kind === 'genre') return [row.g.name, `from ${row.g.year}`];
  if (row.kind === 'place') return [row.place.label, `${row.place.ids.length} genres started here`];
  if (row.kind === 'year') return [String(row.year), 'move the needle there'];
  if (row.kind === 'who') return [row.cand.name, row.cand.desc || row.cand.title];
  if (row.kind === 'busy') return [row.text, ''];
  return [`“${row.text}”`, 'look up an artist, DJ, label or night'];
}

function renderRows() {
  const el = $('hits');
  el.textContent = '';
  el.hidden = !rows.length;
  rows.forEach((row, i) => {
    const li = document.createElement('li');
    li.className = i === rowAt ? 'on' : '';
    const [label, note] = rowText(row);
    li.textContent = label;
    const span = document.createElement('span');
    span.textContent = note;
    li.append(span);
    if (row.kind !== 'busy') li.onmousedown = (e) => { e.preventDefault(); choose(row); };
    el.append(li);
  });
}

function closeSearch() {
  rows = [];
  renderRows();
  $('q').blur();
}

function choose(row) {
  const { year } = parseQuery($('q').value);
  if (row.kind === 'ask') return ask(row.text, year);
  if (row.kind === 'genre') {
    setLens(null);
    if (year && year < row.g.year) toast(`${row.g.name} starts around ${row.g.year}.`);
    flyTo(row.g.id, year ?? undefined);
  }
  if (row.kind === 'place') pinPlace(row.place, year);
  if (row.kind === 'year') cam.tu = clampU(timeU(row.year));
  if (row.kind === 'who') pick(row.cand, year);
  closeSearch();
}

// Anything that is not a genre or a place: ask Wikipedia what it is.
async function ask(text, year) {
  rows = [{ kind: 'busy', text: `Asking about “${text}”…` }];
  rowAt = 0;
  renderRows();
  let found = [];
  try {
    found = await lookup(text, dated);
    if (!found.length) {
      const name = await spelling(text).catch(() => null);
      if (name && norm(name) !== norm(text)) found = await lookup(name, dated);
      if (!found.length && name) found = [{ title: name, name, desc: 'found on iTunes', artist: true, genres: [], years: null }];
    }
  } catch {
    closeSearch();
    return toast('Could not reach Wikipedia.');
  }
  if (!found.length) {
    closeSearch();
    return toast(`Found nothing with a genre for “${text}”.`);
  }
  // two artists with one name (Tommy Cash, and Tommy Cash): let the listener say which
  const same = found.filter((c) => c.artist && norm(c.name) === norm(found[0].name));
  if (found[0].artist && same.length > 1) {
    rows = same.map((cand) => ({ kind: 'who', cand }));
    rowAt = 0;
    return renderRows();
  }
  pick(found[0], year);
  closeSearch();
}

function pick(cand, year) {
  if (cand.artist) return pinArtist(cand, year);
  setLens(null);
  toast(`${cand.title} → ${cand.genres[0].name}`);
  flyTo(cand.genres[0].id, year ?? cand.year ?? undefined);
}

$('q').addEventListener('input', () => {
  rows = localRows($('q').value);
  rowAt = 0;
  renderRows();
});
$('q').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    rowAt = (rowAt + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % Math.max(1, rows.length);
    renderRows();
  }
  if (e.key === 'Escape') closeSearch();
});
$('q').addEventListener('focus', () => {
  if (!rows.length) { rows = localRows($('q').value); renderRows(); }
});
$('q').addEventListener('blur', () => {
  if (!rows.some((r) => r.kind === 'busy' || r.kind === 'who')) $('hits').hidden = true;
});
$('search').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!rows.length) rows = localRows($('q').value);
  const row = rows[rowAt];
  if (row && row.kind !== 'busy') choose(row);
});

// ---------- what search pinned ----------

function setLens(next) {
  if (lens?.kind === 'place' && next?.kind !== 'place') cam.tz = 1;
  lens = next;
  panelKey = ''; // the card and the record are worked out again
  playing = null;
  lineup = [];
  $('pin').hidden = !lens;
  if (!lens) return;
  $('pinname').textContent = lens.name;
  $('pinnote').textContent = lens.note;
  let added = false;
  for (const id of lens.ids) added = show(id) || added;
  if (added) relayout();
  chips($('pinrails'), lens.ids.slice(0, 10), lens.yearFor, true);
}

// A place: every rail that did not start there fades.
function pinPlace(place, year) {
  const ids = place.ids.slice(0, 80);
  const total = place.ids.length;
  setLens({
    kind: 'place', name: `From ${place.label}`, ids, set: new Set(ids),
    note: total > ids.length ? `the ${ids.length} biggest of ${total} genres that started here` : `${total} genre${total === 1 ? '' : 's'} started here`,
    yearFor: (g) => g.year + 2,
  });
  // pull back until they are all in view
  const at = layout.nodes.get(ids[0]).x;
  const reach = Math.max(1, ...ids.map((id) => Math.abs(layout.nodes.get(id).x - at))) * LANE;
  cam.tz = Math.max(0.3, Math.min(1, (needleX - 24) / reach));
  flyTo(ids[0], year ?? undefined);
}

const lineage = (g) => {
  const names = [];
  for (let id = g.id; id; id = primary.get(id)) names.push(byId.get(id).name);
  return names;
};

// An artist: their rails are marked for the years they worked, and on those
// rails the records are their own, nearest the needle's year first.
async function pinArtist(cand, year) {
  toast(`Finding records by ${cand.name}…`);
  let found = null;
  try { found = await findArtist(cand.name, cand.genres.flatMap(lineage)); } catch { /* genres still work */ }
  let list = cand.genres;
  if (!list.length && found) {
    list = found.genreNames.map((name) => rankGenres(dated, norm(name), 1)[0])
      .filter((g, i) => g && norm(g.name) === norm(found.genreNames[i]));
  }
  if (!list.length) return toast(`Found ${cand.name}, but no genre to put them on.`);
  const tracks = found?.tracks || [];
  const trackYears = [...new Set(tracks.map((t) => t.year).filter(Boolean))].sort();
  const years = cand.years || (trackYears.length ? [trackYears[0], trackYears[trackYears.length - 1]] : [list[0].year, NOW]);
  const ids = list.map((g) => g.id);
  setLens({
    kind: 'artist', name: cand.name, note: cand.desc || '', ids, set: new Set(ids), tracks, years, trackYears,
    yearFor: (g) => Math.max(g.year, years[0], Math.min(years[1], yearNow())),
  });
  flyTo(ids[0], Math.max(list[0].year, year ?? tracks.find((t) => t.year)?.year ?? years[0] + 2));
  const span = `${years[0]}–${years[1] >= NOW ? 'now' : years[1]}`;
  toast(tracks.length ? `${cand.name}, ${span}: ${tracks.length} records. Move through time to hear them change.`
    : `${cand.name}, ${span}: no previews found, so the genre plays instead.`);
}

function nearestTracks(tracks, year) {
  return tracks.map((t, i) => [t.year ? Math.abs(t.year - year) : 99, i, t])
    .sort((a, b) => a[0] - b[0] || heard.has(a[2].preview) - heard.has(b[2].preview) || a[1] - b[1]).slice(0, 8).map((row) => ({ ...row[2], pinned: true }));
}

$('unpin').onclick = () => setLens(null);

// ---------- buttons ----------

$('sound').onclick = () => setSound(!player.on);
$('skip').onclick = () => advance(true);
$('ride').onclick = () => setRide(!ride);
$('see').onclick = () => setStage(true);
$('see').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') setStage(true); };
$('sceneclose').onclick = () => setStage(false);
$('sceneskip').onclick = () => advance(true);
$('scenelike').onclick = () => {
  $('like').click();
  $('scenelike').setAttribute('aria-pressed', $('like').getAttribute('aria-pressed'));
};
$('like').onclick = () => {
  const track = queue[queueAt];
  if (!track || !playing) return;
  const at = likes.findIndex((l) => l.preview === track.preview);
  if (at >= 0) likes.splice(at, 1);
  else likes.push({ id: playing.g.id, year: playing.year, title: track.title, artist: track.artist, art: track.art, preview: track.preview });
  localStorage.setItem('rails.likes', JSON.stringify(likes));
  $('like').setAttribute('aria-pressed', String(at < 0));
  refreshNext();
};

// ---------- start ----------

async function start() {
  resize();
  window.addEventListener('resize', () => { resize(); if (staged) stage.resize(); });
  genres = await (await fetch('data/genres.json')).json();
  dated = genres.filter((g) => g.year);
  for (const g of dated) byId.set(g.id, g);
  primary = primaryParents(dated, byId);
  for (const g of dated) {
    const p = primary.get(g.id);
    if (p) branches.set(p, [...(branches.get(p) || []), g.id]);
    for (const pid of g.parents) offspring.set(pid, [...(offspring.get(pid) || []), g.id]);
  }
  dated.slice().sort((a, b) => b.pop - a.pop).slice(0, START_COUNT).forEach((g) => show(g.id));

  const [, id, year] = decodeURIComponent(location.hash).match(/^#([^@]+)@?(\d{4})?$/) || [];
  const first = byId.get(id) || byId.get('jungle') || dated.slice().sort((a, b) => b.pop - a.pop)[0];
  show(first.id);
  layout = buildLayout(byId, primary, shown);
  // history unrolls from the top on arrival: oldest rails first
  const t = performance.now();
  for (const n of layout.nodes.values()) {
    n.t0 = t + n.u0 * 9;
    n.inked = 0;
  }
  cam.x = cam.tx = layout.nodes.get(first.id).x * LANE;
  cam.u = Math.max(0, timeU(first.year) - 30);
  flyTo(first.id, Number(year) || (id ? undefined : 1994));
  refreshNext();
  if (new URLSearchParams(location.search).has('sound')) setSound(true);
  requestAnimationFrame(frame);
}

start();
