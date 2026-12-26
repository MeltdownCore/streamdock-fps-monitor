"use strict";
var __commonJS = (cb, mod) => () => (mod || cb((mod = { exports: {} }).exports, mod), mod.exports);

// src/plugin/ws-client.js
var require_ws_client = __commonJS(function(exports2, module2) {
  var net = require("net");
  var crypto = require("crypto");
  var MAX_INCOMING_FRAME = 32 * 1024 * 1024;

  class WSClient {
    constructor(port, host, handlers) {
      this.port = port;
      this.host = host || "127.0.0.1";
      this.handlers = handlers || {};
      this.socket = null;
      this.buffer = Buffer.alloc(0);
      this.headerBuffer = Buffer.alloc(0);
      this.handshakeDone = false;
      this.fragments = [];
      this.fragmentOpcode = 0;
      this.closed = false;
      this.errorNotified = false;
      this.closeNotified = false;
    }
    connect() {
      const key = crypto.randomBytes(16).toString("base64");
      this.socket = net.createConnection({ port: this.port, host: this.host });
      this.socket.setNoDelay(true);
      this.socket.on("connect", () => {
        const req = `GET / HTTP/1.1\r
` + `Host: ${this.host}:${this.port}\r
` + `Upgrade: websocket\r
` + `Connection: Upgrade\r
` + `Sec-WebSocket-Key: ${key}\r
` + `Sec-WebSocket-Version: 13\r
\r
`;
        this.socket.write(req);
      });
      this.socket.on("data", (chunk) => this._onData(chunk));
      this.socket.on("error", (err) => {
        if (!this.errorNotified) {
          this.errorNotified = true;
          if (this.handlers.onError)
            this.handlers.onError(err);
        }
        this.close();
      });
      this.socket.on("close", () => this.close());
    }
    _onData(chunk) {
      if (!this.handshakeDone) {
        this.headerBuffer = Buffer.concat([this.headerBuffer, chunk]);
        const end = this.headerBuffer.indexOf(`\r
\r
`);
        if (end < 0) {
          if (this.headerBuffer.length > 65536)
            this._fail(new Error("WebSocket handshake is too large"));
          return;
        }
        const header = this.headerBuffer.subarray(0, end).toString("latin1");
        const rest = this.headerBuffer.subarray(end + 4);
        this.headerBuffer = Buffer.alloc(0);
        const statusLine = header.split(`\r
`)[0] || "";
        if (!/^HTTP\/1\.1 101\b/.test(statusLine)) {
          this._fail(new Error("WebSocket upgrade rejected: " + statusLine));
          return;
        }
        this.handshakeDone = true;
        if (this.handlers.onOpen)
          this.handlers.onOpen();
        if (rest.length)
          this._onFrames(rest);
        return;
      }
      this._onFrames(chunk);
    }
    _onFrames(chunk) {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      while (true) {
        const buf = this.buffer;
        if (buf.length < 2)
          return;
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = (b0 & 128) !== 0;
        const opcode = b0 & 15;
        const masked = (b1 & 128) !== 0;
        let len = b1 & 127;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4)
            return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10)
            return;
          const high = buf.readUInt32BE(2);
          const low = buf.readUInt32BE(6);
          if (high !== 0) {
            this._fail(new Error("WebSocket frame is too large"));
            return;
          }
          len = low;
          offset = 10;
        }
        let mask = null;
        if (masked) {
          if (buf.length < offset + 4)
            return;
          mask = buf.subarray(offset, offset + 4);
          offset += 4;
        }
        if (len > MAX_INCOMING_FRAME) {
          this._fail(new Error("WebSocket frame is too large"));
          return;
        }
        if (buf.length < offset + len)
          return;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        if (mask)
          for (let i = 0;i < payload.length; i++)
            payload[i] ^= mask[i & 3];
        this.buffer = buf.subarray(offset + len);
        this._handleFrame(fin, opcode, payload);
      }
    }
    _handleFrame(fin, opcode, payload) {
      if (opcode === 8) {
        try {
          this._sendFrame(Buffer.alloc(0), 8);
        } catch (_) {}
        this.close();
        return;
      }
      if (opcode === 9) {
        try {
          this._sendFrame(payload, 10);
        } catch (_) {}
        return;
      }
      if (opcode === 10)
        return;
      if (opcode === 1 || opcode === 2) {
        this.fragmentOpcode = opcode;
        this.fragments = [];
        if (fin)
          this._deliver(opcode, payload);
        else
          this.fragments.push(payload);
        return;
      }
      if (opcode === 0) {
        if (!this.fragmentOpcode)
          return;
        this.fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragments);
          const op = this.fragmentOpcode;
          this.fragments = [];
          this.fragmentOpcode = 0;
          this._deliver(op, full);
        }
      }
    }
    _deliver(opcode, payload) {
      if (opcode !== 1)
        return;
      if (this.handlers.onMessage)
        this.handlers.onMessage(payload.toString("utf8"));
    }
    _fail(err) {
      if (!this.errorNotified) {
        this.errorNotified = true;
        if (this.handlers.onError)
          this.handlers.onError(err);
      }
      this.close();
    }
    _sendFrame(payload, opcode) {
      if (!this.socket || this.socket.destroyed)
        throw new Error("WebSocket is closed");
      const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
      const len = data.length;
      let header;
      if (len < 126) {
        header = Buffer.alloc(2);
        header[1] = 128 | len;
      } else if (len <= 65535) {
        header = Buffer.alloc(4);
        header[1] = 128 | 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[1] = 128 | 127;
        header.writeUInt32BE(0, 2);
        header.writeUInt32BE(len, 6);
      }
      header[0] = 128 | opcode & 15;
      const mask = crypto.randomBytes(4);
      const masked = Buffer.allocUnsafe(len);
      for (let i = 0;i < len; i++)
        masked[i] = data[i] ^ mask[i & 3];
      this.socket.write(Buffer.concat([header, mask, masked]));
    }
    send(text) {
      if (this.closed)
        return false;
      try {
        this._sendFrame(Buffer.from(String(text), "utf8"), 1);
        return true;
      } catch (_) {
        return false;
      }
    }
    close() {
      if (this.closeNotified)
        return;
      this.closeNotified = true;
      this.closed = true;
      if (this.socket) {
        const sock = this.socket;
        try {
          sock.end();
        } catch (_) {}
        const timer = setTimeout(() => {
          try {
            sock.destroy();
          } catch (_) {}
        }, 200);
        if (timer.unref)
          timer.unref();
        sock.once("close", () => clearTimeout(timer));
      }
      if (this.handlers.onClose)
        this.handlers.onClose();
    }
    closeAfterFlush(timeoutMs, cb) {
      if (this.closeNotified) {
        if (cb)
          cb();
        return;
      }
      const sock = this.socket;
      this.closed = true;
      let done = false;
      const finish = () => {
        if (done)
          return;
        done = true;
        clearTimeout(timer);
        try {
          this.close();
        } catch (_) {}
        if (cb)
          cb();
      };
      if (!sock || sock.destroyed) {
        finish();
        return;
      }
      const timer = setTimeout(() => {
        try {
          sock.destroy();
        } catch (_) {}
        finish();
      }, Math.max(10, timeoutMs || 250));
      if (timer.unref)
        timer.unref();
      sock.once("close", finish);
      try {
        sock.end();
      } catch (_) {
        finish();
      }
    }
  }
  module2.exports = { WSClient };
});

// src/plugin/fps-engine.js
var require_fps_engine = __commonJS(function(exports2, module2) {
  var VERSION = "1.1.0";
  var PLUGIN_ID = "com.freebuff.streamdock.fpsmonitor";
  var ACTION_UUID = "com.freebuff.streamdock.fpsmonitor.fps";
  var SPANS = Object.freeze([15, 30, 60]);
  var STYLES = Object.freeze(["area", "line", "bars"]);
  var SCALE_VALUES = Object.freeze(["auto", "60", "90", "120", "144", "165", "240", "360"]);
  var THEMES = Object.freeze({
    mint: { accent: "#3ddc97" },
    cyan: { accent: "#38bdf8" },
    amber: { accent: "#fbbf24" },
    violet: { accent: "#a78bfa" },
    rose: { accent: "#fb7185" },
    white: { accent: "#f1f5f9" }
  });
  var WARN_COLOR = "#ff5a5a";
  var MAX_SAMPLES = 60;
  var FRAME_TTL_MS = 2000;
  var WINDOW_MS = 1000;
  var LOW_WINDOW_MS = 1e4;
  var DEFAULT_SETTINGS = Object.freeze({
    source: "auto",
    process: "",
    span: 30,
    scale: "auto",
    style: "area",
    theme: "mint",
    lowFps: 30,
    presentmonPath: ""
  });
  var SYSTEM_EXCLUDES = new Set([
    "dwm.exe",
    "explorer.exe",
    "presentmon.exe",
    "stream controller.exe",
    "streamdock.exe",
    "soomfon.exe",
    "powershell.exe",
    "pwsh.exe",
    "searchhost.exe",
    "textinputhost.exe",
    "startmenuexperiencehost.exe",
    "shellexperiencehost.exe",
    "applicationframehost.exe",
    "systemsettings.exe",
    "taskmgr.exe",
    "gamebar.exe",
    "gamebarftserver.exe",
    "nvidia overlay.exe",
    "nvidia share.exe",
    "amdow.exe",
    "radeonsoftware.exe",
    "wallpaper32.exe",
    "wallpaper64.exe",
    "livelywpf.exe",
    "obs64.exe",
    "obs32.exe",
    "streamlabs obs.exe",
    "msedgewebview2.exe",
    "searchapp.exe",
    "lockapp.exe",
    "peopleexperiencehost.exe",
    "cefviewwing.exe",
    "steamwebhelper.exe",
    "robloxcrashhandler.exe",
    "crashpad_handler.exe",
    "werfault.exe",
    "gameoverlayui.exe",
    "searchui.exe",
    "webviewhost.exe",
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "opera.exe",
    "opera_gx.exe",
    "brave.exe",
    "vivaldi.exe",
    "yandex.exe",
    "arc.exe"
  ]);
  function basename(name) {
    const s = String(name === undefined || name === null ? "" : name).replace(/^"|"$/g, "");
    const parts = s.split(/[\\/]/);
    const base = parts[parts.length - 1] || "";
    return base.trim();
  }
  function canonicalApp(name) {
    let base = basename(name).toLowerCase();
    if (base && !base.endsWith(".exe") && !base.includes("."))
      base += ".exe";
    return base;
  }
  function isExcluded(name) {
    return SYSTEM_EXCLUDES.has(canonicalApp(name));
  }
  function normalizeProcess(value) {
    let s = String(value === undefined || value === null ? "" : value).trim().replace(/^"|"$/g, "");
    s = basename(s);
    if (s.length > 80)
      s = s.slice(0, 80);
    return s;
  }
  function normalizeSettings(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    const out = { ...DEFAULT_SETTINGS };
    out.source = ["auto", "builtin", "rtss", "presentmon"].includes(s.source) ? s.source : "auto";
    out.process = normalizeProcess(s.process);
    out.span = SPANS.includes(Number(s.span)) ? Number(s.span) : 30;
    const scale = String(s.scale === undefined || s.scale === null ? "auto" : s.scale);
    out.scale = SCALE_VALUES.includes(scale) ? scale : "auto";
    out.style = STYLES.includes(s.style) ? s.style : "area";
    out.theme = THEMES[s.theme] ? s.theme : "mint";
    const low = Number(s.lowFps);
    out.lowFps = Number.isFinite(low) && low >= 0 ? Math.max(0, Math.min(240, Math.round(low))) : 30;
    out.presentmonPath = String(s.presentmonPath === undefined || s.presentmonPath === null ? "" : s.presentmonPath).trim().replace(/^"|"$/g, "").slice(0, 400);
    return out;
  }
  function round1(n) {
    return Math.round(n * 10) / 10;
  }
  function decodeProcessOutput(buf) {
    if (!buf || !buf.length)
      return "";
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), "utf8");
    let zeros = 0;
    const sample = Math.min(b.length, 400);
    for (let i = 1;i < sample; i += 2)
      if (b[i] === 0)
        zeros++;
    if (sample >= 4 && zeros >= sample / 4) {
      return b.toString("utf16le").replace(/\u0000/g, "");
    }
    return b.toString("utf8").replace(/\u0000/g, "");
  }
  function looksLikeAdminError(text) {
    const t = String(text || "").toLowerCase();
    return /elevat|administrat|access is denied|access denied|performance log users|failed to start trace session/.test(t);
  }
  function looksLikeMissingFileError(text) {
    const t = String(text || "").toLowerCase();
    return /enoent|cannot find the file|cannot find module|no such file|not recognized/.test(t);
  }
  function splitCsvLine(line) {
    const out = [];
    let cur = "";
    let quoted = false;
    for (let i = 0;i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            cur += '"';
            i++;
          } else
            quoted = false;
        } else
          cur += ch;
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ",") {
        out.push(cur);
        cur = "";
      } else
        cur += ch;
    }
    out.push(cur);
    return out;
  }
  function parseHeader(line) {
    const cols = splitCsvLine(String(line || "").replace(/^\uFEFF/, "").trim());
    const index = (names) => {
      for (let i = 0;i < names.length; i++) {
        const at = cols.findIndex((c) => c.trim().toLowerCase() === names[i]);
        if (at >= 0)
          return at;
      }
      return -1;
    };
    const appAt = index(["application", "processname", "process name"]);
    const pidAt = index(["processid", "process id", "pid"]);
    const frameMsAt = index(["msbetweenpresents", "ms between presents", "msbetweendisplaychange", "ms between display change"]);
    if (appAt < 0 || pidAt < 0 || frameMsAt < 0)
      return null;
    return { appAt, pidAt, frameMsAt };
  }
  function parseFrameRow(header, line) {
    if (!header)
      return null;
    const cols = splitCsvLine(String(line || "").trim());
    if (cols.length <= Math.max(header.appAt, header.pidAt, header.frameMsAt))
      return null;
    const app = cols[header.appAt].trim();
    const pid = Number.parseInt(cols[header.pidAt], 10);
    const frameMs = Number.parseFloat(cols[header.frameMsAt]);
    if (!app || !Number.isFinite(pid))
      return null;
    return { app, pid, frameMs: Number.isFinite(frameMs) && frameMs > 0 ? frameMs : 0 };
  }

  class FpsEngine {
    constructor(options = {}) {
      this.now = options.now || (() => Date.now());
      this.procs = new Map;
      this.history = [];
      this.lastSampleAt = 0;
      this.current = null;
      this.lastSelectedKey = "";
    }
    reset() {
      this.procs.clear();
      this.current = null;
      this.lastSelectedKey = "";
      this.lastSampleAt = 0;
    }
    _key(name, pid) {
      return canonicalApp(name) + "|" + pid;
    }
    addFrame(name, pid, t, frameMs) {
      const app = canonicalApp(name);
      if (!app || !Number.isFinite(pid))
        return;
      const at = Number.isFinite(t) ? t : this.now();
      const key = this._key(app, pid);
      let p = this.procs.get(key);
      if (!p) {
        p = { name: app, pid, frames: [], fts: [], firstSeen: at, lastSeen: at };
        this.procs.set(key, p);
      }
      p.frames.push(at);
      p.lastSeen = at;
      if (frameMs > 0 && frameMs < 1e4)
        p.fts.push({ t: at, ms: frameMs });
      if (p.frames.length > 2400)
        p.frames.splice(0, p.frames.length - 2400);
      if (p.fts.length > 2400)
        p.fts.splice(0, p.fts.length - 2400);
      const cutoff = at - FRAME_TTL_MS;
      while (p.frames.length && p.frames[0] < cutoff)
        p.frames.shift();
      const lowCutoff = at - LOW_WINDOW_MS;
      while (p.fts.length && p.fts[0].t < lowCutoff)
        p.fts.shift();
    }
    prune(t) {
      const cutoff = t - FRAME_TTL_MS * 2.5;
      for (const [key, p] of this.procs) {
        if (p.lastSeen < cutoff)
          this.procs.delete(key);
      }
    }
    static low1FromFrameTimes(fts) {
      if (!fts.length)
        return null;
      const ms = fts.map((f) => f.ms).sort((a, b) => a - b);
      const idx = Math.min(ms.length - 1, Math.max(0, Math.floor(ms.length * 0.99)));
      const worst = ms[idx];
      if (!(worst > 0))
        return null;
      return 1000 / worst;
    }
    listApps(t) {
      this.prune(t);
      const apps = [];
      for (const p of this.procs.values()) {
        const recent = p.frames.filter((x) => x > t - WINDOW_MS);
        if (!recent.length)
          continue;
        const elapsed = Math.min(WINDOW_MS, Math.max(1, t - p.firstSeen));
        const fps = recent.length * 1000 / Math.max(elapsed, 250);
        const winFts = p.fts.filter((f) => f.t > t - WINDOW_MS);
        const frameTimeMs = winFts.length ? winFts.reduce((s, f) => s + f.ms, 0) / winFts.length : fps > 0 ? 1000 / fps : 0;
        apps.push({
          name: p.name,
          pid: p.pid,
          fps,
          frameTimeMs,
          low1: FpsEngine.low1FromFrameTimes(p.fts),
          lastSeen: p.lastSeen
        });
      }
      return apps;
    }
    select(apps, processFilter, t) {
      const filter = canonicalApp(processFilter || "");
      const list = (Array.isArray(apps) ? apps : []).filter((a) => {
        if (!a || !(a.fps > 0) || !Number.isFinite(a.fps))
          return false;
        if (t - (a.lastSeen || t) > FRAME_TTL_MS + 500)
          return false;
        const name = canonicalApp(a.name);
        if (filter)
          return name === filter;
        return !SYSTEM_EXCLUDES.has(name);
      }).sort((a, b) => b.fps - a.fps);
      if (!list.length) {
        this.current = null;
        this.lastSelectedKey = "";
        return null;
      }
      let chosen = list[0];
      if (this.lastSelectedKey) {
        const prev = list.find((a) => this._key(a.name, a.pid) === this.lastSelectedKey);
        if (prev && prev.fps >= chosen.fps * 0.9)
          chosen = prev;
      }
      this.lastSelectedKey = this._key(chosen.name, chosen.pid);
      this.current = {
        name: canonicalApp(chosen.name),
        pid: chosen.pid,
        fps: chosen.fps,
        frameTimeMs: chosen.frameTimeMs || (chosen.fps > 0 ? 1000 / chosen.fps : 0),
        low1: chosen.low1 === undefined ? null : chosen.low1,
        lastSeen: chosen.lastSeen || t
      };
      return this.current;
    }
    recordSample(fps, t) {
      const at = Number.isFinite(t) ? t : this.now();
      if (this.lastSampleAt && at - this.lastSampleAt < 1000)
        return false;
      const value = Number.isFinite(fps) && fps > 0 ? round1(fps) : 0;
      this.history.push({ t: at, fps: value });
      if (this.history.length > MAX_SAMPLES)
        this.history.splice(0, this.history.length - MAX_SAMPLES);
      this.lastSampleAt = at;
      return true;
    }
    series(span) {
      const n = SPANS.includes(Number(span)) ? Number(span) : 30;
      const out = new Array(n).fill(null);
      if (!this.history.length)
        return out;
      const newest = this.history[this.history.length - 1].t;
      for (let i = 0;i < n; i++) {
        const target = newest - (n - 1 - i) * 1000;
        let best = null;
        let bestDiff = Infinity;
        for (const s of this.history) {
          const d = Math.abs(s.t - target);
          if (d < bestDiff) {
            bestDiff = d;
            best = s;
          }
        }
        if (best && bestDiff <= 550)
          out[i] = best.fps;
      }
      return out;
    }
  }
  function niceScale(maxFps) {
    const target = Math.max(60, (Number(maxFps) || 0) * 1.12);
    const nice = [60, 90, 120, 144, 165, 180, 240, 300, 360, 480, 600, 720, 900, 1000, 1200];
    for (const v of nice)
      if (v >= target)
        return v;
    return Math.ceil(target / 120) * 120;
  }
  function resolveScale(scaleSetting, samples) {
    const s = String(scaleSetting === undefined || scaleSetting === null ? "auto" : scaleSetting);
    if (s !== "auto") {
      const fixed = Number(s);
      if (Number.isFinite(fixed) && fixed > 0)
        return Math.max(10, fixed);
    }
    let max = 0;
    for (const v of samples || [])
      if (Number.isFinite(v) && v > max)
        max = v;
    return niceScale(max);
  }
  function pickAccent(settings, fps, active) {
    if (active && Number.isFinite(fps) && settings.lowFps > 0 && fps < settings.lowFps)
      return WARN_COLOR;
    const theme = THEMES[settings.theme] || THEMES.mint;
    return theme.accent;
  }
  function formatFps(fps) {
    if (!Number.isFinite(fps) || fps <= 0)
      return "—";
    if (fps >= 1000)
      return "999+";
    return String(Math.round(fps));
  }
  function formatProcess(name, maxLen = 17) {
    const base = basename(name) || "";
    if (base.length <= maxLen)
      return base;
    return base.slice(0, Math.max(1, maxLen - 1)) + "…";
  }
  module2.exports = {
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
    formatProcess
  };
});

// src/plugin/render.js
var require_render = __commonJS(function(exports2, module2) {
  var { THEMES, pickAccent, formatFps, formatProcess, resolveScale } = require_fps_engine();
  var BG = "#0b1220";
  var BORDER = "#1e293b";
  var MUTED = "#64748b";
  var LABEL = "#94a3b8";
  function escapeXml(s) {
    return String(s === undefined || s === null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }
  function svgDataUrl(svg) {
    return "data:image/svg+xml;charset=utf8," + encodeURIComponent(svg);
  }
  function r1(n) {
    return Math.round(n * 10) / 10;
  }
  function renderSvg(data) {
    const settings = data.settings || {};
    const width = Math.max(48, Math.min(512, Math.round(Number(data.width) || 144)));
    const height = Math.max(48, Math.min(512, Math.round(Number(data.height) || 144)));
    const state = data.state || "waiting";
    const active = state === "ok" && Number.isFinite(data.fps) && data.fps > 0;
    const accent = active ? pickAccent(settings, data.fps, true) : settings.theme ? (THEMES[settings.theme] || THEMES.mint).accent : THEMES.mint.accent;
    const dimAccent = active ? accent : "#475569";
    const samples = Array.isArray(data.samples) ? data.samples : [];
    const span = Number(settings.span) || 30;
    const style = settings.style || "area";
    const scale = resolveScale(settings.scale, samples);
    const title = data.title || formatFps(active ? data.fps : 0);
    const processName = data.processName ? formatProcess(data.processName, 18) : "";
    const gx0 = 12, gx1 = 132, gy0 = 93, gy1 = 128;
    const gw = gx1 - gx0, gh = gy1 - gy0;
    const n = Math.max(2, samples.length);
    const xAt = (i) => gx0 + (n <= 1 ? gw : i / (n - 1) * gw);
    const yAt = (v) => gy1 - Math.max(0, Math.min(1, v / scale)) * gh;
    let graph = "";
    graph += `<line x1="${gx0}" y1="${gy1}" x2="${gx1}" y2="${gy1}" stroke="#1e293b" stroke-width="1"/>`;
    graph += `<line x1="${gx0}" y1="${gy0}" x2="${gx1}" y2="${gy0}" stroke="#162033" stroke-width="1"/>`;
    const pts = [];
    for (let i = 0;i < samples.length; i++) {
      const v = samples[i];
      if (v === null || !Number.isFinite(v))
        continue;
      pts.push({ i, x: xAt(i), y: yAt(v), v });
    }
    if (style === "bars") {
      const barW = Math.max(1.4, gw / n - 1.2);
      for (const p of pts) {
        const h = Math.max(0.8, gy1 - p.y);
        graph += `<rect x="${r1(p.x - barW / 2)}" y="${r1(gy1 - h)}" width="${r1(barW)}" height="${r1(h)}" fill="${dimAccent}" fill-opacity="${active ? "0.8" : "0.35"}"/>`;
      }
    } else if (pts.length) {
      if (pts.length === 1) {
        graph += `<circle cx="${r1(pts[0].x)}" cy="${r1(pts[0].y)}" r="2" fill="${dimAccent}"/>`;
      } else {
        const runs = [];
        let run = [];
        for (let i = 0;i < samples.length; i++) {
          const v = samples[i];
          if (v === null || !Number.isFinite(v)) {
            if (run.length) {
              runs.push(run);
              run = [];
            }
            continue;
          }
          run.push({ i, x: xAt(i), y: yAt(v) });
        }
        if (run.length)
          runs.push(run);
        for (const r of runs) {
          const linePts = r.map((p) => `${r1(p.x)},${r1(p.y)}`).join(" ");
          if (style === "area" && r.length > 1) {
            const area = `M ${r1(r[0].x)} ${gy1} L ` + r.map((p) => `${r1(p.x)} ${r1(p.y)}`).join(" L ") + ` L ${r1(r[r.length - 1].x)} ${gy1} Z`;
            graph += `<path d="${area}" fill="${dimAccent}" fill-opacity="${active ? "0.22" : "0.3"}" stroke="none"/>`;
          }
          if (r.length > 1) {
            graph += `<polyline points="${linePts}" fill="none" stroke="${dimAccent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
          } else {
            graph += `<circle cx="${r1(r[0].x)}" cy="${r1(r[0].y)}" r="1.8" fill="${dimAccent}"/>`;
          }
        }
      }
    }
    const scaleLabel = scale >= 1000 ? "1k" : String(scale);
    graph += `<text x="${gx1}" y="${gy0 - 4}" font-family="Segoe UI, Arial, sans-serif" font-size="8" fill="#475569" text-anchor="end">${scaleLabel}</text>`;
    let mainText = title;
    let subText = processName;
    let smallNote = "";
    const bigSize = mainText.length >= 4 ? 38 : mainText.length === 3 ? 46 : 52;
    if (!active) {
      if (state === "waiting") {
        mainText = "—";
        subText = "Waiting for game";
      } else if (state === "starting") {
        mainText = "…";
        subText = "Starting capture";
      } else if (state === "needs_admin") {
        mainText = "ADMIN";
        subText = "Run app as admin";
      } else if (state === "no_presentmon") {
        mainText = "NO PM";
        subText = "PresentMon missing";
      } else if (state === "rtss_not_running") {
        mainText = "RTSS";
        subText = "RTSS not running";
      } else if (state === "error") {
        mainText = "ERROR";
        subText = "Capture failed";
      } else {
        mainText = "—";
        subText = "Starting";
      }
    }
    const mainSize = mainText.length >= 5 ? 30 : mainText.length === 4 ? 36 : mainText.length === 3 ? 44 : 52;
    const mainColor = active ? accent : state === "needs_admin" || state === "error" ? "#f87171" : "#cbd5e1";
    const yMain = active ? 60 : 58;
    let svg = "";
    svg += `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 144 144">`;
    svg += `<rect x="0" y="0" width="144" height="144" rx="16" fill="${BG}"/>`;
    svg += `<rect x="1" y="1" width="142" height="142" rx="15" fill="none" stroke="${BORDER}" stroke-width="2"/>`;
    svg += `<rect x="12" y="9" width="26" height="3" rx="1.5" fill="${dimAccent}"/>`;
    svg += `<text x="12" y="26" font-family="Segoe UI, Arial, sans-serif" font-size="10" font-weight="bold" fill="${LABEL}">FPS</text>`;
    const topRight = data.sourceLabel ? String(data.sourceLabel).toUpperCase() : span + "S";
    svg += `<text x="132" y="26" font-family="Segoe UI, Arial, sans-serif" font-size="8" fill="${MUTED}" text-anchor="end">${escapeXml(topRight)}</text>`;
    svg += `<text x="12" y="${yMain}" font-family="Segoe UI, Arial, sans-serif" font-size="${mainSize}" font-weight="bold" fill="${mainColor}">${escapeXml(mainText)}</text>`;
    if (active && processName) {
      svg += `<text x="12" y="80" font-family="Segoe UI, Arial, sans-serif" font-size="9" fill="${LABEL}">${escapeXml(processName)}</text>`;
    } else if (subText) {
      svg += `<text x="12" y="80" font-family="Segoe UI, Arial, sans-serif" font-size="9" fill="${state === "ok" ? LABEL : "#7c8aa0"}">${escapeXml(subText)}</text>`;
    }
    svg += graph;
    svg += `</svg>`;
    return svg;
  }
  function renderKey(data) {
    return svgDataUrl(renderSvg(data));
  }
  module2.exports = { renderSvg, renderKey, svgDataUrl, escapeXml };
});

// src/plugin/presentmon.js
var require_presentmon = __commonJS(function(exports2, module2) {
  var fs = require("fs");
  var path = require("path");
  var { spawn } = require("child_process");
  var {
    parseHeader,
    parseFrameRow,
    decodeProcessOutput,
    looksLikeAdminError,
    looksLikeMissingFileError
  } = require_fps_engine();
  var SESSION_NAME = "FreebuffFpsMonitor";
  var PM_ARGS = Object.freeze([
    "--output_stdout",
    "--no_console_stats",
    "--v1_metrics",
    "--session_name",
    SESSION_NAME,
    "--stop_existing_session"
  ]);
  function isFile(p) {
    try {
      return !!p && fs.existsSync(p) && fs.statSync(p).isFile();
    } catch (_) {
      return false;
    }
  }
  function findPresentMonInDir(dir, depth = 0) {
    if (!dir || depth > 3)
      return null;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return null;
    }
    for (const e of entries) {
      if (e.isFile() && /^presentmon.*\.exe$/i.test(e.name))
        return path.join(dir, e.name);
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        const found = findPresentMonInDir(path.join(dir, e.name), depth + 1);
        if (found)
          return found;
      }
    }
    return null;
  }
  function findPresentMon({ pluginRoot, customPath, env = process.env }) {
    if (env.FPSMON_FAKE_PRESENTMON)
      return env.FPSMON_FAKE_PRESENTMON;
    if (customPath && isFile(customPath))
      return customPath;
    if (env.FPSMON_PRESENTMON_PATH && isFile(env.FPSMON_PRESENTMON_PATH))
      return env.FPSMON_PRESENTMON_PATH;
    const bundled = path.join(pluginRoot, "bin", "PresentMon.exe");
    if (isFile(bundled))
      return bundled;
    const pf = env.ProgramFiles || "C:\\Program Files";
    const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = env.LOCALAPPDATA || "";
    const direct = [
      path.join(pf, "Intel", "PresentMon", "PresentMonConsoleApplication", "PresentMon.exe"),
      path.join(pf, "Intel", "PresentMon", "PresentMon.exe"),
      local ? path.join(local, "Programs", "Intel", "PresentMon", "PresentMon.exe") : "",
      path.join(pf86, "Intel", "PresentMon", "PresentMon.exe")
    ];
    for (const p of direct)
      if (isFile(p))
        return p;
    for (const base of [path.join(pf, "Intel", "PresentMon"), local ? path.join(local, "Programs", "Intel", "PresentMon") : ""]) {
      const found = findPresentMonInDir(base);
      if (found && !/GUI|capture|service/i.test(path.basename(found)))
        return found;
    }
    const pathVar = env.PATH || env.Path || "";
    for (const dir of pathVar.split(path.delimiter)) {
      if (!dir)
        continue;
      for (const name of ["PresentMon.exe", "PresentMon-2.6.1-x64.exe"]) {
        const full = path.join(dir, name);
        if (isFile(full))
          return full;
      }
    }
    return null;
  }

  class PresentMonRunner {
    constructor(options = {}) {
      this.command = options.command;
      this.args = options.args || [...PM_ARGS];
      this.onFrame = options.onFrame || (() => {});
      this.onState = options.onState || (() => {});
      this.onLog = options.onLog || (() => {});
      this.child = null;
      this.stopped = false;
      this.header = null;
      this.outBuf = "";
      this.errChunks = [];
      this.errLen = 0;
      this.sawHeader = false;
    }
    start() {
      this.stopped = false;
      this.onState("starting", "");
      let child;
      try {
        child = spawn(this.command, this.args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch (err) {
        this.onState(looksLikeMissingFileError(err.message || "") ? "no_presentmon" : "error", err.message || "");
        return;
      }
      this.child = child;
      child.stdout.on("data", (chunk) => this._onStdout(chunk));
      child.stderr.on("data", (chunk) => this._onStderr(chunk));
      child.on("error", (err) => {
        if (this.stopped || this.child !== child)
          return;
        this.child = null;
        const missing = err && err.code === "ENOENT";
        this.onState(missing ? "no_presentmon" : "error", err && err.message || "");
      });
      child.on("close", (code) => {
        if (this.child !== child)
          return;
        this.child = null;
        if (this.stopped)
          return;
        const text = decodeProcessOutput(Buffer.concat(this.errChunks)).trim();
        const detail = text ? text.split(/\r?\n/).filter(Boolean).slice(-2).join(" ") : "";
        if (detail)
          this.onLog("PresentMon stderr: " + detail);
        if (looksLikeAdminError(text) || code === 6 || code === 5) {
          this.onState("needs_admin", detail);
        } else if (looksLikeMissingFileError(text)) {
          this.onState("no_presentmon", detail);
        } else {
          this.onState("error", (code !== null && code !== undefined ? "exit code " + code + ": " : "") + detail);
        }
      });
    }
    _onStdout(chunk) {
      this.outBuf += chunk.toString("utf8");
      if (this.outBuf.length > 1024 * 1024)
        this.outBuf = this.outBuf.slice(-65536);
      let nl;
      while ((nl = this.outBuf.indexOf(`
`)) >= 0) {
        const line = this.outBuf.slice(0, nl).replace(/\r$/, "");
        this.outBuf = this.outBuf.slice(nl + 1);
        if (line)
          this._onLine(line);
      }
    }
    _onLine(line) {
      const trimmed = line.replace(/^\uFEFF/, "").trim();
      if (!trimmed)
        return;
      if (/^application\s*,/i.test(trimmed)) {
        const header = parseHeader(trimmed);
        if (header) {
          this.header = header;
          this.sawHeader = true;
          this.onState("ok", "");
        }
        return;
      }
      if (!this.header)
        return;
      const row = parseFrameRow(this.header, trimmed);
      if (!row)
        return;
      try {
        this.onFrame(row);
      } catch (err) {
        this.onLog("Frame handler error: " + (err && err.message));
      }
    }
    _onStderr(chunk) {
      if (this.errLen > 32768)
        return;
      this.errChunks.push(chunk);
      this.errLen += chunk.length;
    }
    stop() {
      this.stopped = true;
      const child = this.child;
      this.child = null;
      if (!child)
        return;
      try {
        child.kill();
      } catch (_) {}
    }
  }
  module2.exports = { PresentMonRunner, findPresentMon, PM_ARGS, SESSION_NAME };
});

// src/plugin/rtss.js
var require_rtss = __commonJS(function(exports2, module2) {
  var { spawn } = require("child_process");

  class RtssRunner {
    constructor(options = {}) {
      this.scriptPath = options.scriptPath;
      this.testReader = options.testReader || "";
      this.onApps = options.onApps || (() => {});
      this.onStatus = options.onStatus || (() => {});
      this.onLog = options.onLog || (() => {});
      this.child = null;
      this.stopped = false;
      this.buf = "";
    }
    start() {
      this.stopped = false;
      let command;
      let args;
      if (this.testReader) {
        command = process.execPath;
        args = [this.testReader];
      } else {
        const sysRoot = process.env.SystemRoot || "C:\\Windows";
        command = process.env.FPSMON_POWERSHELL || `${sysRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
        args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", this.scriptPath];
      }
      let child;
      try {
        child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch (err) {
        this.onStatus("error", err && err.message || "Could not start the RTSS reader.");
        return;
      }
      this.child = child;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => this._onStdout(chunk));
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        const text = String(chunk || "").trim();
        if (text)
          this.onLog("RTSS reader stderr: " + text.slice(0, 400));
      });
      child.on("error", (err) => {
        if (this.stopped || this.child !== child)
          return;
        this.child = null;
        this.onStatus("error", err && err.message || "Could not start the RTSS reader.");
      });
      child.on("close", () => {
        if (this.child !== child)
          return;
        this.child = null;
        if (this.stopped)
          return;
        this.onStatus("error", "The RTSS reader stopped.");
      });
    }
    _onStdout(chunk) {
      this.buf += chunk;
      if (this.buf.length > 512 * 1024)
        this.buf = this.buf.slice(-65536);
      let nl;
      while ((nl = this.buf.indexOf(`
`)) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line)
          continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (_) {
          continue;
        }
        if (!msg || typeof msg !== "object")
          continue;
        if (msg.type === "status")
          this.onStatus(String(msg.status || "error"), String(msg.message || ""));
        else if (msg.type === "apps")
          this.onApps(Array.isArray(msg.apps) ? msg.apps : [], typeof msg.foreground === "string" ? msg.foreground : "");
      }
    }
    stop() {
      this.stopped = true;
      const child = this.child;
      this.child = null;
      if (!child)
        return;
      try {
        child.kill();
      } catch (_) {}
    }
  }
  module2.exports = { RtssRunner };
});

// src/plugin/builtin.js
var require_builtin = __commonJS(function(exports2, module2) {
  var { spawn } = require("child_process");

  class BuiltinRunner {
    constructor(options = {}) {
      this.command = options.command;
      this.args = options.args || [];
      this.onSample = options.onSample || (() => {});
      this.onStatus = options.onStatus || (() => {});
      this.onLog = options.onLog || (() => {});
      this.child = null;
      this.stopped = false;
      this.buf = "";
    }
    start() {
      this.stopped = false;
      let child;
      try {
        child = spawn(this.command, this.args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch (err) {
        this.onStatus("error", err && err.message || "Could not start the built-in monitor.");
        return;
      }
      this.child = child;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => this._onStdout(chunk));
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        const text = String(chunk || "").trim();
        if (text)
          this.onLog("Built-in monitor stderr: " + text.slice(0, 400));
      });
      child.on("error", (err) => {
        if (this.stopped || this.child !== child)
          return;
        this.child = null;
        this.onStatus("error", err && err.message || "Could not start the built-in monitor.");
      });
      child.on("close", () => {
        if (this.child !== child)
          return;
        this.child = null;
        if (this.stopped)
          return;
        this.onStatus("error", "The built-in monitor stopped.");
      });
    }
    _onStdout(chunk) {
      this.buf += chunk;
      if (this.buf.length > 512 * 1024)
        this.buf = this.buf.slice(-65536);
      let nl;
      while ((nl = this.buf.indexOf(`
`)) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line)
          continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (_) {
          continue;
        }
        if (!msg || typeof msg !== "object")
          continue;
        if (msg.type === "status") {
          this.onStatus(msg.status === "ok" ? "ok" : "error", String(msg.message || ""));
        } else if (msg.type === "sample") {
          const fps = Number(msg.fps);
          const frameTimeMs = Number(msg.frameTimeMs);
          const low1 = msg.low1 === null || msg.low1 === undefined ? null : Number(msg.low1);
          this.onSample({
            fps: Number.isFinite(fps) && fps > 0 ? fps : 0,
            frameTimeMs: Number.isFinite(frameTimeMs) && frameTimeMs > 0 ? frameTimeMs : 0,
            low1: low1 !== null && Number.isFinite(low1) && low1 > 0 ? low1 : null,
            foreground: typeof msg.foreground === "string" ? msg.foreground : ""
          });
        }
      }
    }
    stop() {
      this.stopped = true;
      const child = this.child;
      this.child = null;
      if (!child)
        return;
      try {
        child.kill();
      } catch (_) {}
    }
  }
  module2.exports = { BuiltinRunner };
});

// src/plugin/index.js
var __dirname = "C:\\Users\\rodsi\\.config\\freebuff-desktop\\local-projects\\a280927d-ac92-499b-a0b7-ba93737bd6f2\\fps-monitor\\src\\plugin";
var fs = require("fs");
var path = require("path");
var { WSClient } = require_ws_client();
var E = require_fps_engine();
var { renderSvg, svgDataUrl } = require_render();
var { PresentMonRunner, findPresentMon, PM_ARGS } = require_presentmon();
var { RtssRunner } = require_rtss();
var { BuiltinRunner } = require_builtin();
var VERSION = E.VERSION;
var PLUGIN_ID = E.PLUGIN_ID;
var ACTION_UUID = E.ACTION_UUID;
var TICK_MS = 500;
var PRESENTMON_RELEASES = "https://github.com/GameTechDev/PresentMon/releases";
function findPluginRoot() {
  if (process.env.FPSMON_PLUGIN_ROOT)
    return path.resolve(process.env.FPSMON_PLUGIN_ROOT);
  const script = process.argv[1] ? path.resolve(process.argv[1]) : "";
  if (script) {
    const dir = path.dirname(script);
    if (path.basename(dir).toLowerCase() === "plugin")
      return path.dirname(dir);
    if (fs.existsSync(path.join(dir, "manifest.json")))
      return dir;
    return path.dirname(dir);
  }
  return path.resolve(".");
}
var PLUGIN_ROOT = findPluginRoot();
var LOG_DIR = path.join(PLUGIN_ROOT, "plugin", "log");
var LOG_FILE = path.join(LOG_DIR, "plugin.log");
var RTSS_SCRIPT = path.join(__dirname, "rtss-reader.ps1");
var loggingReady = false;
function initLog() {
  if (loggingReady)
    return;
  loggingReady = true;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) {
      try {
        fs.renameSync(LOG_FILE, LOG_FILE + ".old");
      } catch (_) {}
    }
  } catch (_) {}
}
function log(...args) {
  const line = `[${new Date().toISOString()}] ` + args.map((a) => {
    if (a instanceof Error)
      return a.stack || a.message;
    if (typeof a === "string")
      return a;
    try {
      return JSON.stringify(a);
    } catch (_) {
      return String(a);
    }
  }).join(" ");
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + `
`, "utf8");
  } catch (_) {}
  try {
    console.error(line);
  } catch (_) {}
}
function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length)
    return process.argv[idx + 1];
  const pref = flag + "=";
  const found = process.argv.find((a) => a.startsWith(pref));
  return found ? found.slice(pref.length) : undefined;
}
var PORT = Number(argValue("-port"));
var PLUGIN_UUID = argValue("-pluginUUID") || PLUGIN_ID;
var REGISTER_EVENT = argValue("-registerEvent") || "registerPlugin";
var launchInfo = {};
try {
  launchInfo = JSON.parse(argValue("-info") || "{}");
} catch (_) {
  launchInfo = {};
}
var contexts = new Map;
var engines = new Map;
var piActionContexts = new Set;
var piRequestContexts = new Set;
var piAppearSeen = false;
var piLastContext = "";
var tickTimer = null;
var ws = null;
var pm = {
  runner: null,
  state: "stopped",
  detail: "",
  path: null,
  retryTimer: null,
  failures: 0
};
var rtss = {
  runner: null,
  state: "stopped",
  detail: "",
  readable: false,
  apps: [],
  appsAt: 0,
  foreground: ""
};
var builtin = {
  runner: null,
  state: "stopped",
  detail: "",
  sample: null,
  sampleAt: 0
};
function clampSize(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0)
    return 144;
  return Math.max(48, Math.min(512, Math.round(n)));
}
function anyContext(pred) {
  for (const ctx of contexts.values())
    if (pred(ctx.settings))
      return true;
  return false;
}
function wantedRtss() {
  return contexts.size > 0;
}
function rtssFreshApps(now) {
  if (!rtss.readable || !rtss.appsAt || now - rtss.appsAt > 2500)
    return [];
  return rtss.apps.filter((a) => a && a.fps > 0 && Number.isFinite(a.fps));
}
function foregroundApp() {
  const fg = E.canonicalApp(rtss.foreground || "");
  return fg && !E.isExcluded(fg) ? fg : "";
}
function autoUsesPresentMon() {
  if (rtss.state === "starting" && !rtss.readable)
    return false;
  if (!rtss.readable)
    return true;
  const now = Date.now();
  const usable = rtssFreshApps(now).filter((a) => !E.isExcluded(a.name));
  if (usable.length > 0)
    return false;
  return !!foregroundApp();
}
function wantedPresentMon() {
  if (!contexts.size)
    return false;
  if (anyContext((s) => s.source === "presentmon"))
    return true;
  if (anyContext((s) => s.source === "auto") && autoUsesPresentMon())
    return true;
  return false;
}
function wantedBuiltin() {
  if (!contexts.size)
    return false;
  return anyContext((s) => s.source === "auto" || s.source === "builtin");
}
function autoProvider() {
  if (!autoUsesPresentMon())
    return "rtss";
  return pm.state === "ok" || pm.state === "starting" ? "presentmon" : "builtin";
}
function providerFor(settings) {
  if (settings.source === "presentmon")
    return "presentmon";
  if (settings.source === "rtss")
    return "rtss";
  if (settings.source === "builtin")
    return "builtin";
  return autoProvider();
}
function engineKeyFor(settings) {
  const provider = providerFor(settings);
  const filter = E.canonicalApp(settings.process || "");
  return { provider, filter, key: provider + "|" + filter };
}
function getEngine(provider, filter) {
  const key = provider + "|" + filter;
  let eng = engines.get(key);
  if (!eng) {
    eng = new E.FpsEngine;
    engines.set(key, eng);
  }
  return eng;
}
function syncEngines() {
  const needed = new Set;
  for (const ctx of contexts.values())
    needed.add(engineKeyFor(ctx.settings).key);
  for (const key of [...engines.keys()])
    if (!needed.has(key))
      engines.delete(key);
}
function currentPresentMonPath() {
  let custom = "";
  for (const ctx of contexts.values()) {
    const s = ctx.settings;
    if (s.source === "rtss")
      continue;
    if (s.presentmonPath) {
      custom = s.presentmonPath;
      if (s.source === "presentmon")
        break;
    }
  }
  return custom;
}
function onPresentMonState(runner, state, detail) {
  if (pm.runner !== runner)
    return;
  pm.state = state;
  pm.detail = detail || "";
  if (state === "ok") {
    pm.failures = 0;
    return;
  }
  if (state === "starting")
    return;
  log("PresentMon state:", state, detail || "");
  pm.runner = null;
  if (state === "error")
    schedulePresentMonRetry();
  else if (state === "needs_admin" || state === "no_presentmon") {}
  ensureProviders();
  broadcastStatus();
}
function schedulePresentMonRetry() {
  if (pm.retryTimer)
    return;
  const delay = Math.min(30000, 5000 * Math.pow(2, Math.min(3, pm.failures)));
  pm.failures++;
  pm.retryTimer = setTimeout(() => {
    pm.retryTimer = null;
    if (wantedPresentMon())
      startPresentMon();
  }, delay);
  if (pm.retryTimer.unref)
    pm.retryTimer.unref();
}
function startPresentMon() {
  if (pm.retryTimer) {
    clearTimeout(pm.retryTimer);
    pm.retryTimer = null;
  }
  if (pm.runner) {
    const old = pm.runner;
    pm.runner = null;
    old.stop();
  }
  const exe = findPresentMon({ pluginRoot: PLUGIN_ROOT, customPath: currentPresentMonPath() });
  if (!exe) {
    pm.state = "no_presentmon";
    pm.detail = "PresentMon was not found.";
    pm.path = null;
    log("PresentMon not found");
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
  log("Starting PresentMon:", exe);
  pm.state = "starting";
  pm.detail = "";
  let runner = null;
  runner = new PresentMonRunner({
    command,
    args,
    onFrame(row) {
      const now = Date.now();
      for (const [key, eng] of engines) {
        if (key.startsWith("presentmon|"))
          eng.addFrame(row.app, row.pid, now, row.frameMs);
      }
    },
    onState(state, detail) {
      onPresentMonState(runner, state, detail);
    },
    onLog: log
  });
  pm.runner = runner;
  runner.start();
}
function stopPresentMon() {
  if (pm.retryTimer) {
    clearTimeout(pm.retryTimer);
    pm.retryTimer = null;
  }
  if (pm.runner) {
    const r = pm.runner;
    pm.runner = null;
    r.stop();
  }
  pm.state = "stopped";
  pm.detail = "";
  pm.failures = 0;
}
function resetPresentMonError() {
  if (pm.state === "needs_admin" || pm.state === "no_presentmon" || pm.state === "error") {
    pm.state = "stopped";
    pm.detail = "";
  }
}
function startRtss() {
  rtss.state = "starting";
  rtss.detail = "";
  rtss.readable = false;
  rtss.apps = [];
  rtss.appsAt = 0;
  let runner = null;
  runner = new RtssRunner({
    scriptPath: RTSS_SCRIPT,
    testReader: process.env.FPSMON_RTSS_READER || "",
    onApps(apps, foreground) {
      if (rtss.runner !== runner)
        return;
      rtss.foreground = E.canonicalApp(foreground || "");
      if (rtss.state === "ok" && rtss.readable) {
        rtss.apps = Array.isArray(apps) ? apps : [];
        rtss.appsAt = Date.now();
      }
      ensureProviders();
    },
    onStatus(status, message) {
      if (rtss.runner !== runner)
        return;
      const prevState = rtss.state;
      const wasReadable = rtss.readable;
      rtss.state = status;
      rtss.detail = message || "";
      rtss.readable = status === "ok";
      if (status !== "ok") {
        rtss.apps = [];
        rtss.appsAt = 0;
      }
      if (prevState !== status || wasReadable !== rtss.readable) {
        if (status === "error" || wasReadable !== rtss.readable)
          log("RTSS reader:", status, message || "");
        ensureProviders();
        broadcastStatus();
      }
    },
    onLog: log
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
  rtss.state = "stopped";
  rtss.detail = "";
  rtss.readable = false;
  rtss.apps = [];
  rtss.appsAt = 0;
  rtss.foreground = "";
}
function resetRtssError() {
  if (rtss.state === "error")
    stopRtss();
}
function startBuiltin() {
  const fake = process.env.FPSMON_FAKE_BUILTIN || "";
  const exe = fake || process.env.FPSMON_BUILTIN_PATH || path.join(PLUGIN_ROOT, "bin", "FpsBuiltin.exe");
  if (!fake && !fs.existsSync(exe)) {
    builtin.state = "error";
    builtin.detail = "The built-in monitor file FpsBuiltin.exe is missing. Reinstall the plugin.";
    builtin.sample = null;
    builtin.sampleAt = 0;
    log("Built-in monitor not found:", exe);
    broadcastStatus();
    return;
  }
  const command = fake ? process.execPath : exe;
  const args = fake ? [fake] : [];
  builtin.state = "starting";
  builtin.detail = "";
  builtin.sample = null;
  builtin.sampleAt = 0;
  log("Starting built-in monitor:", exe);
  let runner = null;
  runner = new BuiltinRunner({
    command,
    args,
    onSample(sample) {
      if (builtin.runner !== runner)
        return;
      builtin.sample = sample;
      builtin.sampleAt = Date.now();
    },
    onStatus(status, message) {
      if (builtin.runner !== runner)
        return;
      const next = status === "ok" ? "ok" : "error";
      const prev = builtin.state;
      builtin.state = next;
      builtin.detail = message || "";
      if (prev !== next) {
        log("Built-in monitor:", next, message || "");
        broadcastStatus();
      }
    },
    onLog: log
  });
  builtin.runner = runner;
  runner.start();
}
function stopBuiltin() {
  if (builtin.runner) {
    const r = builtin.runner;
    builtin.runner = null;
    try {
      r.stop();
    } catch (_) {}
  }
  builtin.state = "stopped";
  builtin.detail = "";
  builtin.sample = null;
  builtin.sampleAt = 0;
}
function resetBuiltinError() {
  if (builtin.state !== "error")
    return;
  const r = builtin.runner;
  builtin.runner = null;
  if (r) {
    try {
      r.stop();
    } catch (_) {}
  }
  builtin.state = "stopped";
  builtin.detail = "";
  builtin.sample = null;
  builtin.sampleAt = 0;
}
function ensureProviders(opts = {}) {
  if (!contexts.size) {
    stopRtss();
    stopPresentMon();
    stopBuiltin();
    stopTick();
    return;
  }
  if (wantedRtss()) {
    if (!rtss.runner)
      startRtss();
  } else {
    stopRtss();
  }
  if (opts.retryPresentMon)
    resetPresentMonError();
  if (wantedPresentMon()) {
    if (!pm.runner && pm.state !== "needs_admin" && pm.state !== "no_presentmon" && !pm.retryTimer)
      startPresentMon();
  } else {
    stopPresentMon();
  }
  if (wantedBuiltin()) {
    if (!builtin.runner && builtin.state !== "error")
      startBuiltin();
  } else {
    stopBuiltin();
  }
  ensureTick();
}
function ensureTick() {
  if (!tickTimer)
    tickTimer = setInterval(tick, TICK_MS);
}
function stopTick() {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}
function providerState(provider, settings) {
  if (provider === "builtin") {
    if (builtin.state === "error")
      return { state: "error", detail: builtin.detail };
    if (builtin.state !== "ok")
      return { state: "starting", detail: "" };
    return { state: "ok", detail: "" };
  }
  if (provider === "rtss") {
    if (rtss.state === "error")
      return { state: "error", detail: rtss.detail };
    if (rtss.state === "not_running" || rtss.state === "stopped")
      return { state: "rtss_not_running", detail: rtss.detail };
    if (rtss.state === "starting" || !rtss.readable)
      return { state: "starting", detail: "" };
    return { state: "ok", detail: "" };
  }
  if (pm.state === "ok")
    return { state: "ok", detail: "" };
  if (pm.state === "needs_admin")
    return { state: "needs_admin", detail: pm.detail };
  if (pm.state === "no_presentmon")
    return { state: "no_presentmon", detail: pm.detail };
  if (pm.state === "error")
    return { state: "error", detail: pm.detail };
  return { state: "starting", detail: "" };
}
function stateForContext(ctx) {
  const { provider, filter, key } = engineKeyFor(ctx.settings);
  const eng = getEngine(provider, filter);
  const ps = providerState(provider, ctx.settings);
  let state = ps.state;
  if (state === "ok" && !eng.current)
    state = "waiting";
  return { provider, filter, key, eng, state, detail: ps.detail };
}
function sendSetImage(context, url) {
  if (!ws || ws.closed)
    return;
  ws.send(JSON.stringify({ event: "setImage", context, payload: { target: 0, image: url } }));
}
function renderContext(context, ctx, now) {
  const info = stateForContext(ctx);
  const settings = ctx.settings;
  const active = info.state === "ok" && info.eng.current && info.eng.current.fps > 0;
  const badge = info.provider === "rtss" ? "RTSS" : info.provider === "builtin" ? "BUILTIN" : "PM";
  const data = {
    width: ctx.width,
    height: ctx.height,
    state: info.state,
    fps: active ? info.eng.current.fps : 0,
    processName: active ? info.eng.current.name : "",
    samples: info.eng.series(settings.span),
    settings,
    sourceLabel: active ? badge : ""
  };
  const url = svgDataUrl(renderSvg(data));
  if (ctx.lastImage !== url) {
    ctx.lastImage = url;
    sendSetImage(context, url);
  }
}
function tick() {
  if (!contexts.size) {
    stopTick();
    return;
  }
  const now = Date.now();
  for (const ctx of contexts.values()) {
    const { provider, filter } = engineKeyFor(ctx.settings);
    const eng = getEngine(provider, filter);
    const explicit = E.canonicalApp(ctx.settings.process || "");
    const preferred = explicit || foregroundApp();
    let apps;
    if (provider === "rtss") {
      apps = rtssFreshApps(now).map((a) => ({
        name: a.name,
        pid: a.pid,
        fps: a.fps,
        frameTimeMs: a.frameTimeMs || 1000 / a.fps,
        low1: null,
        lastSeen: now
      }));
    } else if (provider === "builtin") {
      apps = [];
      const s = builtin.sample;
      const fresh = builtin.state === "ok" && s && builtin.sampleAt && now - builtin.sampleAt <= 2500;
      if (fresh && s.fps > 0) {
        const name = E.canonicalApp(s.foreground || "");
        if (name) {
          apps = [{
            name,
            pid: 0,
            fps: s.fps,
            frameTimeMs: s.frameTimeMs || 1000 / s.fps,
            low1: s.low1 === undefined ? null : s.low1,
            lastSeen: now
          }];
        }
      }
    } else {
      apps = eng.listApps(now);
    }
    let picked = eng.select(apps, preferred, now);
    if (!picked && !explicit && preferred)
      picked = eng.select(apps, "", now);
    eng.recordSample(picked ? picked.fps : 0, now);
  }
  for (const [context, ctx] of contexts)
    renderContext(context, ctx, now);
  broadcastStatus();
}
function buildStatus(context) {
  const now = Date.now();
  const ctx = contexts.get(context);
  if (!ctx) {
    return {
      type: "status",
      version: VERSION,
      keyContext: "",
      state: "stopped",
      detail: "",
      provider: "presentmon",
      sourceLabel: "PresentMon",
      fps: null,
      low1: null,
      frameTimeMs: null,
      process: "",
      history: new Array(60).fill(null),
      settings: E.normalizeSettings({}),
      rtss: { state: rtss.state, readable: rtss.readable, foreground: rtss.foreground || "" },
      builtin: { state: builtin.state },
      presentmon: { state: pm.state, path: pm.path || "", bundled: fs.existsSync(path.join(PLUGIN_ROOT, "bin", "PresentMon.exe")) },
      presentmonReleaseUrl: PRESENTMON_RELEASES
    };
  }
  const info = stateForContext(ctx);
  const eng = info.eng;
  const settings = ctx.settings;
  const active = info.state === "ok" && eng.current && eng.current.fps > 0;
  return {
    type: "status",
    version: VERSION,
    keyContext: context,
    state: info.state,
    detail: info.detail || "",
    provider: info.provider,
    sourceLabel: info.provider === "rtss" ? "RTSS" : info.provider === "builtin" ? "Built-in" : "PresentMon",
    fps: active ? Math.round(eng.current.fps * 10) / 10 : null,
    low1: active && eng.current.low1 ? Math.round(eng.current.low1 * 10) / 10 : null,
    frameTimeMs: active ? Math.round(eng.current.frameTimeMs * 100) / 100 : null,
    process: active ? eng.current.name : "",
    history: eng.series(60),
    settings,
    rtss: { state: rtss.state, readable: rtss.readable, foreground: rtss.foreground || "" },
    builtin: { state: builtin.state, foreground: builtin.sample ? String(builtin.sample.foreground || "") : "" },
    presentmon: { state: pm.state, path: pm.path || "", bundled: fs.existsSync(path.join(PLUGIN_ROOT, "bin", "PresentMon.exe")) },
    presentmonReleaseUrl: PRESENTMON_RELEASES
  };
}
function getPiTargets() {
  if (piActionContexts.size)
    return [...piActionContexts];
  if (piAppearSeen)
    return [];
  return [...piRequestContexts];
}
function broadcastStatus() {
  if (!ws || ws.closed || !piActionContexts.size)
    return;
  for (const c of piActionContexts) {
    const payload = buildStatus(c);
    if (!contexts.has(c))
      continue;
    ws.send(JSON.stringify({ event: "sendToPropertyInspector", action: ACTION_UUID, context: c, payload }));
  }
}
function resolvePiContext(msg, payload) {
  const kc = payload && payload.keyContext;
  if (kc && contexts.has(kc))
    return kc;
  if (piLastContext && contexts.has(piLastContext))
    return piLastContext;
  for (const c of piActionContexts)
    if (contexts.has(c))
      return c;
  if (contexts.size === 1)
    return [...contexts.keys()][0];
  return "";
}
function sendPiReply(msg, ctxContext, payload) {
  if (!ws || ws.closed)
    return;
  const target = ctxContext && contexts.has(ctxContext) ? ctxContext : "";
  const envelope = target && piActionContexts.has(target) ? target : target || msg.context || "";
  if (!envelope)
    return;
  ws.send(JSON.stringify({ event: "sendToPropertyInspector", action: ACTION_UUID, context: envelope, payload: { ...payload, keyContext: target || "" } }));
}
function handlePiMessage(msg) {
  if (typeof msg.context === "string" && msg.context) {
    piRequestContexts.add(msg.context);
    if (piRequestContexts.size > 40)
      piRequestContexts.delete(piRequestContexts.values().next().value);
  }
  const payload = msg.payload && typeof msg.payload === "object" ? msg.payload : {};
  const ctxContext = resolvePiContext(msg, payload);
  const ctx = ctxContext ? contexts.get(ctxContext) : null;
  switch (payload.type) {
    case "getStatus": {
      const status = buildStatus(ctxContext);
      sendPiReply(msg, ctxContext, status);
      if (!piActionContexts.has(ctxContext)) {
        for (const c of getPiTargets()) {
          if (c === msg.context)
            ws.send(JSON.stringify({ event: "sendToPropertyInspector", action: ACTION_UUID, context: c, payload: { ...status, keyContext: ctxContext } }));
        }
      }
      break;
    }
    case "setSettings": {
      if (!ctx)
        return;
      ctx.settings = E.normalizeSettings(payload.settings);
      ws.send(JSON.stringify({ event: "setSettings", context: ctxContext, payload: ctx.settings }));
      syncEngines();
      resetRtssError();
      resetPresentMonError();
      resetBuiltinError();
      ensureProviders();
      renderContext(ctxContext, ctx, Date.now());
      sendPiReply(msg, ctxContext, buildStatus(ctxContext));
      break;
    }
    case "retry": {
      resetPresentMonError();
      resetRtssError();
      resetBuiltinError();
      ensureProviders({ retryPresentMon: true });
      if (!wantedRtss() || rtss.state === "ok")
        ensureProviders();
      if (ctx)
        renderContext(ctxContext, ctx, Date.now());
      sendPiReply(msg, ctxContext, buildStatus(ctxContext));
      break;
    }
    case "openUrl": {
      const url = String(payload.url || "");
      const allowed = url === PRESENTMON_RELEASES || url === "https://www.guru3d.com/download/rtss-rivatuner-statistics-server-download/";
      if (allowed)
        ws.send(JSON.stringify({ event: "openUrl", payload: { url } }));
      break;
    }
    default:
      break;
  }
}
function handleKeyUp(context) {
  const ctx = contexts.get(context);
  if (!ctx)
    return;
  const info = stateForContext(ctx);
  if (info.state === "needs_admin" || info.state === "no_presentmon" || info.state === "error" || info.state === "rtss_not_running") {
    resetPresentMonError();
    resetRtssError();
    resetBuiltinError();
    ensureProviders({ retryPresentMon: true });
    const timer = setTimeout(() => {
      if (!ws || ws.closed || !contexts.has(context))
        return;
      const after = stateForContext(contexts.get(context)).state;
      const bad = after === "needs_admin" || after === "no_presentmon" || after === "error" || after === "rtss_not_running";
      try {
        ws.send(JSON.stringify({ event: bad ? "showAlert" : "showOk", context, payload: {} }));
      } catch (_) {}
      broadcastStatus();
    }, 800);
    if (timer.unref)
      timer.unref();
    broadcastStatus();
    return;
  }
  const idx = E.SPANS.indexOf(ctx.settings.span);
  ctx.settings = { ...ctx.settings, span: E.SPANS[(idx + 1) % E.SPANS.length] };
  ws.send(JSON.stringify({ event: "setSettings", context, payload: ctx.settings }));
  syncEngines();
  renderContext(context, ctx, Date.now());
  broadcastStatus();
}
function handleEvent(msg) {
  if (!msg || typeof msg !== "object")
    return;
  switch (msg.event) {
    case "willAppear": {
      if (msg.action && msg.action !== ACTION_UUID)
        return;
      const context = String(msg.context || "");
      if (!context)
        return;
      const p = msg.payload || {};
      const prev = contexts.get(context);
      contexts.set(context, {
        settings: E.normalizeSettings(p.settings),
        width: clampSize(p.width || prev && prev.width),
        height: clampSize(p.height || prev && prev.height),
        lastImage: ""
      });
      syncEngines();
      ensureProviders();
      renderContext(context, contexts.get(context), Date.now());
      break;
    }
    case "willDisappear": {
      const context = String(msg.context || "");
      if (!context)
        return;
      contexts.delete(context);
      piActionContexts.delete(context);
      if (piLastContext === context)
        piLastContext = "";
      syncEngines();
      ensureProviders();
      break;
    }
    case "didReceiveSettings": {
      const context = String(msg.context || "");
      const ctx = contexts.get(context);
      if (!ctx)
        return;
      ctx.settings = E.normalizeSettings(msg.payload && msg.payload.settings);
      syncEngines();
      resetBuiltinError();
      ensureProviders();
      renderContext(context, ctx, Date.now());
      broadcastStatus();
      break;
    }
    case "keyUp":
    case "keyUpCord": {
      handleKeyUp(String(msg.context || ""));
      break;
    }
    case "sendToPlugin":
      handlePiMessage(msg);
      break;
    case "propertyInspectorDidAppear": {
      if (msg.action && msg.action !== ACTION_UUID)
        return;
      const context = String(msg.context || "");
      if (!context)
        return;
      piAppearSeen = true;
      piLastContext = context;
      piActionContexts.add(context);
      if (piActionContexts.size > 16)
        piActionContexts.delete(piActionContexts.values().next().value);
      if (contexts.has(context)) {
        const payload = buildStatus(context);
        ws.send(JSON.stringify({ event: "sendToPropertyInspector", action: ACTION_UUID, context, payload }));
      }
      break;
    }
    case "propertyInspectorDidDisappear": {
      const context = String(msg.context || "");
      if (context) {
        piActionContexts.delete(context);
        if (piLastContext === context)
          piLastContext = "";
      }
      break;
    }
    default:
      break;
  }
}
var shuttingDown = false;
function shutdown() {
  if (shuttingDown)
    return;
  shuttingDown = true;
  stopTick();
  if (pm.retryTimer) {
    clearTimeout(pm.retryTimer);
    pm.retryTimer = null;
  }
  if (pm.runner) {
    try {
      pm.runner.stop();
    } catch (_) {}
    pm.runner = null;
  }
  if (rtss.runner) {
    try {
      rtss.runner.stop();
    } catch (_) {}
    rtss.runner = null;
  }
  if (builtin.runner) {
    try {
      builtin.runner.stop();
    } catch (_) {}
    builtin.runner = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch (_) {}
  }
}
process.on("exit", shutdown);
process.on("SIGINT", () => {
  shutdown();
  process.exit(0);
});
process.on("SIGTERM", () => {
  shutdown();
  process.exit(0);
});
process.on("uncaughtException", (err) => log("Uncaught exception:", err));
process.on("unhandledRejection", (err) => log("Unhandled rejection:", err));
function main() {
  initLog();
  log(`Starting FPS Monitor ${VERSION}`, `platform=${process.platform}`, `pluginRoot=${PLUGIN_ROOT}`);
  log("PresentMon bundled:", fs.existsSync(path.join(PLUGIN_ROOT, "bin", "PresentMon.exe")));
  log("Built-in monitor bundled:", fs.existsSync(path.join(PLUGIN_ROOT, "bin", "FpsBuiltin.exe")));
  if (!Number.isFinite(PORT) || PORT <= 0) {
    log("No -port argument was provided; exiting.");
    return;
  }
  ws = new WSClient(PORT, "127.0.0.1", {
    onOpen() {
      log("Connected to Stream Controller on port", PORT);
      ws.send(JSON.stringify({ event: REGISTER_EVENT, uuid: PLUGIN_UUID }));
    },
    onMessage(text) {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch (_) {
        return;
      }
      try {
        handleEvent(msg);
      } catch (err) {
        log("Event handler error:", err);
      }
    },
    onError(err) {
      log("WebSocket error:", err && err.message);
    },
    onClose() {
      log("WebSocket closed.");
    }
  });
  ws.connect();
}
main();
