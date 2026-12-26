'use strict';

/*
 * FPS Monitor - Stream Controller / Stream Dock plugin backend.
 *
 * Runs on the Node.js 20 runtime built into Stream Controller. It uses only
 * Node's standard library. Game frame data comes from RivaTuner Statistics
 * Server shared memory (no admin rights) or the bundled Intel PresentMon
 * console application (needs admin rights / Performance Log Users).
 */

const fs = require('fs');
const path = require('path');
const { WSClient } = require('./ws-client');
const E = require('./fps-engine');
const { renderSvg, svgDataUrl } = require('./render');
const { PresentMonRunner, findPresentMon, PM_ARGS } = require('./presentmon');
const { RtssRunner } = require('./rtss');
const { BuiltinRunner } = require('./builtin');

const VERSION = E.VERSION;
const PLUGIN_ID = E.PLUGIN_ID;
const ACTION_UUID = E.ACTION_UUID;
const TICK_MS = 500;
const PRESENTMON_RELEASES = 'https://github.com/GameTechDev/PresentMon/releases';

// ---------------------------------------------------------------------------
// Paths and logging (the plugin folder is found at run time, never hard-coded)
// ---------------------------------------------------------------------------
function findPluginRoot() {
  if (process.env.FPSMON_PLUGIN_ROOT) return path.resolve(process.env.FPSMON_PLUGIN_ROOT);
  const script = process.argv[1] ? path.resolve(process.argv[1]) : '';
  if (script) {
    const dir = path.dirname(script);
    if (path.basename(dir).toLowerCase() === 'plugin') return path.dirname(dir);
    if (fs.existsSync(path.join(dir, 'manifest.json'))) return dir;
    return path.dirname(dir);
  }
  return path.resolve('.');
}

const PLUGIN_ROOT = findPluginRoot();
const LOG_DIR = path.join(PLUGIN_ROOT, 'plugin', 'log');
const LOG_FILE = path.join(LOG_DIR, 'plugin.log');
const RTSS_SCRIPT = path.join(__dirname, 'rtss-reader.ps1');

let loggingReady = false;
function initLog() {
  if (loggingReady) return;
  loggingReady = true;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) {
      try { fs.renameSync(LOG_FILE, LOG_FILE + '.old'); } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }
}
function log(...args) {
  const line = `[${new Date().toISOString()}] ` + args.map((a) => {
    if (a instanceof Error) return a.stack || a.message;
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch (_) { return String(a); }
  }).join(' ');
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch (_) { /* ignore */ }
  try { console.error(line); } catch (_) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Launch arguments
// ---------------------------------------------------------------------------
function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const pref = flag + '=';
  const found = process.argv.find((a) => a.startsWith(pref));
  return found ? found.slice(pref.length) : undefined;
}

const PORT = Number(argValue('-port'));
const PLUGIN_UUID = argValue('-pluginUUID') || PLUGIN_ID;
const REGISTER_EVENT = argValue('-registerEvent') || 'registerPlugin';
let launchInfo = {};
try { launchInfo = JSON.parse(argValue('-info') || '{}'); } catch (_) { launchInfo = {}; }

// ---------------------------------------------------------------------------
// Runtime state
// ---------------------------------------------------------------------------
const contexts = new Map(); // action-instance context -> { settings, width, height, lastImage }
const engines = new Map(); // "provider|processFilter" -> FpsEngine
const piActionContexts = new Set();
const piRequestContexts = new Set();
let piAppearSeen = false;
let piLastContext = '';
let tickTimer = null;
let ws = null;

const pm = {
  runner: null,
  state: 'stopped', // stopped | starting | ok | needs_admin | no_presentmon | error
  detail: '',
  path: null,
  retryTimer: null,
  failures: 0,
};

const rtss = {
  runner: null,
  state: 'stopped', // stopped | starting | ok | not_running | error
  detail: '',
  readable: false,
  apps: [],
  appsAt: 0,
  foreground: '', // canonical process name of the window in front, for example robloxplayerbeta.exe
};

const builtin = {
  runner: null,
  state: 'stopped', // stopped | starting | ok | error
  detail: '',
  sample: null, // { fps, frameTimeMs, low1, foreground }
  sampleAt: 0,
};

function clampSize(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 144;
  return Math.max(48, Math.min(512, Math.round(n)));
}

function anyContext(pred) {
  for (const ctx of contexts.values()) if (pred(ctx.settings)) return true;
  return false;
}
// The PowerShell helper runs in every mode: it reads RTSS shared memory (when
// available) and reports the app in front, which Auto uses to choose a source.
function wantedRtss() {
  return contexts.size > 0;
}

function rtssFreshApps(now) {
  if (!rtss.readable || !rtss.appsAt || (now - rtss.appsAt) > 2500) return [];
  return rtss.apps.filter((a) => a && a.fps > 0 && Number.isFinite(a.fps));
}

function foregroundApp() {
  const fg = E.canonicalApp(rtss.foreground || '');
  return fg && !E.isExcluded(fg) ? fg : '';
}

// Auto: use RTSS when it has a usable app, or when no real app is in front.
// Some games (for example Roblox) block RTSS hooks. When a real app is in
// front and RTSS has no frames for it, Auto uses PresentMon instead.
function autoUsesPresentMon() {
  if (rtss.state === 'starting' && !rtss.readable) return false;
  if (!rtss.readable) return true;
  const now = Date.now();
  const usable = rtssFreshApps(now).filter((a) => !E.isExcluded(a.name));
  if (usable.length > 0) return false;
  return !!foregroundApp();
}

function wantedPresentMon() {
  if (!contexts.size) return false;
  if (anyContext((s) => s.source === 'presentmon')) return true;
  if (anyContext((s) => s.source === 'auto') && autoUsesPresentMon()) return true;
  return false;
}

function wantedBuiltin() {
  if (!contexts.size) return false;
  return anyContext((s) => s.source === 'auto' || s.source === 'builtin');
}

// Auto order: RTSS when it has frames -> PresentMon when it runs -> built-in
// screen monitor (no administrator rights needed, works for Roblox).
function autoProvider() {
  if (!autoUsesPresentMon()) return 'rtss';
  return (pm.state === 'ok' || pm.state === 'starting') ? 'presentmon' : 'builtin';
}

function providerFor(settings) {
  if (settings.source === 'presentmon') return 'presentmon';
  if (settings.source === 'rtss') return 'rtss';
  if (settings.source === 'builtin') return 'builtin';
  return autoProvider();
}

function engineKeyFor(settings) {
  const provider = providerFor(settings);
  const filter = E.canonicalApp(settings.process || '');
  return { provider, filter, key: provider + '|' + filter };
}

function getEngine(provider, filter) {
  const key = provider + '|' + filter;
  let eng = engines.get(key);
  if (!eng) {
    eng = new E.FpsEngine();
    engines.set(key, eng);
  }
  return eng;
}

function syncEngines() {
  const needed = new Set();
  for (const ctx of contexts.values()) needed.add(engineKeyFor(ctx.settings).key);
  for (const key of [...engines.keys()]) if (!needed.has(key)) engines.delete(key);
}

// ---------------------------------------------------------------------------
// PresentMon capture
// ---------------------------------------------------------------------------
function currentPresentMonPath() {
  let custom = '';
  for (const ctx of contexts.values()) {
    const s = ctx.settings;
    if (s.source === 'rtss') continue;
    if (s.presentmonPath) { custom = s.presentmonPath; if (s.source === 'presentmon') break; }
  }
  return custom;
}

function onPresentMonState(runner, state, detail) {
  if (pm.runner !== runner) return;
  pm.state = state;
  pm.detail = detail || '';
  if (state === 'ok') {
    pm.failures = 0;
    return;
  }
  if (state === 'starting') return;
  log('PresentMon state:', state, detail || '');
  pm.runner = null;
  if (state === 'error') schedulePresentMonRetry();
  else if (state === 'needs_admin' || state === 'no_presentmon') { /* wait for a key press, panel retry or settings change */ }
  ensureProviders();
  broadcastStatus();
}

function schedulePresentMonRetry() {
  if (pm.retryTimer) return;
  const delay = Math.min(30000, 5000 * Math.pow(2, Math.min(3, pm.failures)));
  pm.failures++;
  pm.retryTimer = setTimeout(() => {
    pm.retryTimer = null;
    if (wantedPresentMon()) startPresentMon();
  }, delay);
  if (pm.retryTimer.unref) pm.retryTimer.unref();
}

function startPresentMon() {
  if (pm.retryTimer) { clearTimeout(pm.retryTimer); pm.retryTimer = null; }
  if (pm.runner) {
    const old = pm.runner;
    pm.runner = null;
    old.stop();
  }
  const exe = findPresentMon({ pluginRoot: PLUGIN_ROOT, customPath: currentPresentMonPath() });
  if (!exe) {
    pm.state = 'no_presentmon';
    pm.detail = 'PresentMon was not found.';
    pm.path = null;
    log('PresentMon not found');
    broadcastStatus();
    return;
  }
  pm.path = exe;
  let command = exe;
  let args = [...PM_ARGS];
  if (process.env.FPSMON_FAKE_PRESENTMON) {
    command = process.execPath;
    args = [process.env.FPSMON_FAKE_PRESENTMON, ...PM_ARGS];
  }
  log('Starting PresentMon:', exe);
  pm.state = 'starting';
  pm.detail = '';
  let runner = null;
  runner = new PresentMonRunner({
    command,
    args,
    onFrame(row) {
      const now = Date.now();
      for (const [key, eng] of engines) {
        if (key.startsWith('presentmon|')) eng.addFrame(row.app, row.pid, now, row.frameMs);
      }
    },
    onState(state, detail) { onPresentMonState(runner, state, detail); },
    onLog: log,
  });
  pm.runner = runner;
  runner.start();
}

function stopPresentMon() {
  if (pm.retryTimer) { clearTimeout(pm.retryTimer); pm.retryTimer = null; }
  if (pm.runner) {
    const r = pm.runner;
    pm.runner = null;
    r.stop();
  }
  pm.state = 'stopped';
  pm.detail = '';
  pm.failures = 0;
}

function resetPresentMonError() {
  if (pm.state === 'needs_admin' || pm.state === 'no_presentmon' || pm.state === 'error') {
    pm.state = 'stopped';
    pm.detail = '';
  }
}

// ---------------------------------------------------------------------------
// RTSS capture (shared memory reader helper)
// ---------------------------------------------------------------------------
function startRtss() {
  rtss.state = 'starting';
  rtss.detail = '';
  rtss.readable = false;
  rtss.apps = [];
  rtss.appsAt = 0;
  let runner = null;
  runner = new RtssRunner({
    scriptPath: RTSS_SCRIPT,
    testReader: process.env.FPSMON_RTSS_READER || '',
    onApps(apps, foreground) {
      if (rtss.runner !== runner) return;
      rtss.foreground = E.canonicalApp(foreground || '');
      // The helper also sends empty app lists while RTSS is missing. Only a
      // prior "ok" status makes the shared memory readable.
      if (rtss.state === 'ok' && rtss.readable) {
        rtss.apps = Array.isArray(apps) ? apps : [];
        rtss.appsAt = Date.now();
      }
      // A new foreground app or RTSS app list can change the Auto provider.
      ensureProviders();
    },
    onStatus(status, message) {
      if (rtss.runner !== runner) return;
      const prevState = rtss.state;
      const wasReadable = rtss.readable;
      rtss.state = status;
      rtss.detail = message || '';
      rtss.readable = status === 'ok';
      if (status !== 'ok') { rtss.apps = []; rtss.appsAt = 0; }
      if (prevState !== status || wasReadable !== rtss.readable) {
        if (status === 'error' || wasReadable !== rtss.readable) log('RTSS reader:', status, message || '');
        ensureProviders();
        broadcastStatus();
      }
    },
    onLog: log,
  });
  rtss.runner = runner;
  runner.start();
}

function stopRtss() {
  if (rtss.runner) {
    const r = rtss.runner;
    rtss.runner = null;
    r.stop();
  }
  rtss.state = 'stopped';
  rtss.detail = '';
  rtss.readable = false;
  rtss.apps = [];
  rtss.appsAt = 0;
  rtss.foreground = '';
}

function resetRtssError() {
  if (rtss.state === 'error') stopRtss();
}

// ---------------------------------------------------------------------------
// Built-in screen monitor (FpsBuiltin.exe, DXGI Desktop Duplication)
// ---------------------------------------------------------------------------
function startBuiltin() {
  const fake = process.env.FPSMON_FAKE_BUILTIN || '';
  const exe = fake || process.env.FPSMON_BUILTIN_PATH || path.join(PLUGIN_ROOT, 'bin', 'FpsBuiltin.exe');
  if (!fake && !fs.existsSync(exe)) {
    builtin.state = 'error';
    builtin.detail = 'The built-in monitor file FpsBuiltin.exe is missing. Reinstall the plugin.';
    builtin.sample = null;
    builtin.sampleAt = 0;
    log('Built-in monitor not found:', exe);
    broadcastStatus();
    return;
  }
  const command = fake ? process.execPath : exe;
  const args = fake ? [fake] : [];
  builtin.state = 'starting';
  builtin.detail = '';
  builtin.sample = null;
  builtin.sampleAt = 0;
  log('Starting built-in monitor:', exe);
  let runner = null;
  runner = new BuiltinRunner({
    command,
    args,
    onSample(sample) {
      if (builtin.runner !== runner) return;
      builtin.sample = sample;
      builtin.sampleAt = Date.now();
    },
    onStatus(status, message) {
      if (builtin.runner !== runner) return;
      const next = status === 'ok' ? 'ok' : 'error';
      const prev = builtin.state;
      builtin.state = next;
      builtin.detail = message || '';
      if (prev !== next) {
        log('Built-in monitor:', next, message || '');
        broadcastStatus();
      }
    },
    onLog: log,
  });
  builtin.runner = runner;
  runner.start();
}

function stopBuiltin() {
  if (builtin.runner) {
    const r = builtin.runner;
    builtin.runner = null;
    try { r.stop(); } catch (_) { /* ignore */ }
  }
  builtin.state = 'stopped';
  builtin.detail = '';
  builtin.sample = null;
  builtin.sampleAt = 0;
}

function resetBuiltinError() {
  if (builtin.state !== 'error') return;
  const r = builtin.runner;
  builtin.runner = null;
  if (r) { try { r.stop(); } catch (_) { /* ignore */ } }
  builtin.state = 'stopped';
  builtin.detail = '';
  builtin.sample = null;
  builtin.sampleAt = 0;
}

// ---------------------------------------------------------------------------
// Provider supervision
// ---------------------------------------------------------------------------
function ensureProviders(opts = {}) {
  if (!contexts.size) {
    stopRtss();
    stopPresentMon();
    stopBuiltin();
    stopTick();
    return;
  }
  if (wantedRtss()) {
    if (!rtss.runner) startRtss();
  } else {
    stopRtss();
  }
  if (opts.retryPresentMon) resetPresentMonError();
  if (wantedPresentMon()) {
    if (!pm.runner && pm.state !== 'needs_admin' && pm.state !== 'no_presentmon' && !pm.retryTimer) startPresentMon();
  } else {
    stopPresentMon();
  }
  if (wantedBuiltin()) {
    if (!builtin.runner && builtin.state !== 'error') startBuiltin();
  } else {
    stopBuiltin();
  }
  ensureTick();
}

function ensureTick() {
  if (!tickTimer) tickTimer = setInterval(tick, TICK_MS);
}
function stopTick() {
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
}

function providerState(provider, settings) {
  if (provider === 'builtin') {
    if (builtin.state === 'error') return { state: 'error', detail: builtin.detail };
    if (builtin.state !== 'ok') return { state: 'starting', detail: '' };
    return { state: 'ok', detail: '' };
  }
  if (provider === 'rtss') {
    if (rtss.state === 'error') return { state: 'error', detail: rtss.detail };
    if (rtss.state === 'not_running' || rtss.state === 'stopped') return { state: 'rtss_not_running', detail: rtss.detail };
    if (rtss.state === 'starting' || !rtss.readable) return { state: 'starting', detail: '' };
    return { state: 'ok', detail: '' };
  }
  if (pm.state === 'ok') return { state: 'ok', detail: '' };
  if (pm.state === 'needs_admin') return { state: 'needs_admin', detail: pm.detail };
  if (pm.state === 'no_presentmon') return { state: 'no_presentmon', detail: pm.detail };
  if (pm.state === 'error') return { state: 'error', detail: pm.detail };
  return { state: 'starting', detail: '' };
}

function stateForContext(ctx) {
  const { provider, filter, key } = engineKeyFor(ctx.settings);
  const eng = getEngine(provider, filter);
  const ps = providerState(provider, ctx.settings);
  let state = ps.state;
  if (state === 'ok' && !eng.current) state = 'waiting';
  return { provider, filter, key, eng, state, detail: ps.detail };
}

function sendSetImage(context, url) {
  if (!ws || ws.closed) return;
  ws.send(JSON.stringify({ event: 'setImage', context, payload: { target: 0, image: url } }));
}

function renderContext(context, ctx, now) {
  const info = stateForContext(ctx);
  const settings = ctx.settings;
  const active = info.state === 'ok' && info.eng.current && info.eng.current.fps > 0;
  const badge = info.provider === 'rtss' ? 'RTSS' : (info.provider === 'builtin' ? 'BUILTIN' : 'PM');
  const data = {
    width: ctx.width,
    height: ctx.height,
    state: info.state,
    fps: active ? info.eng.current.fps : 0,
    processName: active ? info.eng.current.name : '',
    samples: info.eng.series(settings.span),
    settings,
    sourceLabel: active ? badge : '',
  };
  const url = svgDataUrl(renderSvg(data));
  if (ctx.lastImage !== url) {
    ctx.lastImage = url;
    sendSetImage(context, url);
  }
}

function tick() {
  if (!contexts.size) { stopTick(); return; }
  const now = Date.now();
  for (const ctx of contexts.values()) {
    const { provider, filter } = engineKeyFor(ctx.settings);
    const eng = getEngine(provider, filter);
    const explicit = E.canonicalApp(ctx.settings.process || '');
    const preferred = explicit || foregroundApp();
    let apps;
    if (provider === 'rtss') {
      apps = rtssFreshApps(now).map((a) => ({
        name: a.name,
        pid: a.pid,
        fps: a.fps,
        frameTimeMs: a.frameTimeMs || (1000 / a.fps),
        low1: null,
        lastSeen: now,
      }));
    } else if (provider === 'builtin') {
      apps = [];
      const s = builtin.sample;
      const fresh = builtin.state === 'ok' && s && builtin.sampleAt && (now - builtin.sampleAt) <= 2500;
      if (fresh && s.fps > 0) {
        const name = E.canonicalApp(s.foreground || '');
        if (name) {
          apps = [{
            name,
            pid: 0,
            fps: s.fps,
            frameTimeMs: s.frameTimeMs || (1000 / s.fps),
            low1: s.low1 === undefined ? null : s.low1,
            lastSeen: now,
          }];
        }
      }
    } else {
      apps = eng.listApps(now);
    }
    let picked = eng.select(apps, preferred, now);
    // The app in front may have no frames in this source (for example RTSS
    // cannot hook Roblox). In automatic mode fall back to the busiest app.
    if (!picked && !explicit && preferred) picked = eng.select(apps, '', now);
    eng.recordSample(picked ? picked.fps : 0, now);
  }
  for (const [context, ctx] of contexts) renderContext(context, ctx, now);
  broadcastStatus();
}

// ---------------------------------------------------------------------------
// Property Inspector messaging
// ---------------------------------------------------------------------------
function buildStatus(context) {
  const now = Date.now();
  const ctx = contexts.get(context);
  if (!ctx) {
    return {
      type: 'status', version: VERSION, keyContext: '', state: 'stopped', detail: '',
      provider: 'presentmon', sourceLabel: 'PresentMon', fps: null, low1: null, frameTimeMs: null,
      process: '', history: new Array(60).fill(null), settings: E.normalizeSettings({}),
      rtss: { state: rtss.state, readable: rtss.readable, foreground: rtss.foreground || '' },
      builtin: { state: builtin.state },
      presentmon: { state: pm.state, path: pm.path || '', bundled: fs.existsSync(path.join(PLUGIN_ROOT, 'bin', 'PresentMon.exe')) },
      presentmonReleaseUrl: PRESENTMON_RELEASES,
    };
  }
  const info = stateForContext(ctx);
  const eng = info.eng;
  const settings = ctx.settings;
  const active = info.state === 'ok' && eng.current && eng.current.fps > 0;
  return {
    type: 'status', version: VERSION, keyContext: context,
    state: info.state, detail: info.detail || '',
    provider: info.provider, sourceLabel: info.provider === 'rtss' ? 'RTSS' : (info.provider === 'builtin' ? 'Built-in' : 'PresentMon'),
    fps: active ? Math.round(eng.current.fps * 10) / 10 : null,
    low1: active && eng.current.low1 ? Math.round(eng.current.low1 * 10) / 10 : null,
    frameTimeMs: active ? Math.round(eng.current.frameTimeMs * 100) / 100 : null,
    process: active ? eng.current.name : '',
    history: eng.series(60),
    settings,
    rtss: { state: rtss.state, readable: rtss.readable, foreground: rtss.foreground || '' },
    builtin: { state: builtin.state, foreground: builtin.sample ? String(builtin.sample.foreground || '') : '' },
    presentmon: { state: pm.state, path: pm.path || '', bundled: fs.existsSync(path.join(PLUGIN_ROOT, 'bin', 'PresentMon.exe')) },
    presentmonReleaseUrl: PRESENTMON_RELEASES,
  };
}

function getPiTargets() {
  if (piActionContexts.size) return [...piActionContexts];
  if (piAppearSeen) return [];
  return [...piRequestContexts];
}

function broadcastStatus() {
  if (!ws || ws.closed || !piActionContexts.size) return;
  for (const c of piActionContexts) {
    const payload = buildStatus(c);
    if (!contexts.has(c)) continue;
    ws.send(JSON.stringify({ event: 'sendToPropertyInspector', action: ACTION_UUID, context: c, payload }));
  }
}

function resolvePiContext(msg, payload) {
  const kc = payload && payload.keyContext;
  if (kc && contexts.has(kc)) return kc;
  if (piLastContext && contexts.has(piLastContext)) return piLastContext;
  for (const c of piActionContexts) if (contexts.has(c)) return c;
  if (contexts.size === 1) return [...contexts.keys()][0];
  return '';
}

function sendPiReply(msg, ctxContext, payload) {
  if (!ws || ws.closed) return;
  const target = ctxContext && contexts.has(ctxContext) ? ctxContext : '';
  const envelope = target && piActionContexts.has(target) ? target : (target || msg.context || '');
  if (!envelope) return;
  ws.send(JSON.stringify({ event: 'sendToPropertyInspector', action: ACTION_UUID, context: envelope, payload: { ...payload, keyContext: target || '' } }));
}

function handlePiMessage(msg) {
  if (typeof msg.context === 'string' && msg.context) {
    piRequestContexts.add(msg.context);
    if (piRequestContexts.size > 40) piRequestContexts.delete(piRequestContexts.values().next().value);
  }
  const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
  const ctxContext = resolvePiContext(msg, payload);
  const ctx = ctxContext ? contexts.get(ctxContext) : null;

  switch (payload.type) {
    case 'getStatus': {
      const status = buildStatus(ctxContext);
      sendPiReply(msg, ctxContext, status);
      // Also try the standard PI-target route for hosts that route by PI UUID.
      if (!piActionContexts.has(ctxContext)) {
        for (const c of getPiTargets()) {
          if (c === msg.context) ws.send(JSON.stringify({ event: 'sendToPropertyInspector', action: ACTION_UUID, context: c, payload: { ...status, keyContext: ctxContext } }));
        }
      }
      break;
    }
    case 'setSettings': {
      if (!ctx) return;
      ctx.settings = E.normalizeSettings(payload.settings);
      ws.send(JSON.stringify({ event: 'setSettings', context: ctxContext, payload: ctx.settings }));
      syncEngines();
      resetRtssError();
      resetPresentMonError();
      resetBuiltinError();
      ensureProviders();
      renderContext(ctxContext, ctx, Date.now());
      sendPiReply(msg, ctxContext, buildStatus(ctxContext));
      break;
    }
    case 'retry': {
      resetPresentMonError();
      resetRtssError();
      resetBuiltinError();
      ensureProviders({ retryPresentMon: true });
      if (!wantedRtss() || rtss.state === 'ok') ensureProviders();
      if (ctx) renderContext(ctxContext, ctx, Date.now());
      sendPiReply(msg, ctxContext, buildStatus(ctxContext));
      break;
    }
    case 'openUrl': {
      const url = String(payload.url || '');
      const allowed = url === PRESENTMON_RELEASES || url === 'https://www.guru3d.com/download/rtss-rivatuner-statistics-server-download/';
      if (allowed) ws.send(JSON.stringify({ event: 'openUrl', payload: { url } }));
      break;
    }
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Key events
// ---------------------------------------------------------------------------
function handleKeyUp(context) {
  const ctx = contexts.get(context);
  if (!ctx) return;
  const info = stateForContext(ctx);
  if (info.state === 'needs_admin' || info.state === 'no_presentmon' || info.state === 'error' || info.state === 'rtss_not_running') {
    resetPresentMonError();
    resetRtssError();
    resetBuiltinError();
    ensureProviders({ retryPresentMon: true });
    // The new capture attempt needs a moment before we know if it works.
    const timer = setTimeout(() => {
      if (!ws || ws.closed || !contexts.has(context)) return;
      const after = stateForContext(contexts.get(context)).state;
      const bad = after === 'needs_admin' || after === 'no_presentmon' || after === 'error' || after === 'rtss_not_running';
      try {
        ws.send(JSON.stringify({ event: bad ? 'showAlert' : 'showOk', context, payload: {} }));
      } catch (_) { /* ignore */ }
      broadcastStatus();
    }, 800);
    if (timer.unref) timer.unref();
    broadcastStatus();
    return;
  }
  const idx = E.SPANS.indexOf(ctx.settings.span);
  ctx.settings = { ...ctx.settings, span: E.SPANS[(idx + 1) % E.SPANS.length] };
  ws.send(JSON.stringify({ event: 'setSettings', context, payload: ctx.settings }));
  syncEngines();
  renderContext(context, ctx, Date.now());
  broadcastStatus();
}

// ---------------------------------------------------------------------------
// Stream Controller events
// ---------------------------------------------------------------------------
function handleEvent(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.event) {
    case 'willAppear': {
      if (msg.action && msg.action !== ACTION_UUID) return;
      const context = String(msg.context || '');
      if (!context) return;
      const p = msg.payload || {};
      const prev = contexts.get(context);
      contexts.set(context, {
        settings: E.normalizeSettings(p.settings),
        width: clampSize(p.width || (prev && prev.width)),
        height: clampSize(p.height || (prev && prev.height)),
        lastImage: '',
      });
      syncEngines();
      ensureProviders();
      renderContext(context, contexts.get(context), Date.now());
      break;
    }
    case 'willDisappear': {
      const context = String(msg.context || '');
      if (!context) return;
      contexts.delete(context);
      piActionContexts.delete(context);
      if (piLastContext === context) piLastContext = '';
      syncEngines();
      ensureProviders();
      break;
    }
    case 'didReceiveSettings': {
      const context = String(msg.context || '');
      const ctx = contexts.get(context);
      if (!ctx) return;
      ctx.settings = E.normalizeSettings(msg.payload && msg.payload.settings);
      syncEngines();
      resetBuiltinError();
      ensureProviders();
      renderContext(context, ctx, Date.now());
      broadcastStatus();
      break;
    }
    case 'keyUp':
    case 'keyUpCord': {
      handleKeyUp(String(msg.context || ''));
      break;
    }
    case 'sendToPlugin':
      handlePiMessage(msg);
      break;
    case 'propertyInspectorDidAppear': {
      if (msg.action && msg.action !== ACTION_UUID) return;
      const context = String(msg.context || '');
      if (!context) return;
      piAppearSeen = true;
      piLastContext = context;
      piActionContexts.add(context);
      if (piActionContexts.size > 16) piActionContexts.delete(piActionContexts.values().next().value);
      if (contexts.has(context)) {
        const payload = buildStatus(context);
        ws.send(JSON.stringify({ event: 'sendToPropertyInspector', action: ACTION_UUID, context, payload }));
      }
      break;
    }
    case 'propertyInspectorDidDisappear': {
      const context = String(msg.context || '');
      if (context) {
        piActionContexts.delete(context);
        if (piLastContext === context) piLastContext = '';
      }
      break;
    }
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Startup and shutdown
// ---------------------------------------------------------------------------
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stopTick();
  if (pm.retryTimer) { clearTimeout(pm.retryTimer); pm.retryTimer = null; }
  if (pm.runner) { try { pm.runner.stop(); } catch (_) { /* ignore */ } pm.runner = null; }
  if (rtss.runner) { try { rtss.runner.stop(); } catch (_) { /* ignore */ } rtss.runner = null; }
  if (builtin.runner) { try { builtin.runner.stop(); } catch (_) { /* ignore */ } builtin.runner = null; }
  if (ws) { try { ws.close(); } catch (_) { /* ignore */ } }
}

process.on('exit', shutdown);
process.on('SIGINT', () => { shutdown(); process.exit(0); });
process.on('SIGTERM', () => { shutdown(); process.exit(0); });
process.on('uncaughtException', (err) => log('Uncaught exception:', err));
process.on('unhandledRejection', (err) => log('Unhandled rejection:', err));

function main() {
  initLog();
  log(`Starting FPS Monitor ${VERSION}`, `platform=${process.platform}`, `pluginRoot=${PLUGIN_ROOT}`);
  log('PresentMon bundled:', fs.existsSync(path.join(PLUGIN_ROOT, 'bin', 'PresentMon.exe')));
  log('Built-in monitor bundled:', fs.existsSync(path.join(PLUGIN_ROOT, 'bin', 'FpsBuiltin.exe')));
  if (!Number.isFinite(PORT) || PORT <= 0) {
    log('No -port argument was provided; exiting.');
    return;
  }
  ws = new WSClient(PORT, '127.0.0.1', {
    onOpen() {
      log('Connected to Stream Controller on port', PORT);
      ws.send(JSON.stringify({ event: REGISTER_EVENT, uuid: PLUGIN_UUID }));
    },
    onMessage(text) {
      let msg;
      try { msg = JSON.parse(text); } catch (_) { return; }
      try { handleEvent(msg); } catch (err) { log('Event handler error:', err); }
    },
    onError(err) {
      log('WebSocket error:', err && err.message);
    },
    onClose() {
      log('WebSocket closed.');
    },
  });
  ws.connect();
}

main();
