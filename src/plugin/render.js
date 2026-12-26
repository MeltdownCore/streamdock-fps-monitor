'use strict';

/*
 * Key face renderer: SVG Tiny 1.2 only (the Stream Dock key renderer supports
 * basic shapes, text, solid colours and opacity). No CSS, filters or <style>.
 */

const { THEMES, pickAccent, formatFps, formatProcess, resolveScale } = require('./fps-engine');

const BG = '#0b1220';
const BORDER = '#1e293b';
const MUTED = '#64748b';
const LABEL = '#94a3b8';
const WHITE = '#f8fafc';

function escapeXml(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function svgDataUrl(svg) {
  return 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(svg);
}

function r1(n) { return Math.round(n * 10) / 10; }

/*
 * state: 'ok' | 'waiting' | 'starting' | 'needs_admin' | 'no_presentmon' |
 *        'rtss_not_running' | 'error' | 'stopped'
 * data:  { fps, processName, samples, settings, state, detail, sourceLabel }
 */
function renderSvg(data) {
  const settings = data.settings || {};
  const width = Math.max(48, Math.min(512, Math.round(Number(data.width) || 144)));
  const height = Math.max(48, Math.min(512, Math.round(Number(data.height) || 144)));
  const state = data.state || 'waiting';
  const active = state === 'ok' && Number.isFinite(data.fps) && data.fps > 0;
  const accent = active ? pickAccent(settings, data.fps, true) : (settings.theme ? (THEMES[settings.theme] || THEMES.mint).accent : THEMES.mint.accent);
  const dimAccent = active ? accent : '#475569';
  const samples = Array.isArray(data.samples) ? data.samples : [];
  const span = Number(settings.span) || 30;
  const style = settings.style || 'area';
  const scale = resolveScale(settings.scale, samples);
  const title = data.title || formatFps(active ? data.fps : 0);
  const processName = data.processName ? formatProcess(data.processName, 18) : '';

  // Graph geometry in a 144 x 144 design space.
  const gx0 = 12, gx1 = 132, gy0 = 93, gy1 = 128;
  const gw = gx1 - gx0, gh = gy1 - gy0;
  const n = Math.max(2, samples.length);
  const xAt = (i) => gx0 + (n <= 1 ? gw : (i / (n - 1)) * gw);
  const yAt = (v) => gy1 - Math.max(0, Math.min(1, v / scale)) * gh;

  let graph = '';
  // Base axis and top guide.
  graph += `<line x1="${gx0}" y1="${gy1}" x2="${gx1}" y2="${gy1}" stroke="#1e293b" stroke-width="1"/>`;
  graph += `<line x1="${gx0}" y1="${gy0}" x2="${gx1}" y2="${gy0}" stroke="#162033" stroke-width="1"/>`;

  const pts = [];
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (v === null || !Number.isFinite(v)) continue;
    pts.push({ i, x: xAt(i), y: yAt(v), v });
  }

  if (style === 'bars') {
    const barW = Math.max(1.4, gw / n - 1.2);
    for (const p of pts) {
      const h = Math.max(0.8, gy1 - p.y);
      graph += `<rect x="${r1(p.x - barW / 2)}" y="${r1(gy1 - h)}" width="${r1(barW)}" height="${r1(h)}" fill="${dimAccent}" fill-opacity="${active ? '0.8' : '0.35'}"/>`;
    }
  } else if (pts.length) {
    if (pts.length === 1) {
      graph += `<circle cx="${r1(pts[0].x)}" cy="${r1(pts[0].y)}" r="2" fill="${dimAccent}"/>`;
    } else {
      // Break the line at gaps so missing seconds are visible.
      const runs = [];
      let run = [];
      for (let i = 0; i < samples.length; i++) {
        const v = samples[i];
        if (v === null || !Number.isFinite(v)) { if (run.length) { runs.push(run); run = []; } continue; }
        run.push({ i, x: xAt(i), y: yAt(v) });
      }
      if (run.length) runs.push(run);
      for (const r of runs) {
        const linePts = r.map((p) => `${r1(p.x)},${r1(p.y)}`).join(' ');
        if (style === 'area' && r.length > 1) {
          const area = `M ${r1(r[0].x)} ${gy1} L ` + r.map((p) => `${r1(p.x)} ${r1(p.y)}`).join(' L ') + ` L ${r1(r[r.length - 1].x)} ${gy1} Z`;
          graph += `<path d="${area}" fill="${dimAccent}" fill-opacity="${active ? '0.22' : '0.3'}" stroke="none"/>`;
        }
        if (r.length > 1) {
          graph += `<polyline points="${linePts}" fill="none" stroke="${dimAccent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
        } else {
          graph += `<circle cx="${r1(r[0].x)}" cy="${r1(r[0].y)}" r="1.8" fill="${dimAccent}"/>`;
        }
      }
    }
  }

  // Small scale value at the top-right of the graph.
  const scaleLabel = scale >= 1000 ? '1k' : String(scale);
  graph += `<text x="${gx1}" y="${gy0 - 4}" font-family="Segoe UI, Arial, sans-serif" font-size="8" fill="#475569" text-anchor="end">${scaleLabel}</text>`;

  // Big number and status lines.
  let mainText = title;
  let subText = processName;
  let smallNote = '';
  const bigSize = mainText.length >= 4 ? 38 : (mainText.length === 3 ? 46 : 52);
  if (!active) {
    if (state === 'waiting') {
      mainText = '—';
      subText = 'Waiting for game';
    } else if (state === 'starting') {
      mainText = '…';
      subText = 'Starting capture';
    } else if (state === 'needs_admin') {
      mainText = 'ADMIN';
      subText = 'Run app as admin';
    } else if (state === 'no_presentmon') {
      mainText = 'NO PM';
      subText = 'PresentMon missing';
    } else if (state === 'rtss_not_running') {
      mainText = 'RTSS';
      subText = 'RTSS not running';
    } else if (state === 'error') {
      mainText = 'ERROR';
      subText = 'Capture failed';
    } else {
      mainText = '—';
      subText = 'Starting';
    }
  }
  const mainSize = mainText.length >= 5 ? 30 : (mainText.length === 4 ? 36 : (mainText.length === 3 ? 44 : 52));
  const mainColor = active ? accent : (state === 'needs_admin' || state === 'error' ? '#f87171' : '#cbd5e1');
  const yMain = active ? 60 : 58;

  let svg = '';
  svg += `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 144 144">`;
  svg += `<rect x="0" y="0" width="144" height="144" rx="16" fill="${BG}"/>`;
  svg += `<rect x="1" y="1" width="142" height="142" rx="15" fill="none" stroke="${BORDER}" stroke-width="2"/>`;
  // Accent strip at the top edge.
  svg += `<rect x="12" y="9" width="26" height="3" rx="1.5" fill="${dimAccent}"/>`;
  // "FPS" label and source/span label.
  svg += `<text x="12" y="26" font-family="Segoe UI, Arial, sans-serif" font-size="10" font-weight="bold" fill="${LABEL}">FPS</text>`;
  const topRight = data.sourceLabel ? String(data.sourceLabel).toUpperCase() : (span + 'S');
  svg += `<text x="132" y="26" font-family="Segoe UI, Arial, sans-serif" font-size="8" fill="${MUTED}" text-anchor="end">${escapeXml(topRight)}</text>`;
  svg += `<text x="12" y="${yMain}" font-family="Segoe UI, Arial, sans-serif" font-size="${mainSize}" font-weight="bold" fill="${mainColor}">${escapeXml(mainText)}</text>`;
  if (active && processName) {
    svg += `<text x="12" y="80" font-family="Segoe UI, Arial, sans-serif" font-size="9" fill="${LABEL}">${escapeXml(processName)}</text>`;
  } else if (subText) {
    svg += `<text x="12" y="80" font-family="Segoe UI, Arial, sans-serif" font-size="9" fill="${state === 'ok' ? LABEL : '#7c8aa0'}">${escapeXml(subText)}</text>`;
  }
  svg += graph;
  svg += `</svg>`;
  return svg;
}

function renderKey(data) {
  return svgDataUrl(renderSvg(data));
}

// Standalone SVG for previews and tests (not a data URL).
module.exports = { renderSvg, renderKey, svgDataUrl, escapeXml };
