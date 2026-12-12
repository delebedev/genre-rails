#!/usr/bin/env node
// Screenshots of the page in set states, for judging a visual change.
//
// Each run shoots every state below in headless Chrome and files the pictures
// under shots/<label>/. shots/index.html then shows all labels side by side,
// so the loop for a visual change is:
//
//     node tools/shots.mjs before
//     ...edit...
//     node tools/shots.mjs after
//     open shots/index.html
//
// No packages: it serves the working copy itself and talks to Chrome over the
// DevTools protocol with Node's own WebSocket. Page errors are printed next to
// the shot they happened in. shots/ is not committed; its .profile keeps the
// browser's cache of found records, so later runs make fewer lookups.
// Usage: node tools/shots.mjs [label] [--only name-part]

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const OUT = join(ROOT, 'shots');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };

// What tells a state is ready to be shot, as an expression run in the page.
const CHART = `document.getElementById('title').textContent.trim().length > 0`;
const PLAYING = `/playing/.test(document.getElementById('sound').textContent)`;
const ZOOM = (by) => `document.getElementById('chart').dispatchEvent(new WheelEvent('wheel', { deltaY: ${by}, ctrlKey: true, metaKey: true, bubbles: true, cancelable: true }))`;
const SCENE = `!document.getElementById('scene').hidden && !/^(listening…)?$/.test(document.getElementById('scenevibe').textContent)`;

// name, screen, address, ready, ms to let it settle after that, and optionally
// something to do in the page once it is ready. Headless Chrome draws slowly
// enough to be taken for a weak phone, so every address asks for the printed
// screens ("tints=screen") unless it says otherwise.
// "?scene=<seconds>" opens the record scene without a tap, that far into the
// track (see the note on `shot` in src/main.js).
const STATES = [
  ['chart-jungle-1994', DESKTOP, '#jungle@1994', CHART, 2500],
  ['chart-rock-1972', DESKTOP, '#rock@1972', CHART, 2500],
  ['chart-techno-2005', DESKTOP, '#techno@2005', CHART, 2500],
  ['chart-blues-1935', DESKTOP, '#blues@1935', CHART, 2500],
  ['chart-flat-tints', DESKTOP, '?tints=flat#jungle@1994', CHART, 2500],
  ['chart-zoomed-out', DESKTOP, '#house@1990', CHART, 2500, ZOOM(240)],
  ['chart-zoomed-in', DESKTOP, '#house@1990', CHART, 2500, ZOOM(-70)],
  ['chart-jungle-1994-phone', PHONE, '#jungle@1994', CHART, 2500],
  ['chart-sound', DESKTOP, '?sound#jungle@1994', PLAYING, 9000],
  ['chart-sound-phone', PHONE, '?sound#techno@1995', PLAYING, 9000],
  ['scene-sleeve', DESKTOP, '?scene=1#techno@1995', SCENE, 2000],
  ['scene-globe', DESKTOP, '?scene=7#techno@1995', SCENE, 2000],
  ['scene-record', DESKTOP, '?scene=12#techno@1995', SCENE, 2000],
  ['scene-word-phone', PHONE, '?scene=23#techno@1995', SCENE, 2000],
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function serve() {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const file = join(ROOT, path.endsWith('/') ? path + 'index.html' : path);
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

async function browser() {
  const child = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(OUT, '.profile')}`,
    '--hide-scrollbars', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader',
    '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const address = await new Promise((done, fail) => {
    let text = '';
    child.stderr.on('data', (chunk) => {
      text += chunk;
      const found = text.match(/DevTools listening on (ws:\S+)/);
      if (found) done(found[1]);
    });
    child.on('exit', () => fail(new Error('Chrome did not start:\n' + text.slice(-600))));
  });
  const socket = new WebSocket(address);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const waiting = new Map();
  const listeners = new Set();
  let serial = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) return listeners.forEach((hear) => hear(message));
    const { done, fail } = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) fail(new Error(message.error.message)); else done(message.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((done, fail) => {
    waiting.set(++serial, { done, fail });
    socket.send(JSON.stringify({ id: serial, method, params, sessionId }));
  });
  return { send, listeners, close: () => { socket.close(); child.kill(); } };
}

async function shoot(chrome, base, folder, [name, screen, address, ready, settle, act]) {
  const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => chrome.send(method, params, sessionId);
  const errors = [];
  const hear = (message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  chrome.listeners.add(hear);
  await page('Runtime.enable');
  await page('Emulation.setDeviceMetricsOverride', screen);
  if (screen.mobile) await page('Emulation.setTouchEmulationEnabled', { enabled: true });
  const asked = address.includes('tints=') ? address : address.startsWith('?') ? address.replace('?', '?tints=screen&') : '?tints=screen' + address;
  await page('Page.navigate', { url: `${base}/${asked}` });
  let waited = 0, isReady = false;
  for (; waited < 25000 && !isReady; waited += 250) {
    await sleep(250);
    isReady = (await page('Runtime.evaluate', { expression: `(() => { try { return ${ready}; } catch { return false; } })()`, returnByValue: true })).result.value;
  }
  if (act) await page('Runtime.evaluate', { expression: act });
  await sleep(settle);
  const { data } = await page('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(folder, `${name}.png`), Buffer.from(data, 'base64'));
  chrome.listeners.delete(hear);
  await chrome.send('Target.closeTarget', { targetId });
  console.log(`${isReady ? 'ok  ' : 'LATE'} shots/${folder.slice(OUT.length + 1)}/${name}.png`);
  for (const error of errors) console.log('     page error: ' + String(error).split('\n')[0]);
}

async function sheet() {
  const labels = [];
  for (const entry of await readdir(OUT, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.')) labels.push([entry.name, (await stat(join(OUT, entry.name))).mtimeMs]);
  }
  labels.sort((a, b) => a[1] - b[1]);
  const rows = [];
  for (const [name] of STATES) {
    const cells = [];
    for (const [label] of labels) {
      const picture = `${label}/${name}.png`;
      const there = await stat(join(OUT, picture)).catch(() => null);
      if (there) cells.push(`<figure><figcaption>${label}</figcaption><a href="${picture}"><img src="${picture}?${Math.round(there.mtimeMs)}" loading="lazy"></a></figure>`);
    }
    rows.push(`<h2>${name}</h2><div class=row>${cells.join('')}</div>`);
  }
  await writeFile(join(OUT, 'index.html'), '<!doctype html><meta charset=utf-8><title>Rails shots</title><style>'
    + 'body{font:14px system-ui;margin:20px;background:#ddd}h2{margin:26px 0 6px}'
    + '.row{display:flex;gap:12px;overflow-x:auto}figure{margin:0;flex:1 0 46%}'
    + 'img{max-width:100%;max-height:80vh;display:block;border:1px solid #999}figcaption{font-weight:600;margin-bottom:4px}'
    + '</style>' + rows.join(''));
}

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : '';
const label = args.find((a) => !a.startsWith('--') && a !== only) || 'now';
const folder = join(OUT, label);
await mkdir(folder, { recursive: true });
const server = await serve();
const chrome = await browser();
try {
  for (const state of STATES) {
    if (!only || state[0].includes(only)) await shoot(chrome, `http://127.0.0.1:${server.address().port}`, folder, state);
  }
} finally {
  chrome.close();
  server.close();
}
await sheet();
console.log('open shots/index.html');
