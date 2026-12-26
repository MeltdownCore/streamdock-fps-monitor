'use strict';

/*
 * Self-test for FPS Monitor: pure unit checks plus a mock Stream Controller
 * host (local WebSocket server) that runs the built plugin with fake frame
 * sources. No real game, RTSS, PresentMon ETW session or Stream Controller
 * process is needed.
 *
 * Run: node tools/selftest.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BUNDLE = path.join(ROOT, 'com.freebuff.streamdock.fpsmonitor.sdPlugin');
const E = require(path.join(ROOT, 'src', 'plugin', 'fps-engine.js'));
const { renderSvg, renderKey } = require(path.join(ROOT, 'src', 'plugin', 'render.js'));
const { PresentMonRunner, findPresentMon } = require(path.join(ROOT, 'src', 'plugin', 'presentmon.js'));

let checks = 0;
let stepChecks = 0;
const failures = [];

function ok(cond, label) {
  checks++;
  stepChecks++;
  if (!cond) {
    failures.push(label);
    console.log('  FAIL: ' + label);
  }
}
function eq(actual, expected, label) {
  const pass = actual === expected;
  ok(pass, `${label} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
}
function near(actual, expected, tolerance, label) {
  ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${label} (expected ${expected} ±${tolerance}, got ${actual})`);
}
function step(name) {
  stepChecks = 0;
  console.log('- ' + name);
}
function summary(name) {
  console.log(`    ${stepChecks} checks passed`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 5000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    let v;
    try { v = fn(); } catch (_) { v = null; }
    if (v) return v;
    await sleep(40);
  }
  throw new Error('Timed out waiting for ' + label);
}

// ---------------------------------------------------------------------------
// 1. Unit checks: settings, parsing, engine, renderer
// ---------------------------------------------------------------------------
function unitTests() {
  step('Settings and helpers');
  const d = E.normalizeSettings(undefined);
  eq(d.source, 'auto', 'default source');
  eq(d.span, 30, 'default span');
  eq(d.scale, 'auto', 'default scale');
  eq(d.style, 'area', 'default style');
  eq(d.theme, 'mint', 'default theme');
  eq(d.lowFps, 30, 'default low FPS');
  const n = E.normalizeSettings({
    source: 'bad', span: 17, scale: '999', style: 'pie', theme: 'neon',
    lowFps: 500, process: '  "C:\\Games\\CS2.EXE" ', presentmonPath: ' "C:\\PM.exe" ',
  });
  eq(n.source, 'auto', 'invalid source falls back');
  eq(n.span, 30, 'invalid span falls back');
  eq(n.scale, 'auto', 'invalid scale falls back');
  eq(n.style, 'area', 'invalid style falls back');
  eq(n.theme, 'mint', 'invalid theme falls back');
  eq(n.lowFps, 240, 'low FPS clamps to 240');
  eq(n.process, 'CS2.EXE', 'process keeps base name');
  eq(E.canonicalApp('C:\\Games\\cs2.exe'), 'cs2.exe', 'canonical app path');
  eq(E.canonicalApp('ForzaHorizon5'), 'forzahorizon5.exe', 'canonical app adds .exe');
  eq(E.normalizeSettings({ lowFps: 0 }).lowFps, 0, 'low FPS 0 allowed');
  eq(E.formatFps(144.4), '144', 'formatFps rounds');
  eq(E.formatFps(0), '—', 'formatFps zero is dash');
  eq(E.formatFps(1500), '999+', 'formatFps caps');
  eq(E.formatProcess('ForzaHorizon5Game.exe', 17).endsWith('…'), true, 'long process name shortened');
  summary('Settings and helpers');

  step('PresentMon CSV parsing and error text');
  const headerLine = 'Application,ProcessID,SwapChainAddress,Runtime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,msInPresentAPI,msBetweenPresents,msUntilRenderComplete,msUntilDisplayed,msBetweenDisplayChange,msUntilNextFrame';
  const hdr = E.parseHeader(headerLine);
  ok(hdr, 'v1 header parsed');
  eq(hdr.appAt, 0, 'app column index');
  eq(hdr.pidAt, 1, 'pid column index');
  eq(hdr.frameMsAt, 9, 'frame time column index');
  const row = E.parseFrameRow(hdr, 'cs2.exe,1234,0xABC,D3D11,1,0,1,Hardware: Independent Flip,0.5,8.333,NA,NA,8.3,0.1');
  eq(row.app, 'cs2.exe', 'row app');
  eq(row.pid, 1234, 'row pid');
  near(row.frameMs, 8.333, 0.0001, 'row frame ms');
  eq(E.parseFrameRow(hdr, '"My, Game.exe",77,0x1,D3D11,1,0,1,Composed: Flip,NA,12.5,NA,NA,NA,NA').app, 'My, Game.exe', 'quoted app with comma');
  eq(E.parseFrameRow(hdr, 'garbage'), null, 'garbage row ignored');
  const hdr2 = E.parseHeader('Application,ProcessID,Runtime,msBetweenDisplayChange');
  ok(hdr2 && hdr2.frameMsAt === 3, 'display-change header accepted');
  const utf16 = Buffer.from('error: failed to start trace session: access denied.\r\nPresentMon requires administrative privileges.\r\n', 'utf16le');
  const dec = E.decodeProcessOutput(utf16);
  ok(dec.includes('administrative privileges'), 'UTF-16LE stderr decoded');
  ok(E.looksLikeAdminError(dec), 'admin error detected');
  ok(!E.looksLikeAdminError('some other failure'), 'non-admin text ignored');
  ok(E.decodeProcessOutput(Buffer.from('plain text error', 'utf8')) === 'plain text error', 'UTF-8 stderr decoded');
  summary('PresentMon CSV parsing and error text');

  step('FpsEngine frame statistics and history');
  const eng = new E.FpsEngine();
  const t0 = 100000;
  for (let i = 0; i < 120; i++) eng.addFrame('cs2.exe', 500, t0 + i * 8.333, 8.333);
  for (let i = 0; i < 60; i++) eng.addFrame('dwm.exe', 44, t0 + i * 16.667, 16.667);
  let apps = eng.listApps(t0 + 1000);
  const cs = apps.find((a) => a.name === 'cs2.exe');
  ok(cs, 'cs2 in app list');
  near(cs.fps, 120, 2, 'cs2 fps from frame arrivals');
  near(cs.frameTimeMs, 8.333, 0.1, 'cs2 average frame time');
  ok(cs.low1 === null || cs.low1 > 100, 'cs2 1% low reasonable');
  ok(eng.select(apps, '', t0 + 1000).name === 'cs2.exe', 'automatic select skips dwm.exe');
  ok(eng.select(apps, 'dwm.exe', t0 + 1000).name === 'dwm.exe', 'explicit process filter can pick dwm.exe');
  ok(E.isExcluded('CefViewWing.exe'), 'CefViewWing.exe is an excluded web-view helper');
  ok(!E.isExcluded('RobloxPlayerBeta.exe'), 'RobloxPlayerBeta.exe is not excluded');
  const engX = new E.FpsEngine();
  const robloxApps = [
    { name: 'CefViewWing.exe', pid: 700, fps: 240, frameTimeMs: 4.2, lastSeen: t0 },
    { name: 'RobloxPlayerBeta.exe', pid: 777, fps: 120, frameTimeMs: 8.3, lastSeen: t0 },
  ];
  eq(engX.select(robloxApps, '', t0 + 1000).name, 'robloxplayerbeta.exe', 'automatic select skips CefViewWing.exe');
  ok(eng.select(apps, 'missing.exe', t0 + 1000) === null, 'missing process gives no selection');
  ok(eng.current === null, 'current cleared when nothing selected');
  ok(eng.select(apps, '', t0 + 1000).name === 'cs2.exe', 'selects cs2 again');
  // 1% low: add 100 frames of 8 ms and one 50 ms hitch.
  const eng2 = new E.FpsEngine();
  const base = 200000;
  for (let i = 0; i < 100; i++) eng2.addFrame('game.exe', 9, base + i * 8, i < 6 ? 50 : 8);
  const g2 = eng2.listApps(base + 100 * 8).find((a) => a.name === 'game.exe');
  ok(g2, 'game.exe listed');
  ok(g2.low1 !== null && g2.low1 < 1000 / 50 + 15, '1% low reflects worst frame time');
  // History: one sample per second, bounded at 60.
  ok(eng.recordSample(120, 1000) === true, 'first sample recorded');
  ok(eng.recordSample(110, 1400) === false, 'sample within the same second skipped');
  ok(eng.recordSample(118, 2000) === true, 'next second recorded');
  for (let s = 3; s <= 70; s++) eng.recordSample(s, 1000 + s * 1000);
  eq(eng.history.length, 60, 'history capped at 60 samples');
  eq(eng.history[eng.history.length - 1].fps, 70, 'newest sample is kept');
  eq(eng.history[0].fps, 11, 'oldest sample trimmed');
  const series30 = eng.series(30);
  eq(series30.length, 30, 'series length matches span');
  eq(series30[29], 70, 'series right-aligned newest');
  eq(series30[0], 41, 'series oldest in 30 s window');
  eq(eng.series(60).length, 60, 'series 60 length');
  // Gaps.
  const eng3 = new E.FpsEngine();
  eng3.recordSample(60, 1000);
  eng3.recordSample(60, 5000);
  const gap = eng3.series(15);
  eq(gap.length, 15, 'gap series length');
  eq(gap[14], 60, 'gap series newest');
  eq(gap[13], null, 'missing second is null');
  eq(gap[10], 60, 'older sample placed by time');
  // Auto scale and warning colour.
  eq(E.resolveScale('auto', [40, 80, 120]), 144, 'auto scale picks 144 for 120 fps');
  eq(E.resolveScale('auto', [20, 30]), 60, 'auto scale minimum 60');
  eq(E.resolveScale('144', [200]), 144, 'fixed scale respected');
  eq(E.resolveScale('auto', [300]), 360, 'auto scale picks 360 for 300 fps');
  const warnSettings = E.normalizeSettings({ lowFps: 60, theme: 'mint' });
  eq(E.pickAccent(warnSettings, 55, true), E.WARN_COLOR, 'warning colour below threshold');
  eq(E.pickAccent(warnSettings, 61, true), '#3ddc97', 'theme colour above threshold');
  eq(E.pickAccent(E.normalizeSettings({ lowFps: 0 }), 10, true), '#3ddc97', 'threshold 0 disables warning');
  summary('FpsEngine frame statistics and history');

  step('Key face SVG renderer');
  const wave = Array.from({ length: 30 }, (_, i) => 100 + Math.round(20 * Math.sin(i / 3)));
  const baseData = {
    width: 144, height: 144, state: 'ok', fps: 144.4, processName: 'cs2.exe',
    samples: wave, settings: E.normalizeSettings({ span: 30, theme: 'mint', style: 'area', lowFps: 30 }),
    sourceLabel: 'PM',
  };
  const svg = renderSvg(baseData);
  ok(svg.startsWith('<svg') && svg.includes('viewBox="0 0 144 144"'), 'valid SVG root');
  ok(svg.includes('>144<'), 'SVG shows FPS number');
  ok(svg.includes('font-size="58"'), 'three-digit FPS number uses the larger font size');
  ok(svg.includes('>cs2.exe<'), 'SVG shows process name');
  ok(svg.includes('>PM<'), 'SVG shows source badge');
  ok(!svg.includes('<style') && !svg.includes('class=') && !svg.includes('filter=') && !svg.includes('foreignObject'), 'SVG uses Tiny 1.2 subset only');
  ok(!svg.includes('NaN') && !svg.includes('undefined'), 'SVG has no NaN or undefined');
  const url = renderKey(baseData);
  ok(url.startsWith('data:image/svg+xml;charset=utf8,'), 'data URL prefix');
  eq(decodeURIComponent(url.slice(url.indexOf(',') + 1)), svg, 'SVG is URL-encoded');
  const svgBars = renderSvg({ ...baseData, settings: E.normalizeSettings({ style: 'bars', theme: 'cyan' }) });
  ok(svgBars.includes('<rect') && svgBars.includes('#38bdf8'), 'bars style uses accent rects');
  const svgLine = renderSvg({ ...baseData, settings: E.normalizeSettings({ style: 'line' }) });
  ok(svgLine.includes('<polyline') && !svgLine.includes('fill-opacity="0.22"'), 'line style has no area fill');
  const svgWarn = renderSvg({ ...baseData, fps: 40, settings: E.normalizeSettings({ lowFps: 60 }) });
  ok(svgWarn.includes(E.WARN_COLOR), 'low FPS switches to warning colour');
  const svgWait = renderSvg({ ...baseData, state: 'waiting', fps: 0, processName: '', samples: new Array(30).fill(null), sourceLabel: '' });
  ok(svgWait.includes('Waiting for game'), 'waiting state text');
  ok(svgWait.includes('>—<'), 'waiting state shows dash');
  const svgAdmin = renderSvg({ ...baseData, state: 'needs_admin', fps: 0, processName: '' });
  ok(svgAdmin.includes('>ADMIN<') && svgAdmin.includes('Run app as admin'), 'admin state text');
  const svgNoPm = renderSvg({ ...baseData, state: 'no_presentmon', fps: 0, processName: '' });
  ok(svgNoPm.includes('>NO PM<'), 'missing PresentMon state text');
  const svgWide = renderSvg({ ...baseData, width: 200, height: 100 });
  ok(svgWide.includes('width="200" height="100"'), 'payload dimensions used');
  const svgXss = renderSvg({ ...baseData, processName: '<game>&.exe' });
  ok(svgXss.includes('&lt;game&gt;&amp;.exe'), 'process name is XML escaped');
  summary('Key face SVG renderer');
}

// ---------------------------------------------------------------------------
// 2. RTSS PowerShell helper smoke test (no RTSS required)
// ---------------------------------------------------------------------------
function rtssHelperTest() {
  step('RTSS PowerShell helper compiles and reports missing RTSS');
  const script = path.join(BUNDLE, 'plugin', 'rtss-reader.ps1');
  ok(fs.existsSync(script), 'rtss-reader.ps1 exists in bundle');
  const text = fs.readFileSync(script, 'utf8');
  for (const needle of ['RTSSSharedMemoryV2', 'OpenFileMapping', 'MapViewOfFile', 'GetTickCount', 'GetForegroundWindow', 'pid =', "'RTSS'", 'not_running']) {
    ok(text.includes(needle), `rtss-reader.ps1 contains ${needle}`);
  }
  let out = '';
  try {
    out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-DurationMs', '1500'], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
  } catch (err) {
    out = String((err && err.stdout) || '') + String((err && err.stderr) || '');
  }
  const lines = out.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let parsed = [];
  for (const line of lines) { try { parsed.push(JSON.parse(line)); } catch (_) { /* ignore */ } }
  ok(parsed.length > 0, 'helper printed JSON lines');
  const status = parsed.find((p) => p.type === 'status');
  ok(status && (status.status === 'not_running' || status.status === 'ok'), 'helper reported a valid status');
  const apps = parsed.filter((p) => p.type === 'apps');
  ok(apps.length > 0 && Array.isArray(apps[0].apps), 'helper printed apps arrays');
  ok(apps.length > 0 && typeof apps[0].foreground === 'string', 'helper printed the foreground process');
  summary('RTSS PowerShell helper compiles and reports missing RTSS');
}

// ---------------------------------------------------------------------------
// 2b. Built-in monitor live helper smoke test (real screen capture, no admin)
// ---------------------------------------------------------------------------
function builtinHelperTest() {
  step('Built-in monitor helper runs and prints JSON');
  const exe = path.join(BUNDLE, 'bin', 'FpsBuiltin.exe');
  ok(fs.existsSync(exe), 'FpsBuiltin.exe exists in bundle');
  const data = fs.readFileSync(exe);
  ok(data.length > 150000, 'FpsBuiltin.exe has a plausible size');
  ok(data[0] === 0x4d && data[1] === 0x5a, 'FpsBuiltin.exe is a Windows executable');
  const res = spawnSync(exe, ['--duration', '1300'], { encoding: 'utf8', timeout: 6000, windowsHide: true });
  const lines = String(res.stdout || '').trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parsed = [];
  for (const line of lines) { try { parsed.push(JSON.parse(line)); } catch (_) { /* ignore */ } }
  ok(parsed.length > 0, 'helper printed JSON lines');
  const status = parsed.find((p) => p.type === 'status');
  ok(status && (status.status === 'ok' || status.status === 'error'), 'helper reported a valid status');
  ok(status && status.status === 'ok', 'helper can read the screen with Desktop Duplication on this PC');
  const samples = parsed.filter((p) => p.type === 'sample');
  ok(samples.length > 0, 'helper printed frame samples');
  ok(samples.length > 0 && typeof samples[samples.length - 1].foreground === 'string', 'sample has a foreground process field');
  if (samples.length) {
    const s = samples[samples.length - 1];
    ok(typeof s.fps === 'number' && s.fps >= 0 && typeof s.frameTimeMs === 'number', 'sample has numeric fps and frame time');
    ok(s.low1 === null || typeof s.low1 === 'number', 'sample low1 is a number or null');
  }
  summary('Built-in monitor helper runs and prints JSON');
}

// ---------------------------------------------------------------------------
// 3. Minimal WebSocket host for mock Stream Controller
// ---------------------------------------------------------------------------
class MockHost {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.server = null;
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.received = [];
    this.handshakeDone = false;
  }

  start() {
    return new Promise((resolve) => {
      this.server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
      this.server.on('upgrade', (req, socket) => {
        const key = req.headers['sec-websocket-key'];
        const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );
        this.socket = socket;
        socket.on('error', () => { /* client closed */ });
        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('close', () => { this.closed = true; });
      });
      this.server.listen(0, '127.0.0.1', () => resolve(this.server.address().port));
    });
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (true) {
      const b = this.buf;
      if (b.length < 2) return;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = b.readUInt32BE(2) * 4294967296 + b.readUInt32BE(6); off = 10; }
      let mask = null;
      if (masked) { if (b.length < off + 4) return; mask = b.subarray(off, off + 4); off += 4; }
      if (b.length < off + len) return;
      const payload = Buffer.from(b.subarray(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(off + len);
      if (opcode === 0x8) { try { this.socket.end(); } catch (_) { /* ignore */ } return; }
      if (opcode === 0x9) { this._sendFrame(payload, 0xA); continue; }
      if (opcode === 0x1) {
        let msg;
        try { msg = JSON.parse(payload.toString('utf8')); } catch (_) { continue; }
        this.received.push(msg);
        if (this.onMessage) this.onMessage(msg);
      }
    }
  }

  _sendFrame(data, opcode = 0x1) {
    if (!this.socket || this.socket.destroyed) return;
    const len = data.length;
    let header;
    if (len < 126) { header = Buffer.alloc(2); header[1] = len; }
    else if (len <= 0xffff) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[1] = 127; header.writeUInt32BE(0, 2); header.writeUInt32BE(len, 6); }
    header[0] = 0x80 | (opcode & 0x0f);
    this.socket.write(Buffer.concat([header, data]));
  }

  send(obj) {
    this._sendFrame(Buffer.from(JSON.stringify(obj), 'utf8'), 0x1);
  }

  async stop() {
    try { if (this.socket) this.socket.destroy(); } catch (_) { /* ignore */ }
    await new Promise((resolve) => { try { this.server.close(() => resolve()); } catch (_) { resolve(); } });
  }
}

function copyBundleToTemp(tmpRoot) {
  const dest = path.join(tmpRoot, 'com.freebuff.streamdock.fpsmonitor.sdPlugin');
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(BUNDLE, dest, { recursive: true });
  // Never copy logs from the build folder.
  fs.rmSync(path.join(dest, 'plugin', 'log'), { recursive: true, force: true });
  return dest;
}

const FAKE_PM_OK = `
const header = 'Application,ProcessID,SwapChainAddress,Runtime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,msInPresentAPI,msBetweenPresents,msUntilRenderComplete,msUntilDisplayed,msBetweenDisplayChange,msUntilNextFrame';
process.stdout.write(header + '\\r\\n');
const roblox = process.env.FPSMON_FAKE_PM_ROBLOX === '1';
let n = 0;
let next = Date.now();
// Keep a steady 120 FPS schedule even when the OS timer granularity is ~15 ms.
const timer = setInterval(() => {
  const now = Date.now();
  while (next <= now && n < 3000) {
    if (roblox) {
      process.stdout.write('RobloxPlayerBeta.exe,777,0x3,D3D11,1,0,1,Hardware: Independent Flip,0.4,8.333,NA,NA,8.3,0.1\\r\\n');
      // Helper web view presenting much faster: must be ignored.
      process.stdout.write('CefViewWing.exe,700,0x4,D3D11,1,0,0,Composed: Flip,0.5,4.1,NA,NA,4.1,0.1\\r\\n');
      process.stdout.write('CefViewWing.exe,700,0x4,D3D11,1,0,0,Composed: Flip,0.5,4.2,NA,NA,4.2,0.1\\r\\n');
      process.stdout.write('dwm.exe,100,0x2,D3D11,1,0,0,Composed: Flip,0.2,16.667,NA,NA,16.6,0.1\\r\\n');
    } else {
      process.stdout.write('cs2.exe,4321,0x1,D3D11,1,0,1,Hardware: Independent Flip,0.4,8.333,NA,NA,8.3,0.1\\r\\n');
      if (n % 2 === 0) process.stdout.write('dwm.exe,100,0x2,D3D11,1,0,0,Composed: Flip,0.2,16.667,NA,NA,16.6,0.1\\r\\n');
    }
    next += 8.333;
    n++;
  }
  if (n >= 3000) clearInterval(timer);
}, 4);
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
`;

const FAKE_PM_ADMIN = `
const msg = 'error: failed to start trace session: access denied.\\r\\nPresentMon requires either administrative privileges or to be run by a user in the "Performance Log Users" user group.\\r\\n';
process.stderr.write(Buffer.from(msg, 'utf16le'));
setTimeout(() => process.exit(6), 80);
`;

const FAKE_RTSS = `
const mode = process.env.FPSMON_FAKE_RTSS || 'off';
const fgEnv = process.env.FPSMON_FAKE_FOREGROUND || '';
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }
function loop() {
  if (mode === 'ok') {
    send({ type: 'status', status: 'ok', message: '' });
    send({ type: 'apps', foreground: fgEnv || 'cs2.exe', apps: [
      { name: 'cs2.exe', pid: 4321, fps: 75.5, frameTimeMs: 13.25 },
      { name: 'explorer.exe', pid: 100, fps: 60, frameTimeMs: 16.6 },
    ] });
  } else if (mode === 'roblox-rtss') {
    // Roblox blocks RTSS hooks: only the web-view helper is hooked.
    send({ type: 'status', status: 'ok', message: '' });
    send({ type: 'apps', foreground: fgEnv || 'RobloxPlayerBeta.exe', apps: [
      { name: 'CefViewWing.exe', pid: 700, fps: 3.2, frameTimeMs: 312.5 },
      { name: 'explorer.exe', pid: 100, fps: 60, frameTimeMs: 16.6 },
    ] });
  } else {
    send({ type: 'status', status: 'not_running', message: 'RTSS shared memory is not available.' });
    send({ type: 'apps', apps: [], foreground: fgEnv });
  }
  setTimeout(loop, 300);
}
loop();
`;

async function startPluginAndHost(tmpRoot, envExtra, label) {
  const pluginDir = copyBundleToTemp(tmpRoot);
  const builtinFake = path.join(tmpRoot, 'fake-builtin.js');
  if (!fs.existsSync(builtinFake)) {
    fs.writeFileSync(builtinFake, `
process.stdout.write(JSON.stringify({ type: 'status', status: 'ok', message: '' }) + '\\n');
setInterval(() => {
  process.stdout.write(JSON.stringify({ type: 'sample', fps: 118.6, frameTimeMs: 8.43, low1: 92.4, foreground: process.env.FPSMON_FAKE_BUILTIN_FG || 'RobloxPlayerBeta.exe', output: '\\\\\\\\.\\\\DISPLAY1' }) + '\\n');
}, 300);
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
`);
  }
  const script = path.join(pluginDir, 'plugin', 'index.js');
  let host = null;
  let child = null;
  const waiters = [];
  host = new MockHost((msg) => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(msg)) { const w = waiters.splice(i, 1)[0]; w.resolve(msg); }
    }
  });
  const port = await host.start();
  const pluginUuid = 'com.freebuff.streamdock.fpsmonitor';
  child = spawn(process.execPath, [script, '-port', String(port), '-pluginUUID', pluginUuid, '-registerEvent', 'registerPlugin', '-info', JSON.stringify({ application: { platform: 'windows', version: '3.10.206.1103' } })], {
    cwd: pluginDir,
    env: { ...process.env, FPSMON_FAKE_BUILTIN: builtinFake, ...envExtra },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let logOut = '';
  child.stdout.on('data', (d) => { logOut += d.toString(); });
  child.stderr.on('data', (d) => { logOut += d.toString(); });
  host.waitFor = (pred, timeoutMs = 7000, what = label) => new Promise((resolve, reject) => {
    const found = host.received.find(pred);
    if (found) { resolve(found); return; }
    const timer = setTimeout(() => {
      const idx = waiters.indexOf(entry);
      if (idx >= 0) waiters.splice(idx, 1);
      reject(new Error(`Timed out waiting for ${what}. Received: ${JSON.stringify(host.received.slice(-8))}\nPlugin output:\n${logOut}`));
    }, timeoutMs);
    const entry = { pred, resolve: (m) => { clearTimeout(timer); resolve(m); } };
    waiters.push(entry);
  });
  await host.waitFor((m) => m.event === 'registerPlugin' && m.uuid === pluginUuid, 7000, 'plugin registration');
  return {
    host, child, pluginDir, pluginUuid,
    images: () => host.received.filter((m) => m.event === 'setImage'),
    lastImageSvg: (context) => {
      const imgs = host.received.filter((m) => m.event === 'setImage' && m.context === context);
      if (!imgs.length) return '';
      const img = imgs[imgs.length - 1].payload.image;
      const comma = img.indexOf(',');
      try { return decodeURIComponent(img.slice(comma + 1)); } catch (_) { return ''; }
    },
    async close() {
      try { child.kill(); } catch (_) { /* ignore */ }
      await sleep(120);
      await host.stop();
    },
  };
}

async function integrationTests(tmpRoot) {
  const fakePmOk = path.join(tmpRoot, 'fake-presentmon-ok.js');
  const fakePmAdmin = path.join(tmpRoot, 'fake-presentmon-admin.js');
  const fakeRtss = path.join(tmpRoot, 'fake-rtss.js');
  fs.writeFileSync(fakePmOk, FAKE_PM_OK);
  fs.writeFileSync(fakePmAdmin, FAKE_PM_ADMIN);
  fs.writeFileSync(fakeRtss, FAKE_RTSS);
  const ACTION = E.ACTION_UUID;

  // ----- Auto: RTSS missing, PresentMon fallback -----
  step('Mock host: automatic source falls back from RTSS to PresentMon');
  let t = await startPluginAndHost(tmpRoot, {
    FPSMON_FAKE_PRESENTMON: fakePmOk,
    FPSMON_RTSS_READER: fakeRtss,
    FPSMON_FAKE_RTSS: 'off',
  }, 'PM auto');
  try {
    eq(t.host.received.filter((m) => m.event === 'registerPlugin').length, 1, 'plugin registers once');
    t.host.send({ event: 'willAppear', action: ACTION, context: 'key1', payload: { settings: {}, width: 144, height: 144, controller: 'Keypad' } });
    const firstImg = await t.host.waitFor((m) => m.event === 'setImage' && m.context === 'key1', 4000, 'first key image');
    ok(firstImg.payload.image.startsWith('data:image/svg+xml;charset=utf8,'), 'key image is an SVG data URL');
    t.host.send({ event: 'propertyInspectorDidAppear', action: ACTION, context: 'key1', payload: {} });
    await waitFor(() => t.host.received.some((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status'), 4000, 'initial PI status');
    // Wait for the fake PresentMon stream to produce a stable ~120 FPS reading
    // and at least one graph line (two history samples).
    await waitFor(() => {
      const img = t.lastImageSvg('key1');
      return img.includes('cs2.exe') && />1[12][0-9]</.test(img) && (img.includes('<polyline') || img.includes('<path'));
    }, 8000, 'live FPS key face');
    const liveSvg = t.lastImageSvg('key1');
    ok(liveSvg.includes('>FPS<'), 'live key shows FPS label');
    ok(liveSvg.includes('polyline') || liveSvg.includes('<path'), 'live key draws a graph');
    ok(!liveSvg.includes('dwm.exe'), 'dwm.exe is not shown as the game');
    ok(liveSvg.includes('>PM<'), 'PresentMon source badge on key');
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'key1' } });
    const st = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.state === 'ok', 3000, 'ok status');
    near(st.payload.fps, 120, 6, 'status fps near 120');
    eq(st.payload.process, 'cs2.exe', 'status process');
    eq(st.payload.provider, 'presentmon', 'auto selected PresentMon after RTSS not_running');
    eq(st.payload.sourceLabel, 'PresentMon', 'status source label');
    eq(st.payload.settings.span, 30, 'default span in status');
    eq(st.payload.history.length, 60, 'status history has 60 points');
    ok(st.payload.low1 === null || st.payload.low1 > 50, '1% low computed');
    ok(st.payload.frameTimeMs > 5 && st.payload.frameTimeMs < 12, 'frame time near 8.3 ms');
    ok(st.payload.presentmon.path && st.payload.presentmon.path.endsWith('fake-presentmon-ok.js'), 'PresentMon path reported');

    // Key press cycles graph span 30 -> 60 -> 15.
    t.host.send({ event: 'keyUp', action: ACTION, context: 'key1', payload: {} });
    const set1 = await t.host.waitFor((m) => m.event === 'setSettings' && m.context === 'key1', 2000, 'span setSettings 1');
    eq(set1.payload.span, 60, 'key press: span 30 -> 60');
    t.host.send({ event: 'keyUp', action: ACTION, context: 'key1', payload: {} });
    await waitFor(() => t.host.received.filter((m) => m.event === 'setSettings' && m.context === 'key1').length >= 2, 2000, 'second setSettings');
    eq(t.host.received.filter((m) => m.event === 'setSettings' && m.context === 'key1')[1].payload.span, 15, 'key press: span 60 -> 15');
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'key1' } });
    const st15 = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.settings && m.payload.settings.span === 15, 2500, 'status after span cycle');
    eq(st15.payload.keyContext, 'key1', 'status carries key context');

    // PI settings change: first a clamp check (low FPS 999 -> 240), then a live cyan face.
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'setSettings', keyContext: 'key1', settings: { source: 'presentmon', span: 60, style: 'bars', theme: 'cyan', scale: '144', lowFps: 999, process: 'CS2.EXE', presentmonPath: '' } } });
    const setP = await t.host.waitFor((m) => m.event === 'setSettings' && m.context === 'key1' && m.payload.theme === 'cyan', 2500, 'settings from PI persisted');
    eq(setP.payload.span, 60, 'PI span saved');
    eq(setP.payload.lowFps, 240, 'PI low FPS clamped');
    eq(setP.payload.process, 'CS2.EXE', 'PI process saved');
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'setSettings', keyContext: 'key1', settings: { source: 'presentmon', span: 60, style: 'bars', theme: 'cyan', scale: '144', lowFps: 30, process: 'CS2.EXE', presentmonPath: '' } } });
    await t.host.waitFor((m) => m.event === 'setSettings' && m.context === 'key1' && m.payload.lowFps === 30 && m.payload.theme === 'cyan', 2500, 'second settings from PI');
    await waitFor(() => t.lastImageSvg('key1').includes('#38bdf8'), 5000, 'cyan bars key face after settings');
    ok(t.lastImageSvg('key1').includes('<rect'), 'bars style rendered');
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'key1' } });
    const stCyan = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.settings && m.payload.settings.theme === 'cyan', 2500, 'status after PI settings');
    eq(stCyan.payload.provider, 'presentmon', 'explicit PresentMon source stays PresentMon');
    ok(stCyan.payload.history.length === 60, 'history still 60 points');

    // PI open URL allowlist.
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'openUrl', keyContext: 'key1', url: 'https://evil.example/' } });
    await sleep(150);
    ok(!t.host.received.some((m) => m.event === 'openUrl'), 'unknown URL is not opened');
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'openUrl', keyContext: 'key1', url: 'https://github.com/GameTechDev/PresentMon/releases' } });
    await t.host.waitFor((m) => m.event === 'openUrl' && m.payload.url.includes('PresentMon'), 2000, 'open PresentMon releases');

    // Removing the key stops the capture but keeps the plugin alive.
    t.host.send({ event: 'willDisappear', action: ACTION, context: 'key1', payload: {} });
    await sleep(700);
    ok(t.child.exitCode === null, 'plugin still runs after key removal');
    ok(!fs.existsSync(path.join(t.pluginDir, 'plugin', 'log', 'plugin.log')) === false, 'plugin log is written inside the copied plugin folder');
    const logText = fs.readFileSync(path.join(t.pluginDir, 'plugin', 'log', 'plugin.log'), 'utf8');
    ok(logText.includes(`Starting FPS Monitor ${E.VERSION}`), 'plugin log has start line');
    ok(!logText.includes(ROOT), 'plugin log does not contain the build machine path');
    ok(fs.existsSync(path.join(t.pluginDir, 'bin', 'PresentMon.exe')), 'bundled PresentMon present in copied plugin');
  } finally {
    await t.close();
  }
  summary('Mock host: automatic source falls back from RTSS to PresentMon');

  // ----- RTSS available, no admin needed -----
  step('Mock host: RTSS shared memory source works without PresentMon');
  t = await startPluginAndHost(tmpRoot, {
    FPSMON_FAKE_PRESENTMON: fakePmAdmin,
    FPSMON_RTSS_READER: fakeRtss,
    FPSMON_FAKE_RTSS: 'ok',
  }, 'RTSS');
  try {
    t.host.send({ event: 'willAppear', action: ACTION, context: 'keyR', payload: { settings: {}, width: 144, height: 144, controller: 'Keypad' } });
    await waitFor(() => {
      const img = t.lastImageSvg('keyR');
      return img.includes('cs2.exe') && />7[456]</.test(img);
    }, 6000, 'RTSS key face');
    const svg = t.lastImageSvg('keyR');
    ok(svg.includes('>RTSS<'), 'RTSS source badge on key');
    ok(!svg.includes('explorer.exe'), 'explorer.exe ignored in automatic selection');
    t.host.send({ event: 'propertyInspectorDidAppear', action: ACTION, context: 'keyR', payload: {} });
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'keyR' } });
    const st = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.state === 'ok', 3000, 'RTSS ok status');
    eq(st.payload.provider, 'rtss', 'auto picks RTSS when readable');
    eq(st.payload.sourceLabel, 'RTSS', 'RTSS status label');
    near(st.payload.fps, 75.5, 1, 'RTSS FPS');
    ok(st.payload.process === 'cs2.exe', 'RTSS process');
    ok(st.payload.low1 === null, 'RTSS has no 1% low (not provided)');
    ok(!fs.existsSync(path.join(t.pluginDir, 'plugin', 'log', 'plugin.log')) || !fs.readFileSync(path.join(t.pluginDir, 'plugin', 'log', 'plugin.log'), 'utf8').includes('Starting PresentMon:'), 'PresentMon not started when RTSS is readable');
  } finally {
    await t.close();
  }
  summary('Mock host: RTSS shared memory source works without PresentMon');

  // ----- Auto: Roblox blocks RTSS hooks; helper app must not be shown -----
  step('Mock host: Roblox on Auto uses PresentMon instead of the RTSS helper app');
  t = await startPluginAndHost(tmpRoot, {
    FPSMON_FAKE_PRESENTMON: fakePmOk,
    FPSMON_RTSS_READER: fakeRtss,
    FPSMON_FAKE_RTSS: 'roblox-rtss',
    FPSMON_FAKE_FOREGROUND: 'RobloxPlayerBeta.exe',
    FPSMON_FAKE_PM_ROBLOX: '1',
  }, 'Roblox auto');
  try {
    t.host.send({ event: 'willAppear', action: ACTION, context: 'keyRB', payload: { settings: {}, width: 144, height: 144, controller: 'Keypad' } });
    await waitFor(() => {
      const img = t.lastImageSvg('keyRB');
      return img.toLowerCase().includes('robloxplayer') && />1[12][0-9]</.test(img) && img.includes('>PM<');
    }, 8000, 'Roblox PresentMon key face');
    const svgRb = t.lastImageSvg('keyRB');
    ok(svgRb.toLowerCase().includes('robloxplayer'), 'long Roblox process name is shown (shortened to fit)');
    ok(!svgRb.toLowerCase().includes('cefviewwing'), 'CefViewWing.exe is not shown on the key');
    t.host.send({ event: 'propertyInspectorDidAppear', action: ACTION, context: 'keyRB', payload: {} });
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'keyRB' } });
    const stRb = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.state === 'ok' && m.payload.process === 'robloxplayerbeta.exe', 3000, 'Roblox ok status');
    eq(stRb.payload.provider, 'presentmon', 'Auto uses PresentMon when RTSS only hooks the Roblox helper');
    eq(stRb.payload.process, 'robloxplayerbeta.exe', 'Roblox is selected over CefViewWing');
    near(stRb.payload.fps, 120, 8, 'Roblox FPS from PresentMon');
    eq(stRb.payload.rtss.foreground, 'robloxplayerbeta.exe', 'foreground app reported by helper');
  } finally {
    await t.close();
  }
  summary('Mock host: Roblox on Auto uses PresentMon instead of the RTSS helper app');

  // ----- Auto: Roblox, RTSS readable, PresentMon not admin -> built-in -----
  step('Mock host: Roblox without admin falls back to the built-in monitor');
  t = await startPluginAndHost(tmpRoot, {
    FPSMON_FAKE_PRESENTMON: fakePmAdmin,
    FPSMON_RTSS_READER: fakeRtss,
    FPSMON_FAKE_RTSS: 'roblox-rtss',
    FPSMON_FAKE_FOREGROUND: 'RobloxPlayerBeta.exe',
  }, 'Roblox admin');
  try {
    t.host.send({ event: 'willAppear', action: ACTION, context: 'keyRA', payload: { settings: {}, width: 144, height: 144, controller: 'Keypad' } });
    await waitFor(() => {
      const img = t.lastImageSvg('keyRA');
      return img.toLowerCase().includes('robloxplayer') && />11[0-9]</.test(img) && img.includes('>BUILTIN<');
    }, 8000, 'Roblox built-in key face');
    const svgRa = t.lastImageSvg('keyRA');
    ok(!svgRa.toLowerCase().includes('cefviewwing'), 'CefViewWing.exe is not shown in built-in mode');
    ok(!svgRa.includes('>ADMIN<'), 'Roblox without admin no longer shows ADMIN when the built-in monitor works');
    t.host.send({ event: 'propertyInspectorDidAppear', action: ACTION, context: 'keyRA', payload: {} });
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'keyRA' } });
    const stRa = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.state === 'ok' && m.payload.provider === 'builtin', 3000, 'Roblox built-in status');
    eq(stRa.payload.provider, 'builtin', 'Auto falls back to built-in when PresentMon needs admin');
    eq(stRa.payload.sourceLabel, 'Built-in', 'built-in source label');
    eq(stRa.payload.process, 'robloxplayerbeta.exe', 'Roblox process from built-in foreground');
    near(stRa.payload.fps, 118.6, 6, 'built-in Roblox FPS');
    eq(stRa.payload.presentmon.state, 'needs_admin', 'PresentMon still reports needs_admin in status');
    eq(stRa.payload.rtss.state, 'ok', 'RTSS shared memory is still readable');
    ok(stRa.payload.low1 !== null && Math.abs(stRa.payload.low1 - 92.4) < 1, 'built-in 1% low is passed through');
  } finally {
    await t.close();
  }
  summary('Mock host: Roblox without admin falls back to the built-in monitor');

  // ----- Explicit built-in source -----
  step('Mock host: built-in source shows screen FPS without RTSS or PresentMon');
  t = await startPluginAndHost(tmpRoot, {
    FPSMON_FAKE_PRESENTMON: fakePmAdmin,
    FPSMON_RTSS_READER: fakeRtss,
    FPSMON_FAKE_RTSS: 'off',
  }, 'builtin');
  try {
    t.host.send({ event: 'willAppear', action: ACTION, context: 'keyB', payload: { settings: { source: 'builtin' }, width: 144, height: 144, controller: 'Keypad' } });
    await waitFor(() => {
      const img = t.lastImageSvg('keyB');
      return img.toLowerCase().includes('robloxplayer') && />11[0-9]</.test(img) && img.includes('>BUILTIN<');
    }, 8000, 'built-in key face');
    t.host.send({ event: 'propertyInspectorDidAppear', action: ACTION, context: 'keyB', payload: {} });
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'keyB' } });
    const stB = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.state === 'ok' && m.payload.provider === 'builtin', 3000, 'built-in status');
    eq(stB.payload.provider, 'builtin', 'explicit built-in provider');
    near(stB.payload.frameTimeMs, 8.43, 0.5, 'built-in frame time');
    const logB = fs.readFileSync(path.join(t.pluginDir, 'plugin', 'log', 'plugin.log'), 'utf8');
    ok(!logB.includes('Starting PresentMon:'), 'PresentMon is not started for the built-in source');
  } finally {
    await t.close();
  }
  summary('Mock host: built-in source shows screen FPS without RTSS or PresentMon');

  // ----- Explicit PresentMon still shows ADMIN without admin -----
  step('Mock host: explicit PresentMon without admin shows ADMIN');
  t = await startPluginAndHost(tmpRoot, {
    FPSMON_FAKE_PRESENTMON: fakePmAdmin,
    FPSMON_RTSS_READER: fakeRtss,
    FPSMON_FAKE_RTSS: 'off',
  }, 'explicit PM admin');
  try {
    t.host.send({ event: 'willAppear', action: ACTION, context: 'keyPA', payload: { settings: { source: 'presentmon' }, width: 144, height: 144, controller: 'Keypad' } });
    await waitFor(() => t.lastImageSvg('keyPA').includes('>ADMIN<'), 6000, 'explicit PresentMon ADMIN face');
  } finally {
    await t.close();
  }
  summary('Mock host: explicit PresentMon without admin shows ADMIN');

  // ----- PresentMon needs admin -----
  step('Mock host: PresentMon admin error becomes ADMIN state');
  t = await startPluginAndHost(tmpRoot, {
    FPSMON_FAKE_PRESENTMON: fakePmAdmin,
    FPSMON_RTSS_READER: fakeRtss,
    FPSMON_FAKE_RTSS: 'off',
  }, 'admin');
  try {
    t.host.send({ event: 'willAppear', action: ACTION, context: 'keyA', payload: { settings: { source: 'presentmon' }, width: 144, height: 144, controller: 'Keypad' } });
    await waitFor(() => t.lastImageSvg('keyA').includes('>ADMIN<'), 5000, 'ADMIN key face');
    const svg = t.lastImageSvg('keyA');
    ok(svg.includes('Run app as admin'), 'ADMIN key face hint');
    t.host.send({ event: 'propertyInspectorDidAppear', action: ACTION, context: 'keyA', payload: {} });
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'keyA' } });
    const st = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.state === 'needs_admin', 3000, 'needs_admin status');
    eq(st.payload.presentmon.state, 'needs_admin', 'PM state needs_admin');
    ok(/administrative|elevated|access denied/i.test(st.payload.detail || ''), 'admin error detail captured from UTF-16 stderr');
    eq(t.host.received.filter((m) => m.event === 'setImage' && m.context === 'keyA').length > 0, true, 'error key face was sent');
    // Pressing the key retries and flashes an alert while still blocked.
    t.host.send({ event: 'keyUp', action: ACTION, context: 'keyA', payload: {} });
    const alert = await t.host.waitFor((m) => m.event === 'showAlert' && m.context === 'keyA', 3000, 'showAlert on failed retry');
    ok(alert, 'failed retry shows alert');
    // No setSettings span cycle while in error state.
    ok(!t.host.received.some((m) => m.event === 'setSettings' && m.context === 'keyA'), 'error key press does not change span');
  } finally {
    await t.close();
  }
  summary('Mock host: PresentMon admin error becomes ADMIN state');

  // ----- No sources at all (RTSS missing, PresentMon missing) -----
  step('Mock host: missing PresentMon becomes NO PM state');
  t = await startPluginAndHost(tmpRoot, {
    FPSMON_FAKE_PRESENTMON: path.join(tmpRoot, 'does-not-exist.js'),
    FPSMON_RTSS_READER: fakeRtss,
    FPSMON_FAKE_RTSS: 'off',
  }, 'missing');
  try {
    t.host.send({ event: 'willAppear', action: ACTION, context: 'keyM', payload: { settings: { source: 'presentmon' }, width: 144, height: 144, controller: 'Keypad' } });
    await waitFor(() => t.lastImageSvg('keyM').includes('>NO PM<'), 5000, 'NO PM key face');
    t.host.send({ event: 'propertyInspectorDidAppear', action: ACTION, context: 'keyM', payload: {} });
    t.host.send({ event: 'sendToPlugin', action: ACTION, context: 'pi-uuid', payload: { type: 'getStatus', keyContext: 'keyM' } });
    const st = await t.host.waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.type === 'status' && m.payload.state === 'no_presentmon', 3000, 'no_presentmon status');
    eq(st.payload.presentmon.state, 'no_presentmon', 'PM state no_presentmon');
  } finally {
    await t.close();
  }
  summary('Mock host: missing PresentMon becomes NO PM state');

  // ----- findPresentMon search order -----
  step('PresentMon lookup order');
  const foundBundled = findPresentMon({ pluginRoot: BUNDLE, customPath: '', env: {} });
  ok(foundBundled && foundBundled.endsWith(path.join('bin', 'PresentMon.exe')), 'bundled PresentMon is found');
  ok(fs.existsSync(foundBundled), 'bundled PresentMon path exists');
  eq(findPresentMon({ pluginRoot: BUNDLE, customPath: '', env: { FPSMON_PRESENTMON_PATH: fakePmOk } }), fakePmOk, 'FPSMON_PRESENTMON_PATH override is honoured');
  eq(findPresentMon({ pluginRoot: BUNDLE, customPath: fakePmAdmin, env: {} }), fakePmAdmin, 'custom path is honoured');
  ok(PresentMonRunner && typeof PresentMonRunner.prototype.start === 'function', 'PresentMonRunner exports start');
  summary('PresentMon lookup order');
}

(async () => {
  unitTests();
  rtssHelperTest();
  builtinHelperTest();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fpsmon-selftest-'));
  try {
    await integrationTests(tmpRoot);
  } catch (err) {
    failures.push('Integration error: ' + (err && err.stack || err));
    console.log('  FAIL: ' + (err && err.stack || err));
  } finally {
    await sleep(150);
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  console.log('');
  if (failures.length) {
    console.log(`FAILED: ${failures.length} failure(s) out of ${checks} checks:`);
    for (const f of failures) console.log('  - ' + f);
    process.exit(1);
  }
  console.log(`All ${checks} checks passed.`);
  process.exit(0);
})();
