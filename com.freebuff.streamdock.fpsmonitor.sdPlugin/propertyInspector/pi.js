'use strict';

/*
 * FPS Monitor Property Inspector.
 * Runs inside the Stream Controller settings panel. It speaks the Stream Dock
 * WebSocket protocol directly so it has no extra libraries.
 */

const ACTION_UUID = 'com.freebuff.streamdock.fpsmonitor.fps';
const RTSS_URL = 'https://www.guru3d.com/download/rtss-rivatuner-statistics-server-download/';
const THEME_COLORS = {
  mint: '#3ddc97', cyan: '#38bdf8', amber: '#fbbf24',
  violet: '#a78bfa', rose: '#fb7185', white: '#f1f5f9',
};
const WARN_COLOR = '#ff5a5a';

let ws = null;
let uuid = '';
let registerEvent = '';
let actionUuid = ACTION_UUID;
let keyContext = '';
let wsClosed = false;
let pollTimer = null;
let latestStatus = null;
let settingsReady = false;
let textDebounce = null;

const DEFAULTS = {
  source: 'auto', span: 30, style: 'area', theme: 'mint', scale: 'auto',
  lowFps: 30, process: '', presentmonPath: '',
};
const els = {};

function $(id) { return document.getElementById(id); }

function initElements() {
  [
    'statePill', 'liveFps', 'processLine', 'sourceLine', 'liveGraph', 'statLow', 'statFrame', 'statSpan',
    'stateMessage', 'actionRow', 'retryBtn', 'pmBtn', 'rtssBtn',
    'source', 'span', 'style', 'theme', 'scale', 'lowFps', 'process', 'pmPath',
  ].forEach((id) => { els[id] = $(id); });
}

// ---------------------------------------------------------------------------
// WebSocket to Stream Controller
// ---------------------------------------------------------------------------
function rawSend(obj) {
  if (!ws || ws.readyState !== 1) return false;
  try { ws.send(JSON.stringify(obj)); return true; } catch (_) { return false; }
}

function sendToPlugin(payload) {
  const body = { ...payload, keyContext: keyContext || '' };
  return rawSend({ event: 'sendToPlugin', action: actionUuid, context: uuid, payload: body });
}

function parseActionInfo(inActionInfo, inInfo) {
  const parse = (value) => {
    try { return typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { return null; }
  };
  const parsed = parse(inActionInfo) || parse(inInfo);
  if (parsed && typeof parsed.action === 'string' && parsed.action) actionUuid = parsed.action;
  if (parsed && typeof parsed.context === 'string' && parsed.context) keyContext = parsed.context;
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (!ws || ws.readyState !== 1) return;
    try { sendToPlugin({ type: 'getStatus' }); } catch (_) { /* ignore */ }
  }, 1000);
}

window.connectElgatoStreamDeckSocket = function (inPort, inUUID, inRegisterEvent, inInfo, inActionInfo) {
  uuid = inUUID;
  registerEvent = inRegisterEvent;
  wsClosed = false;
  parseActionInfo(inActionInfo, inInfo);
  if (!els.liveFps) { initElements(); bindControls(); }
  refreshForm();

  try {
    ws = new WebSocket('ws://127.0.0.1:' + inPort);
  } catch (_) {
    setOffline('Could not connect to Stream Controller.');
    return;
  }

  ws.onopen = function () {
    if (wsClosed) return;
    try {
      ws.send(JSON.stringify({ event: registerEvent, uuid: uuid }));
      sendToPlugin({ type: 'getStatus' });
    } catch (_) { /* ignore */ }
    startPolling();
  };
  ws.onmessage = function (event) {
    let data;
    try { data = JSON.parse(event.data); } catch (_) { return; }
    if (!data || typeof data !== 'object') return;
    if (data.event === 'sendToPropertyInspector') applyStatus(data.payload || {});
  };
  ws.onerror = function () {
    if (!wsClosed) setOffline('Could not connect to Stream Controller.');
  };
  ws.onclose = function () {
    wsClosed = true;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    setOffline('Connection closed. Reopen this settings panel.');
  };
};

// ---------------------------------------------------------------------------
// Settings form
// ---------------------------------------------------------------------------
function readForm() {
  const low = Number(els.lowFps.value);
  return {
    source: els.source.value,
    span: Number(els.span.value),
    style: els.style.value,
    theme: els.theme.value,
    scale: els.scale.value,
    lowFps: Number.isFinite(low) ? Math.max(0, Math.min(240, Math.round(low))) : 30,
    process: els.process.value.trim(),
    presentmonPath: els.pmPath.value.trim(),
  };
}

function setSelect(el, value) {
  const v = String(value);
  if (el.value !== v) el.value = v;
}

function refreshForm() {
  const s = latestStatus && latestStatus.settings ? latestStatus.settings : DEFAULTS;
  setSelect(els.source, s.source || 'auto');
  setSelect(els.span, s.span || 30);
  setSelect(els.style, s.style || 'area');
  setSelect(els.theme, s.theme || 'mint');
  setSelect(els.scale, s.scale || 'auto');
  if (document.activeElement !== els.lowFps) els.lowFps.value = s.lowFps === 0 ? '0' : String(s.lowFps === undefined ? 30 : s.lowFps);
  if (document.activeElement !== els.process) els.process.value = s.process || '';
  if (document.activeElement !== els.pmPath) els.pmPath.value = s.presentmonPath || '';
}

function pushSettings() {
  if (!ws || ws.readyState !== 1) return;
  sendToPlugin({ type: 'setSettings', settings: readForm() });
}

function scheduleTextPush() {
  if (textDebounce) clearTimeout(textDebounce);
  textDebounce = setTimeout(() => { textDebounce = null; pushSettings(); }, 450);
}

function bindControls() {
  ['source', 'span', 'style', 'theme', 'scale'].forEach((id) => {
    els[id].addEventListener('change', pushSettings);
  });
  els.lowFps.addEventListener('change', pushSettings);
  els.lowFps.addEventListener('input', () => {
    if (textDebounce) clearTimeout(textDebounce);
    textDebounce = setTimeout(() => { textDebounce = null; pushSettings(); }, 500);
  });
  els.process.addEventListener('input', scheduleTextPush);
  els.pmPath.addEventListener('input', scheduleTextPush);

  els.retryBtn.addEventListener('click', () => {
    try { sendToPlugin({ type: 'retry' }); } catch (_) { /* ignore */ }
  });
  els.pmBtn.addEventListener('click', () => {
    const url = (latestStatus && latestStatus.presentmonReleaseUrl) || 'https://github.com/GameTechDev/PresentMon/releases';
    try { sendToPlugin({ type: 'openUrl', url }); } catch (_) { /* ignore */ }
  });
  els.rtssBtn.addEventListener('click', () => {
    try { sendToPlugin({ type: 'openUrl', url: RTSS_URL }); } catch (_) { /* ignore */ }
  });
}

// ---------------------------------------------------------------------------
// Status rendering
// ---------------------------------------------------------------------------
function setOffline(message) {
  els.statePill.textContent = 'OFFLINE';
  els.statePill.className = 'state-pill bad';
  els.liveFps.textContent = '—';
  els.liveFps.style.color = '#94a3b8';
  els.processLine.textContent = 'Not connected';
  els.sourceLine.textContent = '';
  els.stateMessage.className = 'message bad';
  els.stateMessage.textContent = message;
  els.actionRow.classList.add('hidden');
}

function statePillInfo(status) {
  const active = status.state === 'ok' && status.fps !== null && status.fps !== undefined;
  switch (status.state) {
    case 'ok': return active ? { text: 'LIVE', cls: 'live' } : { text: 'WAITING', cls: 'warn' };
    case 'waiting': return { text: 'WAITING', cls: 'warn' };
    case 'starting': return { text: 'STARTING', cls: '' };
    case 'needs_admin': return { text: 'ADMIN', cls: 'warn' };
    case 'no_presentmon': return { text: 'NO PM', cls: 'bad' };
    case 'rtss_not_running': return { text: 'RTSS OFF', cls: 'warn' };
    case 'error': return { text: 'ERROR', cls: 'bad' };
    default: return { text: 'STARTING', cls: '' };
  }
}

function waitingText(provider) {
  if (provider === 'RTSS') return 'RTSS is running but no hooked game has frames yet. Start your game. If it does not appear, press the deck key to retry or type the process name below.';
  if (provider === 'Built-in') return 'The built-in monitor counts screen frames of the app in front. Start the game and keep its window in front. Browsers and desktop windows are ignored. You can also type the game process name below.';
  return 'PresentMon is running but no game has presented frames yet. Start your game.';
}

function messageFor(status) {
  const provider = status.sourceLabel || 'PresentMon';
  const detail = status.detail ? String(status.detail) : '';
  switch (status.state) {
    case 'ok':
      if (status.fps !== null && status.fps !== undefined) return null;
      return {
        kind: 'info',
        title: 'Waiting for a game',
        text: waitingText(provider),
        buttons: false,
      };
    case 'waiting':
      return {
        kind: 'info',
        title: 'Waiting for a game',
        text: waitingText(provider),
        buttons: false,
      };
    case 'starting':
      return { kind: 'info', title: 'Starting capture', text: 'Looking for RTSS shared memory, PresentMon and the built-in monitor.', buttons: false };
    case 'needs_admin':
      return {
        kind: 'warn',
        title: 'PresentMon needs administrator rights',
        text: 'Quit Stream Controller and start it again with "Run as administrator". Some games, like Roblox, block RTSS hooks, so PresentMon is needed for them. RTSS works without admin rights for other games. Then press Retry capture or the deck key.',
        detail, buttons: true, pm: true, rtss: true, retry: true,
      };
    case 'no_presentmon':
      return {
        kind: 'bad',
        title: 'PresentMon was not found',
        text: 'The bundled PresentMon is missing, or the custom path is wrong. Reinstall the plugin, clear the path below, or download PresentMon and set its path.',
        detail, buttons: true, pm: true, rtss: true, retry: true,
      };
    case 'rtss_not_running':
      return {
        kind: 'warn',
        title: 'RTSS shared memory is not available',
        text: 'Start RivaTuner Statistics Server and turn on "Enable shared memory support" in its settings. Or set FPS source to Auto or PresentMon. Roblox blocks RTSS hooks: use PresentMon or Auto and run Stream Controller as administrator.',
        detail, buttons: true, rtss: true, retry: true,
      };
    case 'error':
      return {
        kind: 'bad',
        title: 'The FPS capture stopped',
        text: 'Press Retry capture or press the deck key. For the built-in monitor, use windowed or borderless mode and keep the game in front. If it keeps failing, start Stream Controller as administrator or use RTSS.',
        detail, buttons: true, retry: true, pm: true, rtss: true,
      };
    default:
      return { kind: 'info', title: 'Starting', text: 'Waiting for the first status from the plugin.', buttons: false };
  }
}

function renderMessage(info) {
  if (!info) {
    els.stateMessage.classList.add('hidden');
    els.actionRow.classList.add('hidden');
    return;
  }
  els.stateMessage.className = 'message ' + (info.kind || 'info');
  els.stateMessage.textContent = '';
  const strong = document.createElement('strong');
  strong.textContent = info.title || '';
  els.stateMessage.appendChild(strong);
  const text = document.createElement('span');
  text.textContent = info.text || '';
  els.stateMessage.appendChild(text);
  if (info.detail) {
    const small = document.createElement('small');
    small.textContent = info.detail;
    els.stateMessage.appendChild(small);
  }
  els.retryBtn.classList.toggle('hidden', !info.retry);
  els.pmBtn.classList.toggle('hidden', !info.pm);
  els.rtssBtn.classList.toggle('hidden', !info.rtss);
  els.actionRow.classList.toggle('hidden', !info.buttons);
}

function themeColor(settings) {
  return THEME_COLORS[settings.theme] || THEME_COLORS.mint;
}

function drawGraph(status) {
  const canvas = els.liveGraph;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(120, Math.round(rect.width || 250));
  const h = Math.max(60, Math.round(rect.height || 92));
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const settings = status.settings || DEFAULTS;
  const history = Array.isArray(status.history) ? status.history : [];
  const active = status.fps !== null && status.fps !== undefined;
  const warn = active && settings.lowFps > 0 && status.fps < settings.lowFps;
  const accent = warn ? WARN_COLOR : themeColor(settings);

  const padL = 10, padR = 10, padT = 10, padB = 10;
  const gw = w - padL - padR;
  const gh = h - padT - padB;

  // Grid lines.
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = padT + (gh * i) / 3;
    ctx.beginPath();
    ctx.moveTo(padL, y + 0.5);
    ctx.lineTo(w - padR, y + 0.5);
    ctx.stroke();
  }

  let max = 0;
  for (const v of history) if (Number.isFinite(v) && v > max) max = v;
  let scale = 60;
  if (settings.scale !== 'auto') scale = Number(settings.scale) || 60;
  else if (max > 60) scale = Math.ceil((max * 1.12) / 30) * 30;

  const n = 60;
  const xAt = (i) => padL + (i / (n - 1)) * gw;
  const yAt = (i) => padT + gh - Math.max(0, Math.min(1, (history[i] || 0) / scale)) * gh;

  // Area fill under the line (only over recent samples; gaps stay empty).
  let started = false;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const v = history[i];
    if (!Number.isFinite(v)) { started = false; continue; }
    if (!started) { ctx.moveTo(xAt(i), yAt(i)); started = true; } else ctx.lineTo(xAt(i), yAt(i));
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();

  // Soft fill from the last contiguous run of samples.
  let runStart = -1;
  let runEnd = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (Number.isFinite(history[i])) { if (runEnd < 0) runEnd = i; runStart = i; } else if (runEnd >= 0) break;
  }
  if (runStart >= 0 && runEnd > runStart) {
    ctx.beginPath();
    ctx.moveTo(xAt(runStart), padT + gh);
    for (let i = runStart; i <= runEnd; i++) ctx.lineTo(xAt(i), yAt(i));
    ctx.lineTo(xAt(runEnd), padT + gh);
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.2;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Scale label.
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.font = '600 10px Segoe UI, Arial, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText(String(scale), w - padR, 6);
}

function applyStatus(status) {
  if (!status || status.type !== 'status') return;
  latestStatus = status;
  if (!settingsReady) { settingsReady = true; refreshForm(); }
  // Reflect external settings changes (key press changes the span).
  if (status.settings) refreshForm();

  const settings = status.settings || DEFAULTS;
  const active = status.fps !== null && status.fps !== undefined;
  const pill = statePillInfo(status);
  els.statePill.textContent = pill.text;
  els.statePill.className = 'state-pill ' + pill.cls;

  if (active) {
    els.liveFps.textContent = String(Math.round(status.fps));
    const warn = settings.lowFps > 0 && status.fps < settings.lowFps;
    els.liveFps.style.color = warn ? WARN_COLOR : themeColor(settings);
    els.processLine.textContent = status.process || 'Game';
    els.sourceLine.textContent = 'Source: ' + (status.sourceLabel || '');
    els.statLow.textContent = status.low1 ? Math.round(status.low1) + ' FPS' : '—';
    els.statFrame.textContent = status.frameTimeMs ? status.frameTimeMs.toFixed(1) + ' ms' : '—';
  } else {
    els.liveFps.textContent = '—';
    els.liveFps.style.color = '#94a3b8';
    els.processLine.textContent = status.state === 'waiting' ? 'No game yet' : 'Not running';
    els.sourceLine.textContent = 'Source: ' + (status.sourceLabel || '—');
    els.statLow.textContent = '—';
    els.statFrame.textContent = '—';
  }
  els.statSpan.textContent = (settings.span || 30) + ' s';
  renderMessage(messageFor(status));
  drawGraph(status);
}

initElements();
bindControls();
refreshForm();
