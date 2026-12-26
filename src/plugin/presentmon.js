'use strict';

/*
 * PresentMon capture runner (Intel PresentMon console application, MIT).
 * Reads CSV frame rows from stdout and classifies startup errors.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  parseHeader,
  parseFrameRow,
  decodeProcessOutput,
  looksLikeAdminError,
  looksLikeMissingFileError,
} = require('./fps-engine');

const SESSION_NAME = 'FreebuffFpsMonitor';
const PM_ARGS = Object.freeze([
  '--output_stdout',
  '--no_console_stats',
  '--v1_metrics',
  '--session_name', SESSION_NAME,
  '--stop_existing_session',
]);

function isFile(p) {
  try { return !!p && fs.existsSync(p) && fs.statSync(p).isFile(); } catch (_) { return false; }
}

function findPresentMonInDir(dir, depth = 0) {
  if (!dir || depth > 3) return null;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return null; }
  // Prefer the console exe in this folder.
  for (const e of entries) {
    if (e.isFile() && /^presentmon.*\.exe$/i.test(e.name)) return path.join(dir, e.name);
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const found = findPresentMonInDir(path.join(dir, e.name), depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function findPresentMon({ pluginRoot, customPath, env = process.env }) {
  if (env.FPSMON_FAKE_PRESENTMON) return env.FPSMON_FAKE_PRESENTMON;
  if (customPath && isFile(customPath)) return customPath;
  if (env.FPSMON_PRESENTMON_PATH && isFile(env.FPSMON_PRESENTMON_PATH)) return env.FPSMON_PRESENTMON_PATH;
  const bundled = path.join(pluginRoot, 'bin', 'PresentMon.exe');
  if (isFile(bundled)) return bundled;

  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || '';
  const direct = [
    path.join(pf, 'Intel', 'PresentMon', 'PresentMonConsoleApplication', 'PresentMon.exe'),
    path.join(pf, 'Intel', 'PresentMon', 'PresentMon.exe'),
    local ? path.join(local, 'Programs', 'Intel', 'PresentMon', 'PresentMon.exe') : '',
    path.join(pf86, 'Intel', 'PresentMon', 'PresentMon.exe'),
  ];
  for (const p of direct) if (isFile(p)) return p;
  for (const base of [path.join(pf, 'Intel', 'PresentMon'), local ? path.join(local, 'Programs', 'Intel', 'PresentMon') : '']) {
    const found = findPresentMonInDir(base);
    if (found && !/GUI|capture|service/i.test(path.basename(found))) return found;
  }

  const pathVar = env.PATH || env.Path || '';
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of ['PresentMon.exe', 'PresentMon-2.6.1-x64.exe']) {
      const full = path.join(dir, name);
      if (isFile(full)) return full;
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
    this.outBuf = '';
    this.errChunks = [];
    this.errLen = 0;
    this.sawHeader = false;
  }

  start() {
    this.stopped = false;
    this.onState('starting', '');
    let child;
    try {
      child = spawn(this.command, this.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      this.onState(looksLikeMissingFileError(err.message || '') ? 'no_presentmon' : 'error', err.message || '');
      return;
    }
    this.child = child;
    child.stdout.on('data', (chunk) => this._onStdout(chunk));
    child.stderr.on('data', (chunk) => this._onStderr(chunk));
    child.on('error', (err) => {
      if (this.stopped || this.child !== child) return;
      this.child = null;
      const missing = err && err.code === 'ENOENT';
      this.onState(missing ? 'no_presentmon' : 'error', (err && err.message) || '');
    });
    child.on('close', (code) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopped) return;
      const text = decodeProcessOutput(Buffer.concat(this.errChunks)).trim();
      const detail = text ? text.split(/\r?\n/).filter(Boolean).slice(-2).join(' ') : '';
      if (detail) this.onLog('PresentMon stderr: ' + detail);
      if (looksLikeAdminError(text) || code === 6 || code === 5) {
        this.onState('needs_admin', detail);
      } else if (looksLikeMissingFileError(text)) {
        this.onState('no_presentmon', detail);
      } else {
        this.onState('error', (code !== null && code !== undefined ? 'exit code ' + code + ': ' : '') + detail);
      }
    });
  }

  _onStdout(chunk) {
    this.outBuf += chunk.toString('utf8');
    // Bound a runaway line without a newline.
    if (this.outBuf.length > 1024 * 1024) this.outBuf = this.outBuf.slice(-65536);
    let nl;
    while ((nl = this.outBuf.indexOf('\n')) >= 0) {
      const line = this.outBuf.slice(0, nl).replace(/\r$/, '');
      this.outBuf = this.outBuf.slice(nl + 1);
      if (line) this._onLine(line);
    }
  }

  _onLine(line) {
    const trimmed = line.replace(/^\uFEFF/, '').trim();
    if (!trimmed) return;
    if (/^application\s*,/i.test(trimmed)) {
      const header = parseHeader(trimmed);
      if (header) {
        this.header = header;
        this.sawHeader = true;
        this.onState('ok', '');
      }
      return;
    }
    if (!this.header) return;
    const row = parseFrameRow(this.header, trimmed);
    if (!row) return;
    try { this.onFrame(row); } catch (err) { this.onLog('Frame handler error: ' + (err && err.message)); }
  }

  _onStderr(chunk) {
    if (this.errLen > 32768) return;
    this.errChunks.push(chunk);
    this.errLen += chunk.length;
  }

  stop() {
    this.stopped = true;
    const child = this.child;
    this.child = null;
    if (!child) return;
    try { child.kill(); } catch (_) { /* ignore */ }
  }
}

module.exports = { PresentMonRunner, findPresentMon, PM_ARGS, SESSION_NAME };
