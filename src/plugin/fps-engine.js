'use strict';

/*
 * FPS engine: pure logic for frame statistics, game selection, 1% low,
 * rolling history, scale and settings. No I/O here, so it can be tested.
 */

const VERSION = '1.2.0';
const PLUGIN_ID = 'com.freebuff.streamdock.fpsmonitor';
const ACTION_UUID = 'com.freebuff.streamdock.fpsmonitor.fps';

const SPANS = Object.freeze([15, 30, 60]);
const STYLES = Object.freeze(['area', 'line', 'bars']);
const SCALE_VALUES = Object.freeze(['auto', '60', '90', '120', '144', '165', '240', '360']);
const THEMES = Object.freeze({
  mint: { accent: '#3ddc97' },
  cyan: { accent: '#38bdf8' },
  amber: { accent: '#fbbf24' },
  violet: { accent: '#a78bfa' },
  rose: { accent: '#fb7185' },
  white: { accent: '#f1f5f9' },
});
const WARN_COLOR = '#ff5a5a';
const MAX_SAMPLES = 60;
const FRAME_TTL_MS = 2000;
const WINDOW_MS = 1000;
const LOW_WINDOW_MS = 10000;

const DEFAULT_SETTINGS = Object.freeze({
  source: 'auto',
  process: '',
  span: 30,
  scale: 'auto',
  style: 'area',
  theme: 'mint',
  lowFps: 30,
  presentmonPath: '',
});

// Desktop shells and overlay tools that also present frames. They are ignored
// in automatic game selection so the busiest real app (normally the game) wins.
const SYSTEM_EXCLUDES = new Set([
  'dwm.exe', 'explorer.exe', 'presentmon.exe', 'stream controller.exe',
  'streamdock.exe', 'soomfon.exe', 'powershell.exe', 'pwsh.exe',
  'searchhost.exe', 'textinputhost.exe', 'startmenuexperiencehost.exe',
  'shellexperiencehost.exe', 'applicationframehost.exe', 'systemsettings.exe',
  'taskmgr.exe', 'gamebar.exe', 'gamebarftserver.exe', 'nvidia overlay.exe',
  'nvidia share.exe', 'amdow.exe', 'radeonsoftware.exe',
  'wallpaper32.exe', 'wallpaper64.exe', 'livelywpf.exe',
  'obs64.exe', 'obs32.exe', 'streamlabs obs.exe',
  'msedgewebview2.exe', 'searchapp.exe', 'lockapp.exe', 'peopleexperiencehost.exe',
  // Embedded web-view helpers, crash handlers and launchers. CefViewWing.exe
  // is the Roblox UI web view: RTSS hooks it at a few FPS because Roblox
  // blocks RTSS from hooking the game itself (RobloxPlayerBeta.exe).
  'cefviewwing.exe', 'steamwebhelper.exe', 'robloxcrashhandler.exe',
  'crashpad_handler.exe', 'werfault.exe', 'gameoverlayui.exe',
  'searchui.exe', 'webviewhost.exe',
  // Browsers animate a lot; in automatic mode they are treated as desktop apps
  // so the built-in screen monitor does not show a browser as a game.
  'chrome.exe', 'msedge.exe', 'firefox.exe', 'opera.exe', 'opera_gx.exe',
  'brave.exe', 'vivaldi.exe', 'yandex.exe', 'arc.exe',
]);

function basename(name) {
  const s = String(name === undefined || name === null ? '' : name).replace(/^"|"$/g, '');
  const parts = s.split(/[\\/]/);
  const base = parts[parts.length - 1] || '';
  return base.trim();
}

function canonicalApp(name) {
  let base = basename(name).toLowerCase();
  if (base && !base.endsWith('.exe') && !base.includes('.')) base += '.exe';
  return base;
}

function isExcluded(name) {
  return SYSTEM_EXCLUDES.has(canonicalApp(name));
}

function normalizeProcess(value) {
  let s = String(value === undefined || value === null ? '' : value).trim().replace(/^"|"$/g, '');
  s = basename(s);
  if (s.length > 80) s = s.slice(0, 80);
  return s;
}

function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const out = { ...DEFAULT_SETTINGS };
  out.source = ['auto', 'builtin', 'rtss', 'presentmon'].includes(s.source) ? s.source : 'auto';
  out.process = normalizeProcess(s.process);
  out.span = SPANS.includes(Number(s.span)) ? Number(s.span) : 30;
  const scale = String(s.scale === undefined || s.scale === null ? 'auto' : s.scale);
  out.scale = SCALE_VALUES.includes(scale) ? scale : 'auto';
  out.style = STYLES.includes(s.style) ? s.style : 'area';
  out.theme = THEMES[s.theme] ? s.theme : 'mint';
  const low = Number(s.lowFps);
  out.lowFps = Number.isFinite(low) && low >= 0 ? Math.max(0, Math.min(240, Math.round(low))) : 30;
  out.presentmonPath = String(s.presentmonPath === undefined || s.presentmonPath === null ? '' : s.presentmonPath)
    .trim().replace(/^"|"$/g, '').slice(0, 400);
  return out;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

// Detect the encoding of PresentMon stderr text (it prints wide/UTF-16LE on Windows).
function decodeProcessOutput(buf) {
  if (!buf || !buf.length) return '';
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  let zeros = 0;
  const sample = Math.min(b.length, 400);
  for (let i = 1; i < sample; i += 2) if (b[i] === 0) zeros++;
  if (sample >= 4 && zeros >= sample / 4) {
    return b.toString('utf16le').replace(/\u0000/g, '');
  }
  return b.toString('utf8').replace(/\u0000/g, '');
}

function looksLikeAdminError(text) {
  const t = String(text || '').toLowerCase();
  return /elevat|administrat|access is denied|access denied|performance log users|failed to start trace session/.test(t);
}

function looksLikeMissingFileError(text) {
  const t = String(text || '').toLowerCase();
  return /enoent|cannot find the file|cannot find module|no such file|not recognized/.test(t);
}

// ---------------------------------------------------------------------------
// PresentMon CSV parsing (v1 metrics; header-driven, tolerant of extra columns)
// ---------------------------------------------------------------------------
function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(cur); cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function parseHeader(line) {
  const cols = splitCsvLine(String(line || '').replace(/^\uFEFF/, '').trim());
  const index = (names) => {
    for (let i = 0; i < names.length; i++) {
      const at = cols.findIndex((c) => c.trim().toLowerCase() === names[i]);
      if (at >= 0) return at;
    }
    return -1;
  };
  const appAt = index(['application', 'processname', 'process name']);
  const pidAt = index(['processid', 'process id', 'pid']);
  const frameMsAt = index(['msbetweenpresents', 'ms between presents', 'msbetweendisplaychange', 'ms between display change']);
  if (appAt < 0 || pidAt < 0 || frameMsAt < 0) return null;
  return { appAt, pidAt, frameMsAt };
}

function parseFrameRow(header, line) {
  if (!header) return null;
  const cols = splitCsvLine(String(line || '').trim());
  if (cols.length <= Math.max(header.appAt, header.pidAt, header.frameMsAt)) return null;
  const app = cols[header.appAt].trim();
  const pid = Number.parseInt(cols[header.pidAt], 10);
  const frameMs = Number.parseFloat(cols[header.frameMsAt]);
  if (!app || !Number.isFinite(pid)) return null;
  return { app, pid, frameMs: Number.isFinite(frameMs) && frameMs > 0 ? frameMs : 0 };
}

// ---------------------------------------------------------------------------
// Frame statistics and history
// ---------------------------------------------------------------------------
class FpsEngine {
  constructor(options = {}) {
    this.now = options.now || (() => Date.now());
    this.procs = new Map(); // "name|pid" -> { name, pid, frames: [ms], fts: [{t, ms}], firstSeen, lastSeen }
    this.history = []; // [{ t, fps }] one sample per second, oldest first
    this.lastSampleAt = 0;
    this.current = null;
    this.lastSelectedKey = '';
  }

  reset() {
    this.procs.clear();
    this.current = null;
    this.lastSelectedKey = '';
    this.lastSampleAt = 0;
  }

  _key(name, pid) {
    return canonicalApp(name) + '|' + pid;
  }

  addFrame(name, pid, t, frameMs) {
    const app = canonicalApp(name);
    if (!app || !Number.isFinite(pid)) return;
    const at = Number.isFinite(t) ? t : this.now();
    const key = this._key(app, pid);
    let p = this.procs.get(key);
    if (!p) {
      p = { name: app, pid, frames: [], fts: [], firstSeen: at, lastSeen: at };
      this.procs.set(key, p);
    }
    p.frames.push(at);
    p.lastSeen = at;
    if (frameMs > 0 && frameMs < 10000) p.fts.push({ t: at, ms: frameMs });
    // Bound memory and drop old samples (keep a little more than one window).
    if (p.frames.length > 2400) p.frames.splice(0, p.frames.length - 2400);
    if (p.fts.length > 2400) p.fts.splice(0, p.fts.length - 2400);
    const cutoff = at - FRAME_TTL_MS;
    while (p.frames.length && p.frames[0] < cutoff) p.frames.shift();
    const lowCutoff = at - LOW_WINDOW_MS;
    while (p.fts.length && p.fts[0].t < lowCutoff) p.fts.shift();
  }

  prune(t) {
    const cutoff = t - FRAME_TTL_MS * 2.5;
    for (const [key, p] of this.procs) {
      if (p.lastSeen < cutoff) this.procs.delete(key);
    }
  }

  static low1FromFrameTimes(fts) {
    if (!fts.length) return null;
    const ms = fts.map((f) => f.ms).sort((a, b) => a - b);
    const idx = Math.min(ms.length - 1, Math.max(0, Math.floor(ms.length * 0.99)));
    const worst = ms[idx];
    if (!(worst > 0)) return null;
    return 1000 / worst;
  }

  listApps(t) {
    this.prune(t);
    const apps = [];
    for (const p of this.procs.values()) {
      const recent = p.frames.filter((x) => x > t - WINDOW_MS);
      if (!recent.length) continue;
      const elapsed = Math.min(WINDOW_MS, Math.max(1, t - p.firstSeen));
      const fps = (recent.length * 1000) / Math.max(elapsed, 250);
      const winFts = p.fts.filter((f) => f.t > t - WINDOW_MS);
      const frameTimeMs = winFts.length
        ? winFts.reduce((s, f) => s + f.ms, 0) / winFts.length
        : (fps > 0 ? 1000 / fps : 0);
      apps.push({
        name: p.name,
        pid: p.pid,
        fps,
        frameTimeMs,
        low1: FpsEngine.low1FromFrameTimes(p.fts),
        lastSeen: p.lastSeen,
      });
    }
    return apps;
  }

  // apps: [{name, pid, fps, frameTimeMs, low1, lastSeen}]. processFilter '' = automatic.
  select(apps, processFilter, t) {
    const filter = canonicalApp(processFilter || '');
    const list = (Array.isArray(apps) ? apps : []).filter((a) => {
      if (!a || !(a.fps > 0) || !Number.isFinite(a.fps)) return false;
      if (t - (a.lastSeen || t) > FRAME_TTL_MS + 500) return false;
      const name = canonicalApp(a.name);
      if (filter) return name === filter;
      return !SYSTEM_EXCLUDES.has(name);
    }).sort((a, b) => b.fps - a.fps);
    if (!list.length) {
      this.current = null;
      this.lastSelectedKey = '';
      return null;
    }
    let chosen = list[0];
    if (this.lastSelectedKey) {
      const prev = list.find((a) => this._key(a.name, a.pid) === this.lastSelectedKey);
      if (prev && prev.fps >= chosen.fps * 0.9) chosen = prev;
    }
    this.lastSelectedKey = this._key(chosen.name, chosen.pid);
    this.current = {
      name: canonicalApp(chosen.name),
      pid: chosen.pid,
      fps: chosen.fps,
      frameTimeMs: chosen.frameTimeMs || (chosen.fps > 0 ? 1000 / chosen.fps : 0),
      low1: chosen.low1 === undefined ? null : chosen.low1,
      lastSeen: chosen.lastSeen || t,
    };
    return this.current;
  }

  // Append at most one history sample per second. Keeps the newest MAX_SAMPLES.
  recordSample(fps, t) {
    const at = Number.isFinite(t) ? t : this.now();
    if (this.lastSampleAt && at - this.lastSampleAt < 1000) return false;
    const value = Number.isFinite(fps) && fps > 0 ? round1(fps) : 0;
    this.history.push({ t: at, fps: value });
    if (this.history.length > MAX_SAMPLES) this.history.splice(0, this.history.length - MAX_SAMPLES);
    this.lastSampleAt = at;
    return true;
  }

  // Right-aligned series of length span for graphing. Missing seconds are null.
  series(span) {
    const n = SPANS.includes(Number(span)) ? Number(span) : 30;
    const out = new Array(n).fill(null);
    if (!this.history.length) return out;
    const newest = this.history[this.history.length - 1].t;
    for (let i = 0; i < n; i++) {
      const target = newest - (n - 1 - i) * 1000;
      let best = null;
      let bestDiff = Infinity;
      for (const s of this.history) {
        const d = Math.abs(s.t - target);
        if (d < bestDiff) { bestDiff = d; best = s; }
      }
      if (best && bestDiff <= 550) out[i] = best.fps;
    }
    return out;
  }
}

function niceScale(maxFps) {
  const target = Math.max(60, (Number(maxFps) || 0) * 1.12);
  const nice = [60, 90, 120, 144, 165, 180, 240, 300, 360, 480, 600, 720, 900, 1000, 1200];
  for (const v of nice) if (v >= target) return v;
  return Math.ceil(target / 120) * 120;
}

function resolveScale(scaleSetting, samples) {
  const s = String(scaleSetting === undefined || scaleSetting === null ? 'auto' : scaleSetting);
  if (s !== 'auto') {
    const fixed = Number(s);
    if (Number.isFinite(fixed) && fixed > 0) return Math.max(10, fixed);
  }
  let max = 0;
  for (const v of samples || []) if (Number.isFinite(v) && v > max) max = v;
  return niceScale(max);
}

function pickAccent(settings, fps, active) {
  if (active && Number.isFinite(fps) && settings.lowFps > 0 && fps < settings.lowFps) return WARN_COLOR;
  const theme = THEMES[settings.theme] || THEMES.mint;
  return theme.accent;
}

function formatFps(fps) {
  if (!Number.isFinite(fps) || fps <= 0) return '—';
  if (fps >= 1000) return '999+';
  return String(Math.round(fps));
}

function formatProcess(name, maxLen = 17) {
  const base = basename(name) || '';
  if (base.length <= maxLen) return base;
  return base.slice(0, Math.max(1, maxLen - 1)) + '…';
}

module.exports = {
  VERSION,
  PLUGIN_ID,
  ACTION_UUID,
  SPANS,
  STYLES,
  SCALE_VALUES,
  THEMES,
  WARN_COLOR,
  DEFAULT_SETTINGS,
  SYSTEM_EXCLUDES,
  isExcluded,
  MAX_SAMPLES,
  FRAME_TTL_MS,
  WINDOW_MS,
  LOW_WINDOW_MS,
  basename,
  canonicalApp,
  normalizeProcess,
  normalizeSettings,
  decodeProcessOutput,
  looksLikeAdminError,
  looksLikeMissingFileError,
  splitCsvLine,
  parseHeader,
  parseFrameRow,
  FpsEngine,
  niceScale,
  resolveScale,
  pickAccent,
  formatFps,
  formatProcess,
};
