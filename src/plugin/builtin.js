'use strict';

/*
 * Built-in FPS monitor runner.
 * Starts the bundled native helper (FpsBuiltin.exe), which counts frames that
 * reach the screen with the Windows DXGI Desktop Duplication API. It reads
 * JSON lines from stdout: status messages and frame samples every 500 ms.
 */

const { spawn } = require('child_process');

class BuiltinRunner {
  constructor(options = {}) {
    this.command = options.command;
    this.args = options.args || [];
    this.onSample = options.onSample || (() => {});
    this.onStatus = options.onStatus || (() => {});
    this.onLog = options.onLog || (() => {});
    this.child = null;
    this.stopped = false;
    this.buf = '';
  }

  start() {
    this.stopped = false;
    let child;
    try {
      child = spawn(this.command, this.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      this.onStatus('error', (err && err.message) || 'Could not start the built-in monitor.');
      return;
    }
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._onStdout(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (text) this.onLog('Built-in monitor stderr: ' + text.slice(0, 400));
    });
    child.on('error', (err) => {
      if (this.stopped || this.child !== child) return;
      this.child = null;
      this.onStatus('error', (err && err.message) || 'Could not start the built-in monitor.');
    });
    child.on('close', () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopped) return;
      this.onStatus('error', 'The built-in monitor stopped.');
    });
  }

  _onStdout(chunk) {
    this.buf += chunk;
    if (this.buf.length > 512 * 1024) this.buf = this.buf.slice(-65536);
    let nl;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (_) { continue; }
      if (!msg || typeof msg !== 'object') continue;
      if (msg.type === 'status') {
        this.onStatus(msg.status === 'ok' ? 'ok' : 'error', String(msg.message || ''));
      } else if (msg.type === 'sample') {
        const fps = Number(msg.fps);
        const frameTimeMs = Number(msg.frameTimeMs);
        const low1 = msg.low1 === null || msg.low1 === undefined ? null : Number(msg.low1);
        this.onSample({
          fps: Number.isFinite(fps) && fps > 0 ? fps : 0,
          frameTimeMs: Number.isFinite(frameTimeMs) && frameTimeMs > 0 ? frameTimeMs : 0,
          low1: low1 !== null && Number.isFinite(low1) && low1 > 0 ? low1 : null,
          foreground: typeof msg.foreground === 'string' ? msg.foreground : '',
        });
      }
    }
  }

  stop() {
    this.stopped = true;
    const child = this.child;
    this.child = null;
    if (!child) return;
    try { child.kill(); } catch (_) { /* ignore */ }
  }
}

module.exports = { BuiltinRunner };
