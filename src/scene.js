// The record, seen. Its sleeve is printed the way sleeves are: as halftone dots
// in four inks, cyan, magenta, yellow and black, laid over each other on paper.
// Here every dot is a particle. They come off the sleeve and settle into other
// things the song can be: a globe that swells where the spectrum is loud, a
// record whose grooves are the song's own loudness, a landscape of the last few
// seconds of spectrum, the genre's name. The song's measured beat decides when
// they change and how they move (see vibe.js).

import { BANDS, hear } from './vibe.js';

const SLEEVE = 0, RECORD = 1, LAND = 2, GLOBE = 3, WORD = 4, CLOUD = 5;
const ORDER = [SLEEVE, GLOBE, RECORD, LAND, WORD];
const PAPER = [0.941, 0.914, 0.839];
const ROW = 0.12; // seconds between the landscape's ridgelines

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec4 a_seed;   // four random numbers
layout(location = 1) in vec2 a_cell;   // a place on the sleeve, 0 to 1
layout(location = 2) in vec2 a_word;   // a place in the genre's name
layout(location = 3) in vec2 a_kind;   // x: which ink (0 C, 1 M, 2 Y, 3 K); y: 1 for the dots of the sleeve's grid

uniform mat4 u_view;
uniform vec2 u_res;
uniform float u_px, u_cell, u_time, u_flow;
uniform int u_from, u_to;
uniform float u_morph, u_chaos;
uniform float u_bass, u_high, u_pulse, u_hit, u_kick;
uniform float u_turb, u_play, u_spin, u_scroll, u_rowStep, u_live, u_slip;
uniform sampler2D u_art0, u_art1, u_spec;
uniform float u_artMix;

out vec3 v_ink;
out float v_alpha;

struct Dot { vec3 p; float size; vec2 uv; float black; float loose; };

vec3 art(vec2 uv) { return mix(texture(u_art0, uv).rgb, texture(u_art1, uv).rgb, u_artMix); }

// loudness of one slice of the spectrum (0 low, 1 high) at a point in the track (0 start, 1 end)
float spec(float band, float when) {
  float made = .45 + .35 * sin(band * 9. + u_time * 1.7) * sin(when * 50.);
  return mix(made, texture(u_spec, vec2((band * ${BANDS}. + .5) / ${BANDS + 1}., when)).r, u_live);
}
float loudness(float when) {
  return mix(.5 + .3 * sin(when * 60.), texture(u_spec, vec2(${BANDS}.5 / ${BANDS + 1}., when)).r, u_live);
}

// a cheap swirling flow: sines folded back into themselves
vec3 swirl(vec3 p, float t) {
  vec3 q = p;
  for (int i = 0; i < 3; i++) {
    float f = 1.3 + float(i) * .9, o = float(i);
    q += .34 / f * vec3(
      sin(q.y * f + t * .9 + o * 1.7) + cos(q.z * f * 1.3 - t * .6),
      sin(q.z * f + t * .7 + o * 2.3) + cos(q.x * f * 1.2 + t * .8),
      sin(q.x * f - t * .5 + o * .9) + cos(q.y * f * 1.1 + t * .4));
  }
  return q - p;
}

Dot sleeve() {
  vec3 c = art(a_cell);
  float dark = 1. - dot(c, vec3(.299, .587, .114));
  // the four inks of a cell sit a little apart, as on a printed page
  vec2 apart = (vec2(mod(a_kind.x, 2.), floor(a_kind.x / 2.)) - .5) * .36 * u_cell;
  Dot d;
  d.p = vec3((a_cell.x - .5) * 1.7 + apart.x, (.5 - a_cell.y) * 1.7 + apart.y, dark * (.02 + .09 * u_bass) - .04);
  d.size = a_kind.y * u_cell * (1.4 + .5 * u_kick);
  d.uv = a_cell;
  d.black = 0.;
  d.loose = .014 * u_hit;
  return d;
}

Dot record() {
  float r = sqrt(mix(.02, 1., a_seed.x));
  float turn = a_seed.y * 6.2832;
  bool label = r < .36;
  float ring = (floor((r - .36) / .64 * 44.) + .5) / 44.;
  float when = 1. - ring;                       // a record plays from the rim inwards
  float loud = loudness(when);
  float needle = label ? 0. : exp(-pow((when - u_play) / .012, 2.));
  if (!label) r = .36 + .64 * ring + (a_seed.z - .5) * (.0008 + .0075 * loud); // a loud passage cuts a wider groove
  float a = turn + u_spin;
  Dot d;
  d.p = vec3(cos(a) * r, needle * (.03 + .1 * u_pulse), sin(a) * r) * vec3(.96, 1., .96);
  d.uv = label ? .5 + vec2(cos(turn), sin(turn)) * r / .36 * .5 : a_cell;
  d.size = label ? .0085 : .0036 + .0034 * loud + needle * .011;
  d.black = label ? 0. : .85 * (1. - needle);
  d.loose = 0.;
  return d;
}

Dot land() {
  const float ROWS = 44.;
  float row = floor(a_seed.y * ROWS);
  float back = (row + fract(u_scroll)) / ROWS;  // 0 at the front, where it is now
  float when = (floor(u_scroll) - row) * u_rowStep;
  float h = when < 0. ? 0. : spec(a_seed.x, when);
  Dot d;
  d.p = vec3((a_seed.x - .5) * 2.5, h * h * .5 * (1. - back * .4) - .32, .95 - back * 2.1);
  d.size = .0062 * (1. - back * .35);
  d.uv = vec2(a_seed.x, back);
  d.black = .12;
  d.loose = 0.;
  return d;
}

// A globe turned on a lathe: sixty hoops, each one a slice of the spectrum,
// low notes at the equator and high ones at the poles. A hoop widens when its
// slice is loud, so the outline is the sound of this instant.
Dot globe() {
  const float HOOPS = 60.;
  float lat = (floor(a_seed.x * HOOPS) + .5) / HOOPS;
  float y = lat * 2. - 1.;
  float turn = a_seed.y * 6.2832 + u_time * (.18 + .3 * lat);
  float swell = spec(abs(y) * .96, u_play);
  float r = sqrt(1. - y * y) * (.56 + .4 * swell * swell + .06 * u_kick) * (1. + (a_seed.z - .5) * .035);
  Dot d;
  d.p = vec3(cos(turn) * r, y * .8, sin(turn) * r);
  d.uv = vec2(a_seed.y, 1. - lat);
  d.size = .0058;
  d.black = .04;
  d.loose = .012 + .07 * u_turb * u_hit;
  return d;
}

Dot word() {
  Dot d;
  d.p = vec3(a_word, (a_seed.z - .5) * (.05 + .5 * u_kick));
  d.uv = a_word * vec2(.4, .7) + .5;
  d.size = .0064 * step(fract(a_seed.x * 13.7 + a_seed.y * 7.1), .62);
  d.black = .1;
  d.loose = .012 + .05 * u_high;
  return d;
}

Dot cloud() {
  Dot d;
  d.p = (a_seed.xyz * 2. - 1.) * vec3(1.5, .9, .9);
  d.uv = a_cell;
  d.size = .0066;
  d.black = .06;
  d.loose = .55;
  return d;
}

Dot shape(int id) {
  if (id == ${SLEEVE}) return sleeve();
  if (id == ${RECORD}) return record();
  if (id == ${LAND}) return land();
  if (id == ${GLOBE}) return globe();
  if (id == ${WORD}) return word();
  return cloud();
}

const vec3 INKS[4] = vec3[4](vec3(0., .62, .87), vec3(.9, 0., .47), vec3(1., .85, 0.), vec3(.085, .085, .08));
const vec2 SLIP[4] = vec2[4](vec2(-1., .3), vec2(.6, -.8), vec2(.2, 1.), vec2(0.));

void main() {
  Dot A = shape(u_from), B = shape(u_to), C = cloud();
  // each dot leaves in its own time, and passes through disorder on the way
  float k = clamp(u_morph * 1.7 - a_seed.w * .7, 0., 1.);
  k = k * k * (3. - 2. * k);
  float ch = clamp(u_chaos * 1.4 - a_seed.w * .4, 0., 1.);
  ch = ch * ch * (3. - 2. * ch);

  vec3 p = mix(mix(A.p, B.p, k), C.p, ch);
  float size = mix(mix(A.size, B.size, k), C.size, ch);
  float black = mix(mix(A.black, B.black, k), C.black, ch);
  float loose = mix(mix(A.loose, B.loose, k) + .5 * sin(3.1416 * k), C.loose, ch);
  vec2 uv = ch > .5 ? C.uv : (k > .5 ? B.uv : A.uv);
  p += swirl(p * 1.1, u_flow) * loose;

  vec3 c = art(uv);
  int plate = int(a_kind.x + .5);
  float top = max(c.r, max(c.g, c.b)), low = min(c.r, min(c.g, c.b));
  // On the sleeve, a true separation: how much of each ink the picture calls
  // for at that spot (with colour kept under the black, so black prints solid).
  float key = 1. - top;
  vec3 cmy = (1. - c - key * .8) / max(.001, 1. - key * .8);
  float exact = plate == 3 ? key : cmy[plate];
  // Off the sleeve the dots keep only its palette: the pure hue of that spot,
  // black where it is dark, and nothing at all where it is white or grey, so
  // the paper shows through and the colours stay clean.
  vec3 hue = 1. - (c - low) / max(.001, top - low);
  float free = plate == 3 ? 0. : hue[plate] * smoothstep(.08, .3, top - low);
  float onSleeve = ((u_from == ${SLEEVE} ? 1. - k : 0.) + (u_to == ${SLEEVE} ? k : 0.)) * (1. - ch);
  float dice = fract(a_seed.w * 7.31 + a_seed.z * 3.7);
  // (a dot only changes ink while it is off the sleeve: on it, its plate is its place)
  if (onSleeve < .5 && dice < max(black, pow(key, 1.5))) { plate = 3; free = 1.; }
  float want = clamp(onSleeve < .5 ? free : exact, 0., 1.);
  size *= sqrt(want);
  // hi-hats make some of them flare
  size *= 1. + 1.3 * u_high * (1. - onSleeve) * step(.93, fract(a_seed.z * 91.7 + floor(u_time * 12.) * .37));

  gl_Position = u_view * vec4(p, 1.);
  gl_Position.xy += SLIP[plate] * u_slip * 2. / u_res * gl_Position.w; // the plates never quite line up
  float px = size * u_px / gl_Position.w;
  gl_PointSize = max(px, 1.3);
  v_alpha = mix(.4, 1., want) * min(1., px * px / 1.69);
  v_ink = INKS[plate];
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 v_ink;
in float v_alpha;
out vec4 colour;
void main() {
  float r = length(gl_PointCoord - .5) * 2.;
  float dot_ = 1. - smoothstep(1. - fwidth(r) * 1.5, 1., r);
  // ink does not lie evenly on paper
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  colour = vec4(mix(vec3(1.), v_ink, dot_ * v_alpha * (.74 + .3 * grain)), 1.);
}`;

const UNIFORMS = ['view', 'res', 'px', 'cell', 'time', 'flow', 'from', 'to', 'morph', 'chaos', 'bass', 'high', 'pulse',
  'hit', 'kick', 'turb', 'play', 'spin', 'scroll', 'rowStep', 'live', 'slip', 'art0', 'art1', 'spec', 'artMix'];

// camera for each formation: [turn, tilt down, distance]
const CAMERA = {
  [SLEEVE]: (t) => [Math.sin(t * 0.31) * 0.38, Math.sin(t * 0.23) * 0.13, 3.25],
  [RECORD]: (t) => [Math.sin(t * 0.17) * 0.5, 0.88 + Math.sin(t * 0.3) * 0.1, 3.1],
  [LAND]: (t) => [Math.sin(t * 0.2) * 0.32, 0.4 + Math.sin(t * 0.27) * 0.05, 3.2],
  [GLOBE]: (t) => [Math.sin(t * 0.21) * 0.4, 0.3 + Math.sin(t * 0.33) * 0.14, 3.3],
  [WORD]: (t) => [Math.sin(t * 0.37) * 0.34, Math.sin(t * 0.29) * 0.12, 3.25],
  [CLOUD]: (t) => [Math.sin(t * 0.2) * 0.5, 0.15, 3.6],
};

function multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return out;
}

export class Scene {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL 2 is not available');
    this.canvas = canvas;
    this.gl = gl;
    const small = Math.min(window.innerWidth, window.innerHeight) < 700;
    this.grid = small ? 72 : 100;       // sleeve cells across
    this.count = small ? 60000 : 150000;

    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    this.u = Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(program, `u_${name}`)]));

    const n = this.count, g = this.grid;
    const seed = new Float32Array(n * 4).map(() => Math.random());
    const cell = new Float32Array(n * 2), kind = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const at = Math.floor(i / 4);
      const onGrid = at < g * g;
      cell[i * 2] = onGrid ? (at % g + 0.5) / g : Math.random();
      cell[i * 2 + 1] = onGrid ? (Math.floor(at / g) + 0.5) / g : Math.random();
      kind[i * 2] = i % 4;
      kind[i * 2 + 1] = onGrid ? 1 : 0;
    }
    gl.bindVertexArray(gl.createVertexArray());
    const attribute = (at, data, width, usage = gl.STATIC_DRAW) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, width, gl.FLOAT, false, 0, 0);
      return buffer;
    };
    attribute(0, seed, 4);
    attribute(1, cell, 2);
    this.wordBuffer = attribute(2, new Float32Array(n * 2), 2, gl.DYNAMIC_DRAW);
    attribute(3, kind, 2);

    const texture = (unit) => {
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      return tex;
    };
    this.arts = [texture(0), texture(1)]; // [the sleeve before, the sleeve now]
    this.specTex = texture(2);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
    gl.uniform1i(this.u.art0, 0);
    gl.uniform1i(this.u.art1, 1);
    gl.uniform1i(this.u.spec, 2);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.DST_COLOR, gl.ZERO); // inks darken what is under them, as on paper

    this.key = null;        // the track on show
    this.analysis = null;
    this.next = null;       // a track waiting for the dots to scatter before it takes over
    this.held = null;       // the formation frozen while they scatter
    this.clock = 0;         // seconds into the track
    this.seek = 0;          // where to start the next track's clock (for screenshots)
    this.chaos = 1;         // 1: scattered. They gather on arrival.
    this.live = 0;          // how much the measured song (not guesswork) drives things
    this.artMix = 1;
    this.flow = 0;
    this.spin = 0;
    this.last = 0;
    this.cam = [0, 0.15, 3.6];
    this.paint(0, this.plain('#22305a'));
    this.paint(1, this.plain('#22305a'));
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.canvas.clientWidth * dpr);
    this.canvas.height = Math.round(this.canvas.clientHeight * dpr);
    if (this.wordText) this.setWord(this.wordText);
  }

  // A stand-in sleeve for a record without one, in the rail's colour.
  plain(colour) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d');
    x.fillStyle = '#f4efe2';
    x.fillRect(0, 0, 64, 64);
    x.fillStyle = colour;
    for (let i = -64; i < 64; i += 16) {
      x.beginPath();
      x.moveTo(i, 64); x.lineTo(i + 64, 0); x.lineTo(i + 72, 0); x.lineTo(i + 8, 64);
      x.fill();
    }
    x.fillStyle = '#151515';
    x.beginPath();
    x.arc(32, 32, 15, 0, Math.PI * 2);
    x.fill();
    return c;
  }

  paint(slot, image) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + slot);
    gl.bindTexture(gl.TEXTURE_2D, this.arts[slot]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
  }

  // The genre's name as places for the dots to stand.
  setWord(text) {
    this.wordText = text;
    // on a tall screen the name runs down the page, as it does along a rail
    const wide = this.canvas.width >= this.canvas.height;
    const box = wide ? [2.5, 1.25] : [3.0, 1.4];
    const c = document.createElement('canvas');
    c.width = Math.round(box[0] * 400);
    c.height = Math.round(box[1] * 400);
    const x = c.getContext('2d', { willReadFrequently: true });
    const words = text.toUpperCase().split(/\s+/);
    // one line if short, otherwise two of about equal length
    let lines = [words.join(' ')];
    if (lines[0].length > 11 && words.length > 1) {
      let best = 1;
      for (let i = 1; i < words.length; i++) {
        const gap = (at) => Math.abs(words.slice(0, at).join(' ').length - words.slice(at).join(' ').length);
        if (gap(i) < gap(best)) best = i;
      }
      lines = [words.slice(0, best).join(' '), words.slice(best).join(' ')];
    }
    const font = (px) => `700 ${px}px "DIN Condensed","Avenir Next Condensed","Arial Narrow",sans-serif`;
    x.font = font(100);
    const widest = Math.max(...lines.map((line) => x.measureText(line).width));
    const px = Math.min(c.width * 0.94 / widest, c.height * 0.92 / (lines.length * 0.86)) * 100;
    x.font = font(px);
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    lines.forEach((line, i) => x.fillText(line, c.width / 2, c.height / 2 + (i - (lines.length - 1) / 2) * px * 0.86 + px * 0.05));
    const data = x.getImageData(0, 0, c.width, c.height).data;
    const filled = [];
    for (let i = 3; i < data.length; i += 4) if (data[i] > 128) filled.push(i >> 2);
    const out = new Float32Array(this.count * 2);
    for (let i = 0; i < this.count && filled.length; i++) {
      const at = filled[Math.floor(Math.random() * filled.length)];
      const along = (at % c.width + Math.random()) / c.width - 0.5;
      const down = (Math.floor(at / c.width) + Math.random()) / c.height - 0.5;
      out[i * 2] = wide ? along * box[0] : -down * box[1];
      out[i * 2 + 1] = wide ? -down * box[1] : -along * box[0];
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.wordBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, out);
  }

  // A new record. The dots scatter first, then gather as its sleeve.
  setTrack({ key, art, word, colour }) {
    if (key === this.key || key === this.next?.key) return;
    const next = { key, word, image: null, since: performance.now() };
    const settle = (image) => { if (this.next === next) next.image = image; };
    if (art) {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // the picture has to be readable to be printed
      img.onload = () => settle(img);
      img.onerror = () => settle(this.plain(colour));
      img.src = art;
    } else next.image = this.plain(colour);
    if (this.key !== null) this.held = this.timeline(this.clock);
    this.next = next;
  }

  setAnalysis(key, analysis) {
    if (!analysis || (key !== this.key && key !== this.next?.key)) return;
    if (key !== this.key) { this.next.analysis = analysis; return; }
    this.analysis = analysis;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, BANDS + 1, analysis.frames, 0, gl.RED, gl.UNSIGNED_BYTE, analysis.packed);
  }

  // Which formations the dots are between at a moment of the track: a new one
  // every few bars, always starting on a beat.
  timeline(time) {
    const beat = this.analysis ? this.analysis.beat : 0.5;
    const hold = Math.max(4, Math.round(5.6 / beat / 4) * 4) * beat;
    const at = Math.max(0, time - (this.analysis ? this.analysis.first : 0));
    const part = Math.floor(at / hold);
    return {
      from: part ? ORDER[(part - 1) % ORDER.length] : CLOUD,
      to: ORDER[part % ORDER.length],
      morph: Math.min(1, (at - part * hold) / Math.min(1.5, beat * 3)),
    };
  }

  // audio: the element that is playing; sounding: whether it is playing this track right now.
  render(now, audio, sounding) {
    const gl = this.gl, u = this.u;
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
    this.last = now;

    // a waiting record takes over once the dots have scattered and its sleeve has arrived
    if (this.next) {
      const waited = now - this.next.since;
      if ((this.chaos > 0.96 || this.key === null) && (this.next.image || waited > 4000)) {
        const next = this.next;
        this.next = this.held = null;
        this.key = next.key;
        this.analysis = null;
        this.live = 0;
        this.clock = this.seek;
        this.seek = 0;
        [this.arts[0], this.arts[1]] = [this.arts[1], this.arts[0]];
        this.paint(1, next.image || this.plain('#22305a'));
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.arts[0]);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.arts[1]);
        this.artMix = 0;
        this.setWord(next.word);
        if (next.analysis) this.setAnalysis(next.key, next.analysis);
      }
    }
    const ease = (rate) => 1 - Math.exp(-dt * rate);
    this.chaos += ((this.next ? 1 : 0) - this.chaos) * ease(this.next ? 6 : 2.2);
    this.artMix += (1 - this.artMix) * ease(2.5);
    this.live += ((this.analysis ? 1 : 0) - this.live) * ease(3);

    // keep time with the audio, without its clock's stutter
    const playing = sounding && !this.next;
    if (playing) {
      const at = audio.currentTime;
      this.clock = Math.abs(at - this.clock) > 0.15 ? at : this.clock + dt + (at - this.clock) * 0.05;
    } else if (!this.next) this.clock += dt;

    const a = this.analysis;
    const m = a && playing ? hear(a, this.clock + 0.03)
      : { bass: 0.3, high: 0.15, hit: 0, kick: 0.3 * Math.exp(-(this.clock * 2 % 1) * 3.5), pulse: 0.5 * Math.exp(-(this.clock * 2 % 1) * 3.5) };
    const energy = a ? a.energy : 0.5, locked = a ? a.locked : 0.3;
    // a song locked to its beat moves in steps on the beat; a loose one drifts
    this.flow += dt * (0.2 + 0.6 * energy) * (1 - locked + locked * m.pulse / 0.277);
    this.spin += dt * 3.49 * (playing ? 1 : 0.25); // 33 1/3 turns a minute

    const t = now / 1000;
    const { from, to, morph } = this.held || this.timeline(this.clock);
    const smooth = morph * morph * (3 - 2 * morph);
    const camA = CAMERA[from](t), camB = CAMERA[to](t), camC = CAMERA[CLOUD](t);
    const want = camA.map((v, i) => (v + (camB[i] - v) * smooth) * (1 - this.chaos) + camC[i] * this.chaos);
    for (let i = 0; i < 3; i++) this.cam[i] += (want[i] - this.cam[i]) * ease(4);

    const w = this.canvas.width, h = this.canvas.height, aspect = w / h;
    const f = 1 / Math.tan(19 * Math.PI / 180);
    const dist = this.cam[2] * Math.max(1, 0.86 / aspect) * (1 - 0.04 * m.kick * energy);
    const [cy, sy, cx, sx] = [Math.cos(this.cam[0]), Math.sin(this.cam[0]), Math.cos(this.cam[1]), Math.sin(this.cam[1])];
    const view = multiply(
      [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, -1.002, -1, 0, 0, -0.2, 0],
      multiply([1, 0, 0, 0, 0, cx, sx, 0, 0, -sx, cx, 0, 0, 0, -dist, 1], [cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1]),
    );

    gl.viewport(0, 0, w, h);
    gl.clearColor(...PAPER, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix4fv(u.view, false, view);
    gl.uniform2f(u.res, w, h);
    gl.uniform1f(u.px, f * h / 2);
    gl.uniform1f(u.cell, 1.7 / this.grid);
    gl.uniform1f(u.time, t % 3600);
    gl.uniform1f(u.flow, this.flow);
    gl.uniform1i(u.from, from);
    gl.uniform1i(u.to, to);
    gl.uniform1f(u.morph, morph);
    gl.uniform1f(u.chaos, this.chaos);
    gl.uniform1f(u.bass, m.bass);
    gl.uniform1f(u.high, m.high);
    gl.uniform1f(u.pulse, m.pulse);
    gl.uniform1f(u.hit, m.hit);
    gl.uniform1f(u.kick, m.kick);
    gl.uniform1f(u.turb, 0.3 + 0.7 * energy);
    gl.uniform1f(u.play, a ? Math.min(1, this.clock / a.duration) : (this.clock / 30) % 1);
    gl.uniform1f(u.spin, this.spin);
    gl.uniform1f(u.scroll, this.clock / ROW);
    gl.uniform1f(u.rowStep, ROW / (a ? a.duration : 30));
    gl.uniform1f(u.live, this.live);
    gl.uniform1f(u.slip, (0.6 + 3.2 * m.hit) * Math.min(window.devicePixelRatio || 1, 2));
    gl.uniform1f(u.artMix, this.artMix);
    gl.drawArrays(gl.POINTS, 0, this.count);
  }
}
