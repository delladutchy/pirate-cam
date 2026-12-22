// PirateCast's compact readouts for the shared selected time, directly under the graph:
//  · the selected-conditions line — "8.7 · Very Good · Fri 12 PM" (PirateCast) or
//    "Clean · 2.4 ft · Fri 12 PM" (Waves), colour-coded, a moon at night (the hourly weather
//    row under the graph is always shown);
//  · Conditions: a small compass (the beach's shoreline, land shaded; where the wind and the
//    waves come from) with the wind and wave readings — the environment, not the score;
//  · the sport dropdown at the start of the beach row: Skim · Body · Surf with each rating at the selected time.
// Display only: everything comes from the app's selected sample. Missing values stay missing.
import { compass, esc, MOON } from './format.js';
import { conditionText } from '../engine/weather.js';
import { surfaceQuality, SURFACE } from '../engine/surface.js';
import { wxIcon } from './wxicons.js';
import { SPORTS } from '../engine/sports.js';
import { sizeWords } from '../engine/surf.js';
import { stabilityLine } from './stability.js';

// while sources are still arriving (a partial first render) a missing value is "loading", never "No data"
const LOADING = '<span class="ps-load" role="status" aria-label="Loading forecast"></span>';
const title = w => (w || '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

/** The header of PirateCast's chart card: the selected rating (big number + label, colour-coded, a
 *  moon at night) or, in Waves, the wave height and surface; on the right the viewed day's best
 *  session as a button. Every slot is always present so nothing moves while the time changes.
 *  s: the selected sample (with .night); mode: 'score' | 'waves'; best: { text, score } or null */
export function renderSel(el, cond, s, { label, mode, best = null, open = false }) {
  let main;
  const loading = !!cond._pending?.length;
  if (mode === 'waves') {
    const q = surfaceQuality(cond.spot.profile?.shoreFacingDeg ?? null, s.wind, s.waves);
    main = s.waves && Number.isFinite(s.waves.ft)
      ? `<b class="ps-big">${s.waves.ft.toFixed(1)}</b><span class="ps-u">ft</span>${q ? `<span class="ps-l sf-t-${q.cls}">${SURFACE[q.cls].label}</span>` : ''}`
      : loading ? LOADING : '<span class="ps-na">No wave data</span>';
  } else if (cond.score.reason === 'not-configured') main = '<span class="ps-na">Not rated yet</span>';
  else if (s.score == null) main = loading ? LOADING : `<span class="ps-na">${s.missing?.includes('waves') ? 'No wave data' : 'No data'}</span>`;
  else main = `<b class="ps-big tone-${s.tone}${s.confidence === 'low' ? ' low' : ''}">${s.score.toFixed(1)}</b><span class="ps-l tone-${s.tone}">${esc(title(s.label))}</span>`;
  el.className = `pc-sel${s.night ? ' night' : ''}`;
  el.setAttribute('aria-label', label || '');
  const more = `<button type="button" class="ps-more" aria-expanded="${open}" aria-controls="score" aria-label="Score details"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg></button>`;
  el.innerHTML = `<span class="ps-main">${main}<span class="ps-moon"${s.night ? '' : ' hidden'}>${MOON}</span>${more}</span>`
    + (best ? `<button type="button" class="ps-best" aria-label="Best session ${esc(best.text)}, ${best.score.toFixed(1)} — show it"><span>Best</span>${esc(best.text)}</button>` : '<span class="ps-best ps-none" aria-hidden="true"></span>');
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
  const words = v && v.kind === 'breaking' && Number.isFinite(v.ft) ? sizeWords(v.ft) : '';
  // the environment at the selected time, as two cards (like Ocean Metrics): wind speed + where it comes
  // from and how it meets this beach; wave height + period + direction. Display only — these readings
  // feed the ratings exactly as before. Fixed lines (no wrapping) so the cards never change height.
  const gust = w && Number.isFinite(w.gustMph) && Number.isFinite(w.mph) && w.gustMph >= w.mph + 3 ? `gusts ${Math.round(w.gustMph)}` : '';
  const calm = w && Number.isFinite(w.mph) && w.mph < 1;
  const wv = w && Number.isFinite(w.mph) ? (calm ? '<b>Calm</b>' : `<b>${Math.round(w.mph)}</b><span class="u">mph</span>`) : '<b class="na">–</b>';
  const wsub = [hasW ? compass(w.fromDeg) : '', relation && relation !== 'calm' && hasW ? REL[relation] : '', gust].filter(Boolean).join(' · ');
  const vv = v && Number.isFinite(v.ft) ? `<b>${v.ft.toFixed(1)}</b><span class="u">ft</span>${v.periodS ? `<b class="pe-p">${Math.round(v.periodS)}</b><span class="u">s</span>` : ''}` : '<b class="na">–</b>';
  const vsub = [hasV ? compass(v.fromDeg) : '', words].filter(Boolean).join(' · ');
  el.innerHTML = `<div class="pc-card pe-card pe-wind"><div class="pe-k"><i class="pd-sw wind rel-${relation || 'none'}"></i>Wind</div><div class="pe-v">${wv}</div><div class="pe-s rel-${relation || 'none'}">${esc(wsub) || '&nbsp;'}</div>${svg}</div>`
    + `<div class="pc-card pe-card pe-waves"><div class="pe-k"><i class="pd-sw wave"></i>Waves</div><div class="pe-v">${vv}</div><div class="pe-s">${esc(vsub) || '&nbsp;'}</div></div>`;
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

/** The sport control: a compact dropdown at the start of the beach row. The button names the sport
 *  shown (Skim by default); the menu lists Skim · Body · Surf, each with its rating at the selected time
 *  (s: the selected raw sample with .sports, or null while loading), the best one right now marked.
 *  Choosing one changes which existing score the page shows. */
export function renderSportMenu(btn, menu, s, sport) {
  const r = s?.sports || null, cur = SPORTS.find(x => x.key === sport) || SPORTS[0];
  const name = btn.querySelector('.sport-name');
  if (name.textContent !== cur.name) name.textContent = cur.name;
  btn.setAttribute('aria-label', `Rating shown: ${cur.long}. Change sport`);
  menu.innerHTML = SPORTS.map(x => {
    const q = r?.[x.key], best = r?.best?.sport === x.key, on = x.key === sport;
    return `<button type="button" role="menuitemradio" data-sport="${x.key}" aria-checked="${on}" aria-label="${x.long}${q ? ' ' + q.score.toFixed(1) : ''}${best ? ', best right now' : ''}">`
      + `<span class="sm-n">${x.long}</span>${best ? '<i class="sm-best">Best now</i>' : ''}${q ? `<b class="tone-${q.tone}">${q.score.toFixed(1)}</b>` : '<b class="sm-na">–</b>'}</button>`;
  }).join('');
}
