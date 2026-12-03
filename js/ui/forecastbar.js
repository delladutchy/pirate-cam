// PirateCast's compact readouts for the shared selected time, directly under the graph:
//  · the selected-conditions line — "8.7 · Very Good · Fri 12 PM" (PirateCast) or
//    "Clean · 2.4 ft · Fri 12 PM" (Waves), colour-coded, a moon at night (the hourly weather
//    row under the graph is always shown);
//  · Conditions: a small compass (the beach's shoreline, land shaded; where the wind and the
//    waves come from) with the wind and wave readings — the environment, not the score;
//  · the sport control above the camera: Skim · Body · Surf with each rating at the selected time.
// Display only: everything comes from the app's selected sample. Missing values stay missing.
import { compass, esc, MOON } from './format.js';
import { conditionText } from '../engine/weather.js';
import { surfaceQuality, SURFACE } from '../engine/surface.js';
import { wxIcon } from './wxicons.js';
import { SPORTS } from '../engine/sports.js';
import { sizeWords } from '../engine/surf.js';
import { stabilityLine } from './stability.js';

const title = w => (w || '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

/** s: the selected sample (with .night); label: "Now" / "Fri 12 PM"; mode: 'score' | 'waves';
 *  best: the viewed day's best session { text: "10a–2p", score } or null — a button that jumps to it */
export function renderSel(el, cond, s, { label, mode, best = null }) {
  let main;
  if (mode === 'waves') {
    const q = surfaceQuality(cond.spot.profile?.shoreFacingDeg ?? null, s.wind, s.waves);
    const ft = s.waves && Number.isFinite(s.waves.ft) ? `${s.waves.ft.toFixed(1)} ft` : 'No wave data';
    main = `${q ? `<b class="ps-v sf-t-${q.cls}">${SURFACE[q.cls].label}</b><i>·</i>` : ''}<span>${ft}</span>`;
  } else if (cond.score.reason === 'not-configured') main = '<span class="ps-na">Not rated yet</span>';
  else if (s.score == null) main = `<span class="ps-na">${s.missing?.includes('waves') ? 'No wave data' : 'No data'}</span>`;
  else main = `<b class="ps-v tone-${s.tone}${s.confidence === 'low' ? ' low' : ''}">${s.score.toFixed(1)}</b><i>·</i><span class="tone-${s.tone} ps-l">${esc(title(s.label))}</span>`;
  el.className = `pc-sel${s.night ? ' night' : ''}`;
  el.innerHTML = `<span class="ps-main">${main}<i>·</i><span class="ps-t">${esc(label)}</span>${s.night ? `<span class="ps-moon">${MOON}</span>` : ''}</span>`
    + (best ? `<button type="button" class="ps-best" aria-label="Best session ${esc(best.text)}, ${best.score.toFixed(1)} — show it"><span>Best</span> ${esc(best.text)}</button>` : '');
}

const REL = { offshore: 'offshore', 'cross-shore': 'cross-shore', onshore: 'onshore', calm: 'calm' };
/** The compass and the two readings. relation: the wind relative to this beach (score.js). */
export function renderDir(el, cond, s, relation) {
  const face = cond.spot.profile?.shoreFacingDeg;
  const w = s.wind, v = s.waves;
  const hasW = w && Number.isFinite(w.mph) && Number.isFinite(w.fromDeg) && w.mph >= 1;
  const hasV = v && Number.isFinite(v.fromDeg);
  const R = 21, C = 24;
  // an arrow from the edge (where it comes FROM) across the centre (where it goes)
  const arrow = (deg, cls, len) => `<g class="${cls}" transform="rotate(${deg} ${C} ${C})"><line x1="${C}" y1="${C - R + 2}" x2="${C}" y2="${C - R + 2 + len}"/><path d="M${C - 4} ${C - R + len - 3}L${C} ${C - R + 3 + len}L${C + 4} ${C - R + len - 3}"/></g>`;
  const land = Number.isFinite(face) ? `<path class="cp-land" transform="rotate(${face + 180} ${C} ${C})" d="M${C - R} ${C}A${R} ${R} 0 0 1 ${C + R} ${C}Z"/><line class="cp-shore" transform="rotate(${face + 180} ${C} ${C})" x1="${C - R}" y1="${C}" x2="${C + R}" y2="${C}"/>` : '';
  const svg = `<svg class="pc-compass" viewBox="0 0 48 48" width="46" height="46" role="img" aria-label="Wind${hasW ? ' from ' + compass(w.fromDeg) : ''}, waves${hasV ? ' from ' + compass(v.fromDeg) : ''}${Number.isFinite(face) ? '; land shaded' : ''}">
    <circle class="cp-ring" cx="${C}" cy="${C}" r="${R}"/>${land}<text class="cp-n" x="${C}" y="8.5" text-anchor="middle">N</text>
    ${hasV ? arrow(v.fromDeg, 'cp-wave', 2 * R - 8) : ''}${hasW ? arrow(w.fromDeg, `cp-wind rel-${relation || 'none'}`, 2 * R - 4) : ''}</svg>`;
  const windTxt = w && Number.isFinite(w.mph) ? (w.mph < 1 ? 'Calm' : `${compass(w.fromDeg)} ${Math.round(w.mph)} mph`) : '–';
  const words = v && v.kind === 'breaking' && Number.isFinite(v.ft) ? sizeWords(v.ft) : '';
  // the environment at the selected time — wind (with its direction to this beach) and waves (height,
  // period, direction). Display only: these readings feed the ratings exactly as before.
  const gust = w && Number.isFinite(w.gustMph) && Number.isFinite(w.mph) && w.gustMph >= w.mph + 3 ? `gusts ${Math.round(w.gustMph)}` : '';
  const wsub = [relation && relation !== 'calm' && hasW ? REL[relation] : '', gust].filter(Boolean).join(' · ');
  const vh = v && Number.isFinite(v.ft) ? `${v.ft.toFixed(1)} ft` : '–', vp = v && v.periodS ? `${Math.round(v.periodS)} s` : '';
  const vsub = [hasV ? compass(v.fromDeg) : '', words].filter(Boolean).join(' · ');
  el.innerHTML = `${svg}<dl class="pc-env">
    <div class="pe pe-w"><dt><i class="pd-sw wind rel-${relation || 'none'}"></i>Wind</dt><dd><b>${windTxt}</b>${wsub ? `<span class="pe-s rel-${relation}">${esc(wsub)}</span>` : ''}</dd></div>
    <div class="pe pe-v"><dt><i class="pd-sw wave"></i>Waves</dt><dd><b>${vh}</b>${vp ? `<span class="pe-p">${vp}</span>` : ''}${vsub ? `<span class="pe-s">${esc(vsub)}</span>` : ''}</dd></div></dl>`;
}

/** The three ratings for the selected time — Skim (the Pirate Score) · Body · Surf — with the best
 *  one marked (the breaking size in words is on the waves reading, renderDir). Empty for beaches
 *  that aren't rated. */
export function renderSports(el, cond, s) {
  const r = s.sports;
  if (!r || !SPORTS.some(x => r[x.key])) { el.innerHTML = ''; return; }
  const v = s.waves, size = v && Number.isFinite(v.ft) && v.kind === 'breaking' ? sizeWords(v.ft) : '';
  const pill = x => { const q = r[x.key]; if (!q) return ''; const best = r.best && r.best.sport === x.key;
    return `<span class="psp tone-${q.tone}${best ? ' best' : ''}"${best ? ' title="Best right now"' : ''}>${x.name} <b>${q.score.toFixed(1)}</b></span>`; };
  const lead = r.best ? `Best for <b>${esc(r.best.name)}</b>` : 'No standout conditions';
  el.className = `pc-sports${s.night ? ' night' : ''}`;
  el.innerHTML = `<span class="psp-lead">${lead}</span><span class="psp-list">${SPORTS.map(pill).join('')}</span>`;
  el.setAttribute('aria-label', `${size ? size + '. ' : ''}${r.best ? 'Best for ' + r.best.name : 'No standout conditions'}. ` + SPORTS.filter(x => r[x.key]).map(x => `${x.long} ${r[x.key].score.toFixed(1)}`).join(', '));
}

/** The session-window line under the sport ratings (engine/stability.js): only when the window is
 *  closing, opening or uncertain — steady hours say nothing. */
export function renderStability(el, cond, s) {
  const line = s.night ? null : stabilityLine(cond, s);
  el.hidden = !line;
  el.className = `pc-stab${line ? ' st-' + line.cls : ''}`;
  el.textContent = line ? line.text : '';
}

/** The sport control (above the camera): Skim · Body · Surf, each with its rating at the selected
 *  time (s: the selected raw sample with .sports, or null while loading). Choosing one changes which
 *  existing score the page shows; the best sport right now gets a small dot. */
export function renderSportSel(el, s, sport) {
  const r = s?.sports || null;
  el.innerHTML = SPORTS.map(x => {
    const q = r?.[x.key], best = r?.best?.sport === x.key;
    return `<button type="button" data-sport="${x.key}" aria-pressed="${x.key === sport}" aria-label="${x.long}${q ? ' ' + q.score.toFixed(1) : ''}${best ? ', best right now' : ''}">`
      + `${x.key === 'body' ? 'Bodyboard' : x.name}${q ? `<b class="tone-${q.tone}">${q.score.toFixed(1)}</b>` : ''}${best ? '<i class="sp-best" aria-hidden="true"></i>' : ''}</button>`;
  }).join('');
}
