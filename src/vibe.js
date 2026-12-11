import { previewFile } from './sound.js';

// Listens to a whole preview before it is shown: the file is fetched and
// decoded on the side (the audio element that plays it is left alone), then
// measured for tempo, where the beats fall, and how loud each part of the
// spectrum is at every moment. The scene reads the result by playback time,
// so it can also look ahead.

const RATE = 22050;       // samples a second after halving
const SIZE = 1024;        // samples per look
const HOP = 512;          // samples between looks
export const BANDS = 64;  // slices of the spectrum, low to high, 40 Hz to 10 kHz
const FPS = RATE / HOP;

const done = new Map();

function decode(buffer) {
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Offline(1, 1, 44100);
  // the callback form: older Safari has no promise here
  return new Promise((resolve, reject) => ctx.decodeAudioData(buffer, resolve, reject));
}

// In-place FFT of real input; returns magnitudes of the lower half.
function spectrum(re, im, out) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  for (let i = 0; i < n / 2; i++) out[i] = Math.hypot(re[i], im[i]);
}

const quantile = (values, q) => {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
};

// Scales a row of numbers so its usual peak is 1.
function level(values, q = 0.95) {
  const top = quantile(values, q) || 1;
  for (let i = 0; i < values.length; i++) values[i] = Math.min(1, values[i] / top);
  return values;
}

function measure(audio, hint) {
  // mono, at half the rate
  const chans = Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c));
  const step = Math.max(1, Math.round(audio.sampleRate / RATE));
  const mono = new Float32Array(Math.floor(audio.length / step));
  for (let i = 0; i < mono.length; i++) {
    let sum = 0;
    for (const ch of chans) for (let k = 0; k < step; k++) sum += ch[i * step + k];
    mono[i] = sum / (chans.length * step);
  }
  const frames = Math.max(1, Math.floor((mono.length - SIZE) / HOP));
  const window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
  // which FFT bins fall in each band
  const edge = (b) => 40 * (10000 / 40) ** (b / BANDS) / (RATE / SIZE);
  const re = new Float32Array(SIZE), im = new Float32Array(SIZE), mag = new Float32Array(SIZE / 2);
  const spec = new Float32Array(frames * BANDS);
  const loud = new Float32Array(frames), flux = new Float32Array(frames), thump = new Float32Array(frames);
  let centre = 0, low = 0, total = 0, square = 0;
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < SIZE; i++) { re[i] = mono[f * HOP + i] * window[i]; im[i] = 0; }
    spectrum(re, im, mag);
    for (let b = 0; b < BANDS; b++) {
      const from = edge(b), to = Math.max(edge(b + 1), from + 1);
      let sum = 0, count = 0;
      for (let i = Math.floor(from); i < to && i < mag.length; i++) { sum += mag[i]; count++; }
      const v = Math.log1p(8 * sum / Math.max(1, count));
      spec[f * BANDS + b] = v;
      if (f) {
        const rise = Math.max(0, v - spec[(f - 1) * BANDS + b]);
        flux[f] += rise;
        if (b < 10) thump[f] += rise;
      }
      loud[f] += v;
    }
    for (let i = 1; i < mag.length; i++) {
      const p = mag[i] * mag[i];
      centre += p * i; total += p;
      if (i * RATE / SIZE < 150) low += p;
    }
  }
  for (let i = 0; i < mono.length; i++) square += mono[i] * mono[i];

  // every band scaled to its own usual peak, so quiet highs still show
  const column = new Float32Array(frames);
  for (let b = 0; b < BANDS; b++) {
    for (let f = 0; f < frames; f++) column[f] = spec[f * BANDS + b];
    const top = quantile(column, 0.97) || 1;
    for (let f = 0; f < frames; f++) spec[f * BANDS + b] = Math.min(1, spec[f * BANDS + b] / top);
  }
  level(loud, 0.98); level(flux); level(thump);

  // tempo: the spacing and offset at which evenly spaced taps land on the most onsets
  let best = { score: -1, period: FPS / 2, phase: 0 };
  let mean = 0;
  for (let f = 0; f < frames; f++) mean += flux[f];
  mean /= frames;
  const tap = (at) => {
    const i = Math.floor(at), k = at - i;
    return i + 1 < frames ? flux[i] * (1 - k) + flux[i + 1] * k : 0;
  };
  for (let bpm = 64; bpm <= 200; bpm += 0.5) {
    const period = FPS * 60 / bpm;
    // people hear most music near 120; a genre with a tempo of its own narrows that
    const prior = Math.exp(-0.5 * (Math.log2(bpm / (hint || 122)) / (hint ? 0.22 : 0.45)) ** 2);
    for (let phase = 0; phase < period; phase++) {
      let sum = 0, count = 0;
      for (let at = phase; at < frames - 1; at += period) { sum += tap(at) + 0.5 * tap(at + period / 2); count++; }
      const score = sum / count * prior;
      if (score > best.score) best = { score, period, phase, raw: sum / count };
    }
  }
  const bpm = FPS * 60 / best.period;
  const duration = mono.length / RATE;
  const rms = Math.sqrt(square / mono.length);
  const energy = Math.max(0, Math.min(1, (20 * Math.log10(rms + 1e-6) + 28) / 22));
  const hz = total ? centre / total * RATE / SIZE : 1000;
  const bright = Math.max(0, Math.min(1, Math.log2(hz / 600) / 2.6));
  const locked = Math.max(0, Math.min(1, (best.raw / (1.5 * mean || 1) - 1.05) / 1.1));

  const packed = new Uint8Array(frames * (BANDS + 1)); // the last column is overall loudness
  for (let f = 0; f < frames; f++) {
    for (let b = 0; b < BANDS; b++) packed[f * (BANDS + 1) + b] = spec[f * BANDS + b] * 255;
    packed[f * (BANDS + 1) + BANDS] = loud[f] * 255;
  }
  return {
    bpm, beat: 60 / bpm, first: best.phase / FPS, duration, frames, spec, packed, loud, flux, thump,
    energy, bright, locked, bassy: total ? low / total : 0,
    words: [
      `${Math.round(bpm)} bpm`,
      energy < 0.4 ? 'quiet' : energy < 0.62 ? 'steady' : energy < 0.84 ? 'driving' : 'flat out',
      bright < 0.35 ? 'dark' : bright < 0.62 ? 'warm' : 'bright',
      locked > 0.55 ? 'locked to the beat' : locked > 0.25 ? 'swinging' : 'loose',
    ],
  };
}

// The measurements for a preview, or null if it cannot be fetched or decoded.
// `hint` is the tempo the genre is known for, if it has one.
export function analyse(url, hint) {
  if (!done.has(url)) {
    done.set(url, (async () => {
      try {
        const file = await previewFile(url);
        // decoding takes the bytes away, and the player may still want them
        return file ? measure(await decode(file.slice(0)), hint) : null;
      } catch {
        return null;
      }
    })());
    if (done.size > 12) done.delete(done.keys().next().value);
  }
  return done.get(url);
}

// What the music is doing at a moment: each value 0 to 1.
export function hear(a, time) {
  const at = Math.max(0, Math.min(a.frames - 1.001, time * FPS));
  const f = Math.floor(at), k = at - f;
  const band = (from, to) => {
    let sum = 0;
    for (let b = from; b < to; b++) sum += a.spec[f * BANDS + b] * (1 - k) + a.spec[(f + 1) * BANDS + b] * k;
    return sum / (to - from);
  };
  // onsets ring on for a moment instead of flashing for one frame
  let hit = 0, kick = 0;
  for (let back = 0; back < 8 && f - back >= 0; back++) {
    const fade = Math.exp(-(back + k) * 0.55);
    hit = Math.max(hit, a.flux[f - back] * fade);
    kick = Math.max(kick, a.thump[f - back] * fade);
  }
  const beats = (time - a.first) / a.beat;
  return {
    bass: band(0, 10), mid: band(18, 40), high: band(46, BANDS), loud: a.loud[f], hit, kick,
    beats, pulse: Math.exp(-(beats - Math.floor(beats)) * 3.5),
  };
}
