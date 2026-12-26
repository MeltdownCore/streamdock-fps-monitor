'use strict';

/*
 * RivaTuner Statistics Server (RTSS) reader runner.
 * Runs a small PowerShell helper that reads RTSSSharedMemoryV2 and prints
 * JSON lines. RTSS does not need administrator rights.
 */

const { spawn } = require('child_process');

class RtssRunner {
  constructor(options = {}) {
    this.scriptPath = options.scriptPath;
    this.testReader = options.testReader || '';
    this.onApps = options.onApps || (() => {});
    this.onStatus = options.onStatus || (() => {});
    this.onLog = options.onLog || (() => {});
    this.child = null;
    this.stopped = false;
    this.buf = '';
  }

  start() {
    this.stopped = false;
    let command;
    let args;
    if (this.testReader) {
      command = process.execPath;
      args = [this.testReader];
    } else {
      const sysRoot = process.env.SystemRoot || 'C:\\Windows';
      command = process.env.FPSMON_POWERSHELL || `${sysRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath];
    }
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      this.onStatus('error', (err && err.message) || 'Could not start the RTSS reader.');
      return;
    }
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._onStdout(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (text) this.onLog('RTSS reader stderr: ' + text.slice(0, 400));
    });
    child.on('error', (err) => {
      if (this.stopped || this.child !== child) return;
      this.child = null;
      this.onStatus('error', (err && err.message) || 'Could not start the RTSS reader.');
    });
    child.on('close', () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopped) return;
      this.onStatus('error', 'The RTSS reader stopped.');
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
      if (msg.type === 'status') this.onStatus(String(msg.status || 'error'), String(msg.message || ''));
      else if (msg.type === 'apps') this.onApps(Array.isArray(msg.apps) ? msg.apps : [], typeof msg.foreground === 'string' ? msg.foreground : '');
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

module.exports = { RtssRunner };
