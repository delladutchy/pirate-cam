// Ocean Metrics. Follows the selected beach and the app's ONE shared time (the Score and Tide sheets' hour
// steps, the graphs): taps on its charts report a time to the app exactly like the other graphs do — no own
// time state, no network on interaction.
//
// On the page: three readings, Waves · Wind · Water (`tilesEl`), each a button. They open ONE view (a sheet,
// `el`), at that reading's part; the whole dashboard is in it, in three parts, each starting with a sentence:
//   Waves   swell (satellite inset with each swell's arrow + rows), wave power near the beach vs offshore with
//           its chart, each tracked swell's height over the same span
//   Wind    the wind at the beach (arrow over the satellite inset, speed · gusts · direction · how it meets
//           this beach), its forecast over the same span, surface and pressure
//   Water   water temperature (with its last 3 days at the buoy), water level vs the tide tables
//   then Directional spectrum and Advanced metrics (collapsed: the technical readings and sources).
// One level deeper (in the same sheet, with Back to where it was): the swell and wind insets open a large
// compass (js/ui/omzoom.js), the water temperature opens its last 3 days.
// The dashboard is drawn only while its sheet is open (`isOpen`); the readings on the page always.
// One color per tracked swell system everywhere; local wind sea is neutral grey. Nothing here enters a rating.
import { oceanMetrics, oceanSeries } from '../engine/oceanmetrics.js';
import { systemsAt, colorMeasured } from '../engine/swelltrack.js';
import { directionalSpectrum, simulateSets } from '../engine/dirspec.js';
import { buoyDetail } from '../data/noaa.js';
import { daylightRanges } from '../engine/sun.js';
import { BUOYS } from '../config/buoys.js';
import { BASE } from '../map/provider.js';
import { OCEAN_METRICS_CONFIG as CFG } from '../config/oceanmetrics.js';
import { compass, esc, time } from './format.js';
import { windRelation } from '../engine/score.js';
import { sizeWords } from '../engine/surf.js';
import { swellZoomHTML, windZoomHTML, waterZoomHTML, zoomFrame, dayMarks, waterAt } from './omzoom.js';

const FT = 3.28084, HOUR = 3600e3, MIN = 60e3;
export const SWELL_COLORS = ['#6cb8ff', '#ff9f6e', '#b79cff', '#5fd3bc', '#f2d16b', '#ff7fb0'];
export const WIND_SEA_COLOR = '#8a96a3';
export const colorOf = c => (c == null ? 'var(--muted)' : c < 0 ? WIND_SEA_COLOR : SWELL_COLORS[c % SWELL_COLORS.length]);
const finite = Number.isFinite;
const fmt = (x, d = 1) => (finite(x) ? x.toFixed(d) : '–');
const ftOf = m => (finite(m) ? (m * FT).toFixed(1) : '–');
const pct = x => (finite(x) ? `${Math.round(x * 100)}%` : '–');
const TAG = { obs: '<i class="omx-tag live">Live</i>', model: '<i class="omx-tag fc">Model</i>', est: '<i class="omx-tag est">Est.</i>' };
const D2R = Math.PI / 180;
const pt = (cx, cy, rad, deg) => [cx + rad * Math.sin(deg * D2R), cy - rad * Math.cos(deg * D2R)];
// direction arrow: points the way the swell TRAVELS (from + 180), like Surfline's swell arrows
const ARROW = fromDeg => `<svg class="omx-ar" viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${Math.round(fromDeg + 180)}deg)"><path d="M12 2.5 19 20.5 12 16.6 5 20.5Z" fill="currentColor"/></svg>`;
const NY = 'America/New_York';
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'short' });
const hmFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
const hourNum = t => +hmFmt.formatToParts(t).find(p => p.type === 'hour').value % 24;
const shortHour = t => { const h = hourNum(t); return h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`; };
const shortTime = d => time(d).replace(':00', '').replace(' AM', 'a').replace(' PM', 'p');
/** local (New York) midnight at or before t */
function midnight(t) {
  const d = new Date(t), p = Object.fromEntries(hmFmt.formatToParts(d).map(x => [x.type, x.value]));
  return +d - ((+p.hour % 24) * 60 + +p.minute) * MIN - d.getUTCSeconds() * 1000 - d.getUTCMilliseconds();
}

/** Plain words for a wave system. */
export function kindWord(c) {
  if (!c) return '';
  if (c.kind === 'wind sea') return 'wind sea';
  return c.tpS >= 11 ? 'groundswell' : c.tpS >= 8 ? 'swell' : 'short-period swell';
}

// ---------------- satellite inset (static tiles from the map's own imagery provider) ----------------
// Zoom 12 (~10 m imagery, ~4.5 km across the inset) shows the beach and its coastline clearly.
const Z = 12, TILE = 256;
const tileXY = (lat, lon) => { const n = 2 ** Z, y = Math.log(Math.tan(Math.PI / 4 + lat * D2R / 2)); return [(lon + 180) / 360 * n, (1 - y / Math.PI) / 2 * n]; };
const INSET = 148, BX = INSET / 2, BY = INSET / 2;   // the beach at the centre of the compass
/** The satellite tiles behind the swell arrows: built once per beach; images load lazily and never block. */
export function insetTiles(spot, size = INSET) {
  if (!finite(spot?.lat) || !finite(spot?.lon)) return '';
  const [fx, fy] = tileXY(spot.lat, spot.lon);
  const ox = fx * TILE - BX, oy = fy * TILE - BY;           // world pixel of the inset's top-left
  const tx0 = Math.floor(ox / TILE), ty0 = Math.floor(oy / TILE), tx1 = Math.floor((ox + size) / TILE), ty1 = Math.floor((oy + size) / TILE);
  let h = '';
  for (let x = tx0; x <= tx1; x++) for (let y = ty0; y <= ty1; y++)
    h += `<img src="${BASE.url.replace('{z}', Z).replace('{x}', x).replace('{y}', y)}" alt="" decoding="async" fetchpriority="low" draggable="false" onerror="this.remove()" style="left:${Math.round(x * TILE - ox)}px;top:${Math.round(y * TILE - oy)}px">`;
  return h;
}
/** Swell arrows over the inset: from where each swell comes, aimed at the beach; longer = bigger. */
export function insetArrows(comps, size = INSET) {
  const hmax = Math.max(...comps.map(k => k.hsM || 0), 0.01), RING = size * 0.4, R = RING - 2;
  let svg = `<svg viewBox="0 0 ${size} ${size}" class="omx-satsvg" aria-hidden="true"><circle class="ring" cx="${BX}" cy="${BY}" r="${RING}"/>`;
  for (const [d, l] of [[0, 'N'], [90, 'E'], [180, 'S'], [270, 'W']]) { const [x, y] = pt(BX, BY, RING + 7, d); svg += `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}">${l}</text>`; }
  comps.slice().reverse().forEach(k => {
    if (!finite(k.fromDeg)) return;
    const q = Math.sqrt((k.hsM || 0) / hmax), len = 18 + (R - 28) * q, w = 3 + 2.5 * q;
    const [sx, sy] = pt(BX, BY, Math.min(R, len + 10), k.fromDeg), [ex, ey] = pt(BX, BY, 10, k.fromDeg);
    const [hx1, hy1] = pt(ex, ey, 9 + w, k.fromDeg - 28), [hx2, hy2] = pt(ex, ey, 9 + w, k.fromDeg + 28);
    svg += `<g style="color:${colorOf(k.color)}"><line x1="${sx.toFixed(1)}" y1="${sy.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke-width="${w.toFixed(1)}"/><path d="M${ex.toFixed(1)} ${ey.toFixed(1)}L${hx1.toFixed(1)} ${hy1.toFixed(1)}L${hx2.toFixed(1)} ${hy2.toFixed(1)}Z"/></g>`;
  });
  return svg + `<circle class="spot" cx="${BX}" cy="${BY}" r="4.5"/></svg>`;
}

// ---------------- directional spectrum (canvas) ----------------
const RAMP = [[17, 22, 27], [22, 60, 92], [27, 120, 150], [92, 186, 170], [214, 224, 140], [255, 248, 220]];
function ramp(x) { const v = Math.max(0, Math.min(1, x)) * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(v)), f = v - i; return RAMP[i].map((a, k) => Math.round(a + (RAMP[i + 1][k] - a) * f)); }
const T_MIN = 2, T_MAX = 20, rOfT = (T, R) => R * (Math.min(T_MAX, Math.max(T_MIN, T)) - T_MIN) / (T_MAX - T_MIN);
export function drawSpectrum(canvas, ds, { facing = null, marks = [] } = {}) {
  const css = canvas.clientWidth || 280, dpr = (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1) || 1;
  canvas.width = Math.round(css * dpr); canvas.height = Math.round(css * dpr);
  const g = canvas.getContext('2d'); if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, css, css);
  const c = css / 2, R = css / 2 - 22;
  g.fillStyle = 'rgb(17,22,27)'; g.beginPath(); g.arc(c, c, R, 0, 2 * Math.PI); g.fill();
  // cells: radius = period (long periods outward), angle = direction the waves come FROM (N up)
  const P = ds.periods, step = ds.dirs[1] - ds.dirs[0];
  for (let i = 0; i < P.length; i++) {
    const row = ds.S[i]; if (!row) continue;
    const Ti = P[i], Tin = i > 0 ? (Ti + P[i - 1]) / 2 : Ti * 1.04, Tout = i < P.length - 1 ? (Ti + P[i + 1]) / 2 : Ti * 0.96;
    const r0 = rOfT(Math.min(Tin, Tout), R), r1 = rOfT(Math.max(Tin, Tout), R);
    if (r1 <= r0) continue;
    for (let k = 0; k < row.length; k++) {
      const q = row[k] / ds.max; if (q < 0.03) continue;           // below 3 % of the peak: within noise
      const v = Math.pow(q, 0.7);
      const [rr, gg, bb] = ramp(v);
      g.fillStyle = `rgb(${rr},${gg},${bb})`;
      const a0 = (ds.dirs[k] - step / 2 - 90) * D2R, a1 = (ds.dirs[k] + step / 2 - 90) * D2R;
      g.beginPath(); g.arc(c, c, r1, a0, a1); g.arc(c, c, r0, a1, a0, true); g.closePath(); g.fill();
    }
  }
  // rings + labels
  g.strokeStyle = 'rgba(220,229,235,.16)'; g.lineWidth = 1; g.fillStyle = 'rgba(220,229,235,.55)'; g.font = '10px -apple-system,system-ui,sans-serif'; g.textAlign = 'center';
  for (const T of [5, 8, 12, 16]) { const r = rOfT(T, R); g.beginPath(); g.arc(c, c, r, 0, 2 * Math.PI); g.stroke(); g.fillText(`${T}s`, c + 1, c - r + 11); }
  for (const [d, l] of [[0, 'N'], [90, 'E'], [180, 'S'], [270, 'W']]) { const [x, y] = pt(c, c, R + 12, d); g.fillText(l, x, y + 3.5); }
  if (finite(facing)) { // coastline + sea direction
    const [ax, ay] = pt(c, c, R, facing + 90), [bx, by] = pt(c, c, R, facing - 90);
    g.setLineDash([4, 4]); g.strokeStyle = 'rgba(217,200,160,.6)'; g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke(); g.setLineDash([]);
    const [lx, ly] = pt(c, c, R * 0.35, facing + 180); g.fillStyle = 'rgba(217,200,160,.75)'; g.fillText('beach', lx, ly + 3);
  }
  for (const m of marks) { // dominant systems
    if (!finite(m.tpS) || !finite(m.fromDeg)) continue;
    const [x, y] = pt(c, c, rOfT(m.tpS, R), m.fromDeg);
    g.strokeStyle = m.col; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 9, 0, 2 * Math.PI); g.stroke();
    g.fillStyle = m.col; g.font = '600 10px -apple-system,system-ui,sans-serif'; g.fillText(String(m.n), x, y - 12);
  }
}


// ---------------- the readings on the page, and each part's opening sentence ----------------
const REL_WORD = { offshore: 'offshore', 'cross-shore': 'cross-shore', onshore: 'onshore', calm: 'calm' };
const REL_SAYS = {
  offshore: 'blowing from the land out to sea, which smooths the waves',
  'cross-shore': 'blowing along the beach',
  onshore: 'blowing from the sea onto the beach, which roughens the surface',
};
const waterWord = f => (f < 50 ? 'very cold' : f < 58 ? 'cold' : f < 65 ? 'cool' : f < 72 ? 'mild' : 'warm');
const cap = w => (w ? w[0].toUpperCase() + w.slice(1) : '');
/** What the three page readings show and what each part of the sheet opens with, for the selected sample
 *  `s` (r.timeline sample) and the metrics `m` (oceanMetrics). Missing values stay missing. */
export function glanceParts(r, s, m, { isNow = true, label = 'Now', future = [] } = {}) {
  const facing = r?.spot?.profile?.shoreFacingDeg ?? null, at = isNow ? '' : `At ${label}: `;
  const out = {};
  // waves: the beach's wave height (the same value as the score uses), its period and direction
  const v = s?.waves, C = m?.waves?.components || [], main = C[0] || null;
  const ft = v && finite(v.ft) ? v.ft : null, per = v && finite(v.periodS) ? Math.round(v.periodS) : null;
  const vdir = finite(v?.fromDeg) ? v.fromDeg : finite(main?.fromDeg) ? main.fromDeg : null;
  const tr = m?.trend;
  out.waves = ft == null ? { v: null, s: 'not available', aria: 'Waves not available', take: `${at}No wave forecast for this time.` } : {
    v: `${ft.toFixed(1)}<u>ft</u>`, dir: vdir,
    s: [per ? `${per} s` : '', vdir != null ? compass(vdir) : ''].filter(Boolean).join(' · ') || sizeWords(ft),
    aria: `Waves ${ft.toFixed(1)} feet${per ? ` every ${per} seconds` : ''}${vdir != null ? ` from ${compass(vdir)}` : ''}`,
    take: `${at}About <b>${ft.toFixed(1)} ft</b> at the beach (${sizeWords(ft)})${per ? `, every ${per} s` : ''}.`
      + (main ? ` Mostly ${kindWord(main)} from the ${compass(main.fromDeg)}${C.length === 2 ? ', plus a smaller one' : C.length > 2 ? `, plus ${C.length - 1} smaller ones` : ''}.` : '')
      + (tr ? ` Wave power is ${tr.word} over the next ${tr.hours} h.` : ''),
  };
  // wind: speed, gusts, direction and how it meets this beach
  const w = s?.wind, mph = w && finite(w.mph) ? Math.round(w.mph) : null;
  const rel = windRelation(facing, w), gust = w && finite(w.gustMph) && w.gustMph > w.mph + 0.5 ? Math.round(w.gustMph) : null;
  let later = '';
  if (mph != null && future.length) {   // the next 6 h: a clear change in speed is worth a sentence
    const nx = future.filter(x => x.wind && finite(x.wind.mph) && new Date(x.t).getUTCMinutes() === 0 && +x.t > +(s.t || 0) && +x.t <= +(s.t || 0) + 6 * HOUR);
    const lo = nx.reduce((a, x) => (!a || x.wind.mph < a.wind.mph ? x : a), null), hi = nx.reduce((a, x) => (!a || x.wind.mph > a.wind.mph ? x : a), null);
    if (lo && mph - lo.wind.mph >= Math.max(4, 0.3 * mph)) later = ` Lighter by ${time(new Date(lo.t)).replace(':00', '')} (${Math.round(lo.wind.mph)} mph).`;
    else if (hi && hi.wind.mph - mph >= Math.max(4, 0.3 * mph)) later = ` Stronger by ${time(new Date(hi.t)).replace(':00', '')} (${Math.round(hi.wind.mph)} mph).`;
  }
  const surf = m?.surface;
  out.wind = mph == null ? { v: null, s: 'not available', aria: 'Wind not available', take: `${at}No wind reading or forecast for this time.` } : {
    v: mph < 1 ? 'Calm' : `${mph}<u>mph</u>`, dir: mph >= 1 && finite(w.fromDeg) ? w.fromDeg : null, rel: rel || 'none',
    s: mph < 1 ? 'calm' : [finite(w.fromDeg) ? compass(w.fromDeg) : '', rel && rel !== 'calm' ? (rel === 'cross-shore' ? 'cross' : REL_WORD[rel]) : ''].filter(Boolean).join(' '),
    aria: `Wind ${mph < 1 ? 'calm' : `${finite(w.fromDeg) ? compass(w.fromDeg) + ' ' : ''}${mph} miles per hour`}${rel && rel !== 'calm' ? `, ${REL_WORD[rel]}` : ''}`,
    take: mph < 1 ? `${at}<b>Calm.</b>${later}` : `${at}<b>${finite(w.fromDeg) ? compass(w.fromDeg) + ' ' : ''}${mph} mph</b>${gust ? `, gusts ${gust}` : ''}`
      + (rel && REL_SAYS[rel] ? ` — ${REL_WORD[rel]}: ${REL_SAYS[rel]}` : rel === 'calm' ? ' — light' : '')
      + `.${surf ? ` Surface: ${surf.label.toLowerCase()} (estimate).` : ''}${later}`,
  };
  // water: the latest reading (water is measured, not forecast)
  const wt = r?.current?.water, f = wt && finite(wt.f) ? Math.round(wt.f) : null, tdF = m?.sst?.trend?.dF;
  const L = m?.waterLevel;
  out.water = f == null ? { v: null, s: 'not available', aria: 'Water temperature not available', take: 'No recent water temperature reading.' } : {
    v: `${f}<u>°F</u>`, s: finite(tdF) && Math.abs(tdF) >= 0.1 ? `${tdF > 0 ? '+' : '−'}${Math.abs(tdF).toFixed(1)}° in 24 h` : waterWord(f),
    aria: `Water ${f} degrees, ${waterWord(f)}`,
    take: `<b>${f} °F — ${waterWord(f)}.</b>`
      + (wt.t && finite(+new Date(wt.t)) ? ` Measured ${wt.where ? `at ${esc(wt.where)} ` : ''}at ${time(new Date(wt.t))}.` : '')
      + (finite(tdF) && Math.abs(tdF) >= 0.1 ? ` ${tdF > 0 ? 'Up' : 'Down'} ${Math.abs(tdF).toFixed(1)}° in the last ${m.sst.trend.hours} h.` : '')
      + (isNow && L && finite(L.ft) && Math.abs(L.ft) >= 0.1 ? ` The sea is ${Math.abs(L.ft).toFixed(1)} ft ${L.ft > 0 ? 'above' : 'below'} the tide tables right now.` : '')
      + (isNow ? '' : ' Water is measured, not forecast: this is the latest reading.'),
  };
  return out;
}

// ---------------- the panel ----------------
const NEAR_COLOR = '#5fd3e6', OFF_COLOR = '#c7d0d9';
const SPAN_SEG = '<div class="omx-seg" role="group" aria-label="Chart span"><button type="button" data-span="24h">Day</button><button type="button" data-span="multi">5 days</button></div>';
const TILE_CHEV = '<svg class="gl-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg>';
/** A wind arrow over the satellite inset: from where the wind comes, through the beach, the way it blows. */
function windArrow(fromDeg, rel, size = INSET) {
  const RING = size * 0.4;
  let svg = `<svg viewBox="0 0 ${size} ${size}" class="omx-satsvg" aria-hidden="true"><circle class="ring" cx="${BX}" cy="${BY}" r="${RING}"/>`;
  for (const [d, l] of [[0, 'N'], [90, 'E'], [180, 'S'], [270, 'W']]) { const [x, y] = pt(BX, BY, RING + 7, d); svg += `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}">${l}</text>`; }
  if (finite(fromDeg)) {
    const [sx, sy] = pt(BX, BY, RING - 4, fromDeg), [ex, ey] = pt(BX, BY, RING - 16, fromDeg + 180);
    const [hx1, hy1] = pt(ex, ey, 13, fromDeg + 180 - 152), [hx2, hy2] = pt(ex, ey, 13, fromDeg + 180 + 152);
    svg += `<g class="wi-arw rel-${rel || 'none'}"><line x1="${sx.toFixed(1)}" y1="${sy.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke-width="5"/><path d="M${ex.toFixed(1)} ${ey.toFixed(1)}L${hx1.toFixed(1)} ${hy1.toFixed(1)}L${hx2.toFixed(1)} ${hy2.toFixed(1)}Z"/></g>`;
  }
  return svg + `<circle class="spot" cx="${BX}" cy="${BY}" r="4.5"/></svg>`;
}
/** The water temperature at the buoy over its last 3 days (rows [[ms, °C]]), as a small line. */
function waterSVG(rows, W) {
  const P = rows.map(([t, c]) => [t, c * 9 / 5 + 32]);
  if (P.length < 4) return '';
  const H = 120, L = 30, Rp = 8, top = 16, bot = H - 18, a = P[0][0], b = P.at(-1)[0];
  const vs = P.map(p => p[1]), lo = Math.floor(Math.min(...vs) - 0.5), hi = Math.ceil(Math.max(...vs) + 0.5);
  const X = t => L + (t - a) / Math.max(1, b - a) * (W - L - Rp), Y = v => bot - (v - lo) / Math.max(1, hi - lo) * (bot - top);
  const d = P.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join('');
  let h = `<svg viewBox="0 0 ${W} ${H}" class="omx-svg" preserveAspectRatio="none" role="img" aria-label="Water temperature at the buoy, last 3 days, ${Math.round(vs[0])} to ${Math.round(vs.at(-1))} degrees">`;
  for (const v of [lo, Math.round((lo + hi) / 2), hi]) h += `<line class="grid" x1="${L}" x2="${W - Rp}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="ty" x="${L - 5}" y="${(Y(v) + 3.5).toFixed(1)}">${v}°</text>`;
  h += dayMarks(a, b, X, top, bot, H, L, W - Rp);
  h += `<path class="wt-ar" d="${d}L${X(b).toFixed(1)} ${bot}L${X(a).toFixed(1)} ${bot}Z"/><path class="wt-ln" d="${d}"/><circle class="wt-now" cx="${X(b).toFixed(1)}" cy="${Y(P.at(-1)[1]).toFixed(1)}" r="3.4"/></svg>`;
  return h;
}

// el: the dashboard (in its sheet); tilesEl: the three readings on the page; whenEl: the page's time label;
// isOpen(): whether the dashboard is on screen (it is drawn only then); onOpen(part): a reading was tapped.
export function createOceanPanel(el, { onPick, tilesEl = null, whenEl = null, isOpen = () => true, onOpen = null, sheet = null, onView = null } = {}) {
  if (!el) return { render() {}, reset() {}, show() {}, title: null };
  const DEEP = `<details class="omx-more" data-k="specD"><summary><span>Directional spectrum</span><em data-k="specSum"></em></summary><div class="omx-spec" data-k="spec"></div></details>
<details class="omx-more" data-k="advD"><summary><span>Advanced metrics</span><em>energy · sets · buoy vs model · sources</em></summary><div class="omx-adv" data-k="adv"></div></details>`;
  let span = '24h'; try { span = localStorage.getItem('pv:omxSpan') === 'multi' ? 'multi' : '24h'; } catch { /* private mode */ }
  el.innerHTML = `<nav class="om-jump" aria-label="Parts of Ocean Metrics"><button type="button" data-jump="waves">Waves</button><button type="button" data-jump="wind">Wind</button><button type="button" data-jump="water">Water</button></nav>
<section class="om-sec" data-sec="waves" aria-labelledby="omsWaves"><h3 class="om-sh" id="omsWaves">Waves</h3><p class="om-take" data-k="takeWaves"></p>
<div class="omx-grid">
  <section class="omx-card omx-swc" aria-label="Swell">
    <header class="omx-ch"><h4>Swell</h4><button type="button" class="omx-i" data-info="sw" aria-expanded="false" aria-label="About the swell card">i</button></header>
    <div class="omx-swb"><button type="button" class="omx-inset omx-zbtn" data-k="inset" data-zoom="swell" aria-label="Swell directions: open a larger view"><span class="omx-sat" data-k="tiles"></span><span data-k="arrows"></span><span class="omx-zic" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M7 1.8h3.2V5M5 10.2H1.8V7M10.2 1.8 6.9 5.1M1.8 10.2l3.3-3.3"/></svg></span></button><ul class="omx-swl" data-k="list"></ul></div>
    <p class="omx-cons" data-k="mix"></p>
    <div class="omx-info" data-k="swInfo" hidden></div>
  </section>
  <section class="omx-card omx-enc" aria-label="Wave power near the beach and offshore">
    <header class="omx-ch omx-vals" data-k="vals"></header>
    <div class="omx-chart" data-k="enChart"></div><div class="omx-leg" data-k="enLeg"></div>
    <div class="omx-info" data-k="pwInfo" hidden></div>
    <div class="omx-info omx-warn" data-k="ckInfo" hidden></div>
  </section>
</div>
<section class="omx-card omx-stc" aria-label="Swells over time">
  <header class="omx-ch"><h4>Swells</h4>${SPAN_SEG}</header>
  <div class="omx-chart omx-st" data-k="stChart"></div><div class="omx-leg" data-k="stLeg"></div>
</section>
</section>
<section class="om-sec" data-sec="wind" aria-labelledby="omsWind"><h3 class="om-sh" id="omsWind">Wind</h3><p class="om-take" data-k="takeWind"></p>
<section class="omx-card omx-wic" aria-label="The wind at the beach">
  <header class="omx-ch"><h4>At the beach</h4></header>
  <div class="omx-swb"><button type="button" class="omx-inset omx-zbtn" data-k="wInset" data-zoom="wind" aria-label="Wind direction: open a larger view"><span class="omx-sat" data-k="wTiles"></span><span data-k="wArrow"></span><span class="omx-zic" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M7 1.8h3.2V5M5 10.2H1.8V7M10.2 1.8 6.9 5.1M1.8 10.2l3.3-3.3"/></svg></span></button><ul class="omx-wl" data-k="wList"></ul></div>
  <p class="omx-cons omx-src" data-k="wSrc"></p>
</section>
<section class="omx-card omx-stc" aria-label="Wind over time">
  <header class="omx-ch"><h4>Wind &amp; gusts</h4>${SPAN_SEG}</header>
  <div class="omx-chart omx-wi" data-k="wiChart"></div><div class="omx-leg" data-k="wiLeg"></div>
</section>
<div class="omx-cond" data-k="condWind"></div>
</section>
<section class="om-sec" data-sec="water" aria-labelledby="omsWater"><h3 class="om-sh" id="omsWater">Water</h3><p class="om-take" data-k="takeWater"></p>
<div class="omx-cond" data-k="condWater"></div>
<section class="omx-card omx-wtc" data-k="wtCard" aria-label="Water temperature, the last 3 days" hidden>
  <header class="omx-ch"><h4>Water temperature · last 3 days</h4><button type="button" class="omx-hist" data-zoom="water">History<svg class="gl-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg></button></header>
  <div class="omx-chart omx-wt" data-k="wtChart"></div><p class="omx-cons omx-src" data-k="wtSrc"></p>
</section>
</section>
<section class="om-sec om-tech" aria-labelledby="omsTech"><h3 class="om-sh" id="omsTech">Technical readings &amp; sources</h3>${DEEP}</section>`;
  const $k = k => el.querySelector(`[data-k="${k}"]`);
  // the readings on the page: built once; their words change in place
  if (tilesEl) tilesEl.innerHTML = ['waves', 'wind', 'water'].map(k => `<button type="button" class="om-tile ot-${k}" data-om="${k}" aria-haspopup="dialog" disabled><span class="ot-k">${cap(k)}${TILE_CHEV}</span><span class="ot-v"><span class="ps-load"></span></span><span class="ot-s"></span></button>`).join('');
  tilesEl?.addEventListener('click', e => { const b = e.target.closest('[data-om]'); if (b && !b.disabled) onOpen?.(b.dataset.om, b); });
  let setsCache = { t: null, v: null }, tilesFor = '', chartKey = '', geo = null, last = null, detail = null, detailBuoy = null, detailAt = 0, detailState = 'idle', hl = null, raf = 0, specKey = '';

  // ---- theme: follows the ocean map's Dark / Light choice ----
  let themeObs = null;
  const section = tilesEl?.closest('section') || el;
  const themed = l => { section.classList.toggle('omx-light', l); el.classList.toggle('omx-light', l); };
  function syncTheme() {
    const w = document.querySelector('.om-wrap');
    let light = w ? w.classList.contains('om-light') : false;
    if (!w) try { light = JSON.parse(localStorage.getItem('pv:ocean') || '{}')?.theme === 'light'; } catch { /* private mode */ }
    themed(light);
    if (w && !themeObs && typeof MutationObserver === 'function') { themeObs = new MutationObserver(() => themed(w.classList.contains('om-light'))); themeObs.observe(w, { attributes: true, attributeFilter: ['class'] }); }
  }

  // ---- shared-time picking on the charts (reports to the app; no own time state, no network) ----
  const GEO = { enChart: 'en', stChart: 'st', wiChart: 'wi' };
  for (const k of Object.keys(GEO)) {
    const box = $k(k); let drag = false;
    const tAt = e => { const G = geo && geo[GEO[k]]; if (!G) return null; const b = box.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * G.W, A = G.a ?? geo.a, B = G.b ?? geo.b; const t = A + (x - geo.L) / (G.W - geo.L - geo.Rp) * (B - A); return new Date(Math.round(Math.max(A, Math.min(B, t)) / (15 * MIN)) * 15 * MIN); };
    box.addEventListener('pointerdown', e => { const t = tAt(e); if (!t || !onPick) return; drag = true; try { box.setPointerCapture?.(e.pointerId); } catch { /* no active pointer */ } onPick(t, { dragging: true }); });
    box.addEventListener('pointermove', e => { if (!drag) return; const t = tAt(e); if (t) onPick(t, { dragging: true }); });
    const end = e => { if (!drag) return; drag = false; const t = tAt(e); if (t) onPick(t, { dragging: false }); };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', () => { drag = false; });
  }
  el.addEventListener('click', e => {
    const z = e.target.closest('[data-zoom]') || (e.target.closest('.omx-wtc .omx-chart') && el.querySelector('.omx-hist'));
    if (z) { openZoom(z.dataset.zoom, z); return; }
    const j = e.target.closest('[data-jump]');
    if (j) { jump(j.dataset.jump, true); return; }
    const info = e.target.closest('[data-info]');
    if (info) { const p = $k(`${info.dataset.info}Info`), open = p.hidden; p.hidden = !open; info.setAttribute('aria-expanded', String(open)); return; }
    const sp = e.target.closest('[data-span]');
    if (sp) { span = sp.dataset.span; try { localStorage.setItem('pv:omxSpan', span); } catch { /* private mode */ } chartKey = ''; if (last) paint(last); return; }
    const row = e.target.closest('[data-i]'); if (!row || !el.contains(row)) return;
    const i = +row.dataset.i; hl = hl === i ? null : i; if (last) paint(last);
  });
  $k('specD').addEventListener('toggle', () => { if ($k('specD').open && last) { specKey = ''; paint(last); } });
  $k('advD').addEventListener('toggle', () => { if ($k('advD').open && last) paint(last); });

  function wantDetail(r) {
    const id = r.spot?.sources?.buoy;
    if (!id || !BUOYS[id]?.directional) return;
    if (detailBuoy === id && (detailState === 'loading' || Date.now() - detailAt < 30 * MIN)) return;
    detailBuoy = id; detailState = 'loading'; detailAt = Date.now();
    Promise.resolve().then(() => buoyDetail(id)).then(d => { if (detailBuoy !== id) return; detail = d; detailState = d ? 'ok' : 'none'; specKey = ''; mFor = null; if (last) update(last); },
      e => { console.warn('ocean metrics: buoy detail unavailable', e?.message); if (detailBuoy !== id) return; detail = null; detailState = 'none'; specKey = ''; mFor = null; if (last) update(last); });
  }

  function render(r, raw, t, { isNow = !t, label = '', range = null, dragging = false } = {}) {
    if (!r || !raw) { el.classList.add('omx-empty'); return; }
    el.classList.remove('omx-empty', 'omx-busy'); el.removeAttribute('aria-busy');
    tilesEl?.classList.remove('omx-busy');
    last = { r, raw, t, isNow, label, range };
    wantDetail(r);
    if (dragging) { if (!raf) raf = requestAnimationFrame(() => { raf = 0; update(last); }); return; }
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    update(last);
  }
  // the page's readings always; the dashboard only while its sheet is open
  let mFor = null, mVal = null;
  function metricsOf(x) {
    if (mFor !== x) { const det = detail && detailBuoy === x.r.spot?.sources?.buoy ? detail : null; mFor = x; mVal = { m: oceanMetrics(x.r, x.raw, { isNow: x.isNow, detail: det }), det }; }
    return mVal;
  }
  function update(x) {
    syncTheme();
    if (whenEl) { const h = x.isNow ? '<i class="omx-live" aria-hidden="true"></i>Now' : esc(x.label); if (whenEl.innerHTML !== h) whenEl.innerHTML = h; }
    const { m } = metricsOf(x);
    const G = glanceParts(x.r, x.raw, m, { isNow: x.isNow, label: x.label, future: x.r.timeline });
    if (tilesEl) for (const k of ['waves', 'wind', 'water']) {
      const b = tilesEl.querySelector(`[data-om="${k}"]`), g = G[k];
      const v = g.v == null ? '–' : (k === 'wind' && finite(g.dir) ? `<svg class="ot-ar" viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${Math.round(g.dir + 180)}deg)"><path d="M12 2.5l6 10h-4v9h-4v-9H6z"/></svg>` : k === 'waves' && finite(g.dir) ? ARROW(g.dir).replace('omx-ar', 'ot-ar') : '') + g.v;
      const vv = b.querySelector('.ot-v'), ss = b.querySelector('.ot-s');
      if (vv.innerHTML !== v) vv.innerHTML = v;
      if (ss.textContent !== g.s) ss.textContent = g.s;
      b.className = `om-tile ot-${k}${k === 'wind' ? ` rel-${g.rel || 'none'}` : ''}${g.v == null ? ' ot-na' : ''}`;
      b.disabled = false;
      b.setAttribute('aria-label', `${g.aria}${x.isNow ? '' : `, at ${x.label}`}. Opens Ocean Metrics at ${cap(k)}.`);
    }
    if (isOpen()) paint(x, G);
  }
  /** Draw the dashboard now (its sheet just opened) and bring `part` into view. */
  let spyOn = null, pin = null;   // pin: the part just jumped to stays marked until the viewer scrolls
  function show(part) {
    if (zoom) closeZoom({ restore: false });
    const sc = el.closest('.sh-body');
    if (sc && spyOn !== sc) {
      spyOn = sc;
      sc.addEventListener('scroll', () => { if (!spyT) spyT = requestAnimationFrame(spy); }, { passive: true });
      for (const ev of ['touchstart', 'wheel', 'keydown']) sc.addEventListener(ev, () => { pin = null; }, { passive: true });
    }
    if (last) { chartKey = ''; specKey = ''; paint(last); }
    jump(part, false);
  }
  function jump(part, smooth) {
    const sec = el.querySelector(`[data-sec="${part}"]`), sc = el.closest('.sh-body');
    if (!sec || !sc) return;
    const nav = el.querySelector('.om-jump');
    const y = part === 'waves' ? 0 : sc.scrollTop + sec.getBoundingClientRect().top - sc.getBoundingClientRect().top - (nav ? nav.offsetHeight : 0) - 6;
    pin = part;
    sc.scrollTo({ top: Math.max(0, y), behavior: smooth && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' });
    mark(part);
  }
  function mark(part) { for (const b of el.querySelectorAll('[data-jump]')) b.setAttribute('aria-current', String(b.dataset.jump === part)); }
  // the part in view is marked in the bar at the top
  let spyT = 0;
  function spy() {
    spyT = 0;
    if (pin) return;
    const sc = el.closest('.sh-body'); if (!sc) return;
    const nav = el.querySelector('.om-jump'), top = sc.getBoundingClientRect().top + (nav ? nav.offsetHeight : 0) + 40;
    let cur = 'waves';
    for (const sec of el.querySelectorAll('[data-sec]')) if (sec.getBoundingClientRect().top <= top) cur = sec.dataset.sec;
    mark(cur);
  }


  // ---- one level deeper: a larger view in place of the dashboard, in the same sheet (Back returns to the same
  //      place in it; the line under the title keeps the beach and the time) ----
  const ZT = { swell: 'Swell direction', wind: 'Wind direction', water: 'Water temperature' };
  let zoom = null, zSel = null, zScroll = 0, zFrom = null, zv = null, zP = null;
  function openZoom(kind, from) {
    const sc = el.closest('.sh-body');
    if (!sheet || !sc || !last || !ZT[kind]) return;
    if (!zv) {
      zv = document.createElement('div'); zv.className = 'om-zoomv'; zv.hidden = true; el.after(zv);
      zv.addEventListener('click', e => {
        const r2 = e.target.closest('[data-zsel]'); if (r2) { zSel = zSel === +r2.dataset.zsel ? null : +r2.dataset.zsel; paintZoom(last); return; }
        const h = e.target.closest('[data-zt]'); if (h && onPick) onPick(new Date(+h.dataset.zt), { dragging: false });
      });
      // the water chart: a finger (or the pointer) along it reads any hour; nothing else moves
      let down = false;
      const read = e => {
        const svg = zv.querySelector('.zw-svg'); if (!svg || !zP) return;
        const q = waterAt(svg, zP, e.clientX); if (!q) return;
        const mk = svg.querySelector('.zw-mk'), dot = svg.querySelector('.zw-dot'), lo = +svg.dataset.lo, hi = +svg.dataset.hi;
        mk.setAttribute('x1', q.x.toFixed(1)); mk.setAttribute('x2', q.x.toFixed(1)); mk.style.opacity = 1;
        if (dot && finite(lo)) { dot.setAttribute('cx', q.x.toFixed(1)); dot.setAttribute('cy', (+svg.dataset.bot - (q.f - lo) / Math.max(1, hi - lo) * (+svg.dataset.bot - +svg.dataset.top)).toFixed(1)); dot.style.visibility = ''; }
        zv.querySelector('.zw-read').innerHTML = `<b>${q.f.toFixed(1)} °F</b> ${esc(dayFmt.format(new Date(q.t)))} ${esc(time(new Date(q.t)))}`;
      };
      zv.addEventListener('pointerdown', e => { if (!e.target.closest('[data-zw]')) return; down = true; read(e); });
      zv.addEventListener('pointermove', e => { if (down || e.pointerType === 'mouse' && e.target.closest('[data-zw]')) read(e); });
      for (const ev of ['pointerup', 'pointercancel']) zv.addEventListener(ev, () => { down = false; });
      sheet.on('closed', () => closeZoom({ restore: false }));
    }
    zScroll = sc.scrollTop; zFrom = from || null; zoom = kind; zSel = null;
    zv.dataset.key = ''; zv.hidden = false; el.hidden = true;
    paintZoom(last);
    sheet.show({ title: ZT[kind] });            // the sheet's body from its top, focus on the title
    sheet.setBack(() => closeZoom(), 'Back to Ocean Metrics');
    onView?.();
  }
  function closeZoom({ restore = true } = {}) {
    if (!zoom) return;
    zoom = null; zP = null;
    if (zv) { zv.hidden = true; zv.innerHTML = ''; zv.dataset.key = ''; }
    el.hidden = false;
    if (!restore) return;
    sheet?.setBack(null);
    onView?.();
    chartKey = ''; specKey = ''; if (last) paint(last);
    const sc = el.closest('.sh-body'); if (sc) sc.scrollTop = zScroll;
    (zFrom?.isConnected ? zFrom : el.querySelector(`[data-zoom]`))?.focus?.({ preventScroll: true });
  }
  function paintZoom(x) {
    if (!zv || !zoom) return;
    const { r, raw, isNow } = x, { m, det } = metricsOf(x), spot = r.spot, facing = spot?.profile?.shoreFacingDeg ?? null;
    const sc = el.closest('.sh-body'), S = Math.max(256, Math.min(380, Math.floor((sc?.clientWidth || 360) - 32)));
    const key = `${zoom}|${spot?.id}|${S}`;
    if (zv.dataset.key !== key) {
      zv.dataset.key = key;
      zv.innerHTML = `<div class="zd-head"></div>${zoom === 'water' ? '' : `<div class="zd-fig">${zoomFrame(S, spot)}</div>`}<div class="zd-after"></div>`;
    }
    let z;
    if (zoom === 'swell') {
      const W = m.waves, C = W?.components || [];
      if (zSel != null && zSel >= C.length) zSel = null;
      const src = !W ? '' : W.componentsSource === 'obs' ? `Measured at buoy ${m.buoy?.id || ''}, ${shortTime(new Date(W.t))}` : `Model: ${W.componentsWhere || W.where || 'NOAA'}`;
      z = swellZoomHTML({ spot, comps: C, facing, colorOf, sel: zSel, size: S, src });
    } else if (zoom === 'wind') {
      const w = raw.wind, cw = r.current?.wind, from = Math.floor(+r.now / HOUR) * HOUR;
      const hours = r.timeline.filter(q => new Date(q.t).getUTCMinutes() === 0 && +q.t >= from && +q.t <= from + 24 * HOUR && q.wind && finite(q.wind.mph)).map(q => ({ t: new Date(q.t), mph: q.wind.mph, gust: q.wind.gustMph, from: q.wind.fromDeg }));
      const src = isNow && cw?.source === 'obs' ? `Measured at ${r.spot?.sources?.obsName || 'the NOAA station'}${cw.t ? `, ${shortTime(new Date(cw.t))}` : ''}` : 'NWS forecast for this time';
      z = windZoomHTML({ spot, wind: w, facing, hours, selT: +(x.t || r.now), size: S, src });
    } else {
      const rows = det?.wtmp, wt = r.current?.water;
      zP = Array.isArray(rows) ? rows.filter(q => finite(q?.[0]) && finite(q?.[1])).map(([t, c]) => [t, c * 9 / 5 + 32]) : null;
      const word = wt && finite(wt.f) ? (wt.f < 50 ? 'Very cold' : wt.f < 58 ? 'Cold' : wt.f < 65 ? 'Cool' : wt.f < 72 ? 'Mild' : 'Warm') : '';
      const src = `${zP && zP.length >= 4 ? `History: buoy ${detailBuoy || ''} (NOAA NDBC), the last 3 days, to ${time(new Date(zP.at(-1)[0]))} (it is updated less often than the latest reading). ` : ''}Latest reading: ${wt?.where || 'NOAA'}${wt?.source === 'obs' ? ' (measured)' : ''}.`;
      z = { head: waterZoomHTML({ rows, now: wt, W: Math.max(260, Math.floor((sc?.clientWidth || 360) - 44)), src, word }), svg: '', after: '' };   // the chart as wide as its card
    }
    const put = (sel, html) => { const n = zv.querySelector(sel); if (!n || n.innerHTML === html) return; const strip = n.querySelector('.zd-hrs'), sx = strip?.scrollLeft; n.innerHTML = html; const s2 = n.querySelector('.zd-hrs'); if (s2 && sx != null) s2.scrollLeft = sx; else if (s2) { const on = s2.querySelector('.on'); if (on) s2.scrollLeft = Math.max(0, on.offsetLeft - 16); } };
    put('.zd-head', z.head); put('.zd-ov', z.svg); put('.zd-after', z.after);
  }

  const near = (P, tt, f = p => p.powerKW) => { let best = null; for (const p of P) if (finite(f(p)) && Math.abs(+p.t - tt) <= 65 * MIN && (!best || Math.abs(+p.t - tt) < Math.abs(+best.t - tt))) best = p; return best; };

  function paint(x, G = null) {
    if (zoom) { paintZoom(x); return; }
    const { r, raw, t, isNow, label } = x;
    const { m, det } = metricsOf(x);
    G ||= glanceParts(r, raw, m, { isNow, label, future: r.timeline });
    $k('takeWaves').innerHTML = G.waves.take; $k('takeWind').innerHTML = G.wind.take; $k('takeWater').innerHTML = G.water.take;
    const series = oceanSeries(r, CFG);
    const facing = r.spot?.profile?.shoreFacingDeg ?? null;
    const W = m.waves, C = W?.components || [];
    const tt = +(t || r.now);

    // ---- buoy vs forecast: a small indicator in the wave-power card, details on tap ----
    const ck = m.check, ckOff = !!(ck && !ck.agree);
    $k('ckInfo').innerHTML = ckOff ? `<p><b>Forecast vs buoy</b> at ${esc(shortTime(ck.t))}: ${[ck.heightOff ? `height ${fmt(ck.modelFt, 1)} ft forecast, ${fmt(ck.buoyFt, 1)} ft measured (${ck.heightPct > 0 ? '+' : ''}${ck.heightPct}%)` : '', ck.swellOff ? `${Math.round(ck.modelSwellShare * 100)}% swell forecast, ${Math.round(ck.buoySwellShare * 100)}% measured` : ''].filter(Boolean).join(' · ')}.</p>` : '';
    if (!ckOff) $k('ckInfo').hidden = true;

    // ---- swell ----
    if (hl != null && hl >= C.length) hl = null;
    const tk = r.spot?.id || '';
    if (tilesFor !== tk) { tilesFor = tk; $k('tiles').innerHTML = ''; $k('wTiles').innerHTML = ''; const sp = r.spot; requestAnimationFrame(() => setTimeout(() => { if (tilesFor === sp.id) { const h = insetTiles(sp); $k('tiles').innerHTML = h; $k('wTiles').innerHTML = h; } }, 0)); }
    $k('arrows').innerHTML = C.length ? insetArrows(C) : '';
    $k('inset').hidden = !C.length || !finite(r.spot?.lat);
    $k('list').innerHTML = C.length ? C.slice(0, 5).map((k, i) => `<li class="omx-sr${hl != null && hl !== i ? ' dim' : ''}" data-i="${i}" style="--c:${colorOf(k.color)}" tabindex="0" aria-label="${esc(`${ftOf(k.hsM)} feet at ${fmt(k.tpS, 0)} seconds from ${compass(k.fromDeg)}${k.kind === 'wind sea' ? ', wind sea' : ''}`)}">`
      + `${ARROW(k.fromDeg)}<span class="hv"><b>${ftOf(k.hsM)}</b><i>ft</i> <b>${fmt(k.tpS, 0)}</b><i>s</i></span>`
      + `<span class="dv">${compass(k.fromDeg)} ${Math.round(k.fromDeg)}°${k.kind === 'wind sea' ? ' <small>wind sea</small>' : ''}</span></li>`).join('')
      : `<li class="omx-none">${W?.limited ? 'Single wave height only for this beach' : 'No swell data for this time'}</li>`;
    const cs = m.swellMix;
    $k('mix').innerHTML = cs ? `Swell mix <b>${esc(cs.word[0].toUpperCase() + cs.word.slice(1))}</b><span>${pct(cs.mainShare)} main swell</span>` : '';
    $k('swInfo').innerHTML = W ? `<p>${W.componentsSource === 'obs' ? `${TAG.obs} Measured at buoy ${esc(m.buoy?.id || '')}, ${esc(shortTime(new Date(W.t)))}` : `${TAG.model} ${esc(W.componentsWhere || W.where || '')}`}.</p>`
      + (finite(W.hsM) && !W.limited ? `<p>All waves together: <b>${ftOf(W.hsM)}ft @ ${fmt(W.tpS, 0)}s</b> (swells add by energy, not height).</p>` : '')
      + `<p>Arrows show where each swell comes from and point the way it travels; longer = bigger.${finite(facing) ? '' : ' Beach orientation is not yet validated here, so no aim values are shown.'}</p>`
      + (cs ? `<p>Swell mix: the main swell's share of the wave energy (one main swell ≥ ${Math.round(CFG.swellMix.clean * 100)}%). It describes the sea's make-up, not how the waves will break. Not a rating.</p>` : '') : '';

    // ---- wave power ----
    const tr = m.trend;
    const pn = near(series.points, tt), po = near(series.offshore || [], tt);
    const big = (cls, name, v, sub) => `<div class="omx-v ${cls}"><div class="n">${name}</div><div class="b">${finite(v) ? fmt(v, v < 10 ? 1 : 0) : '–'}<span class="u">kW/m</span></div><div class="s">${sub || '&nbsp;'}</div></div>`;
    const mix = p => (p && finite(p.windSeaShare) ? `${Math.round((1 - p.windSeaShare) * 100)}% swell · ${Math.round(p.windSeaShare * 100)}% wind sea` : '');
    $k('vals').innerHTML = big('nr', 'Nearshore power', pn?.powerKW, mix(pn)) + big('of', 'Offshore power', po?.powerKW, tr ? `${tr.word === 'building' ? '↗' : tr.word === 'easing' ? '↘' : '→'} ${tr.word}` : '')
      + `<div class="omx-tools">${ckOff ? '<button type="button" class="omx-i omx-ck" data-info="ck" aria-expanded="false" aria-label="Forecast differs from the buoy — details">!</button>' : ''}<button type="button" class="omx-i" data-info="pw" aria-expanded="false" aria-label="About wave power">i</button></div>`;
    el.querySelectorAll('[data-info]').forEach(b => { const box = $k(`${b.dataset.info}Info`); if (box) b.setAttribute('aria-expanded', String(!box.hidden)); });
    $k('pwInfo').innerHTML = (isNow && W?.source === 'obs' && finite(W.powerKW) ? `<p><i class="omx-live" aria-hidden="true"></i> Buoy ${esc(m.buoy?.id || '')} now: <b>${fmt(W.powerKW, W.powerKW < 10 ? 1 : 0)} kW/m</b> (${esc(shortTime(new Date(W.t)))}).</p>` : '')
      + `<p>Wave power: how much wave energy moves toward the coast each second, per metre of wave crest (kW/m).</p>`
      + `<p><i class="ln nr"></i>Near beach: NOAA NWPS ~1 km off the beach. <i class="ln of"></i>Offshore: NOAA GFS-Wave ~32 km out. Both deep-water estimates${isNow && W?.source === 'obs' ? `; Buoy: measured at ${esc(m.buoy?.id || '')} (${m.buoy?.depthM ?? '–'} m deep)` : ''}.</p>`
      + `<p>Surfline's "Wave Energy" (kJ) uses an unpublished formula, so it is not reproduced. Energy density and the formulas: Advanced metrics.</p>`;

    // ---- charts (rebuilt only when what they span changes) ----
    el.querySelectorAll('[data-span]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.span === span)));
    const wide = [Math.round($k('enChart').clientWidth || 600), Math.round($k('stChart').clientWidth || 600), Math.round($k('wiChart').clientWidth || 600)];
    const lastT = Math.max(...series.points.map(p => +p.t), ...(series.offshore || []).map(p => +p.t), +r.now + HOUR);
    // Day: the selected calendar day, midnight to midnight. Earlier hours are drawn from the runs as issued
    // and the buoy's measurements; if today still has no data for its first hours, the chart starts at the
    // first available hour (on a 3-hour boundary) instead of leaving half the card empty.
    const today = midnight(+r.now), day = midnight(tt);
    const firstData = Math.min(...[series.past.points[0], series.past.offshore[0], series.measured[0], series.points[0]].filter(Boolean).map(p => +p.t), +r.now);
    const avail = t0 => (firstData > t0 + 3 * HOUR ? Math.max(t0, Math.floor((firstData - t0) / (3 * HOUR)) * 3 * HOUR + t0) : t0);
    const rg = span === '24h' ? { a: day === today ? avail(day) : day, b: day + 24 * HOUR } : { a: avail(today), b: Math.min(today + 5 * 24 * HOUR, Math.ceil(lastT / HOUR) * HOUR) };
    const key = [r.spot?.id, rg.a, rg.b, +r.now, ...wide, series.points.length, (series.offshore || []).length, series.measured.length, series.past.points.length].join('|');
    if (key !== chartKey) { chartKey = key; buildCharts(r, series, rg, wide); }
    placeMarker(tt, series);
    el.querySelectorAll('.omx-st .sys').forEach(g => { g.classList.toggle('dim', hl != null && C[hl] && +g.dataset.sys !== C[hl].system && !(C[hl].color != null && +g.dataset.col === C[hl].color)); });

    // ---- conditions ----
    const tile = (k, icon, v, u, sub, cls = '') => `<div class="omx-t ${cls}"><div class="omx-k">${icon || ''}${k}</div><div class="omx-tv">${v}${u ? `<span class="omx-u">${u}</span>` : ''}</div><div class="omx-s">${sub || ''}</div></div>`;
    const dash = (k, icon, sub = '', cls = '') => tile(k, icon, '–', '', sub, `omx-na ${cls}`);
    const sst = m.sst, L = m.waterLevel, P = m.pressure, S = m.surface;
    const lastWater = r.current?.water, lastP = r.pressure;
    const ICON = {
      water: '<svg class="omx-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 6.5c1.6 0 1.6-1.3 3.2-1.3s1.6 1.3 3.3 1.3 1.6-1.3 3.2-1.3 1.6 1.3 3.3 1.3M1.5 10.5c1.6 0 1.6-1.3 3.2-1.3s1.6 1.3 3.3 1.3 1.6-1.3 3.2-1.3 1.6 1.3 3.3 1.3"/></svg>',
      level: '<svg class="omx-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v9M5 5l3-3 3 3M2 13.5h12"/></svg>',
      press: '<svg class="omx-ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8.5" r="5.5"/><path d="M8 8.5l2.6-2.4"/></svg>',
      surf: '<svg class="omx-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 10c2.2 0 2.2-2 4.3-2s2.2 2 4.4 2 2.2-2 4.3-2"/></svg>',
    };
    const wtF = sst && !sst.liveOnly && finite(sst.f) ? sst.f : lastWater && finite(lastWater.f) ? Math.round(lastWater.f) : null;
    const wtWhen = lastWater?.t ? `measured ${esc(shortTime(new Date(lastWater.t)))}` : 'latest reading';
    $k('condWater').innerHTML = [
      wtF != null ? `<button type="button" class="omx-t omx-big omx-tbtn" data-zoom="water" aria-label="${esc(`Water temperature ${wtF} degrees, ${wtWhen}. Opens its history.`)}"><span class="omx-k">${ICON.water}Water temp<svg class="gl-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg></span><span class="omx-tv">${wtF}<span class="omx-u">°F</span></span><span class="omx-s">${wtWhen}</span></button>`
        : dash('Water temp', ICON.water, '', 'omx-big'),
      L && finite(L.ft) ? tile('Water level', ICON.level, `${L.source === 'obs' ? '' : '<span class="omx-est" title="Estimated — no recent gauge reading">≈</span>'}${L.ft >= 0 ? '+' : '−'}${Math.abs(L.ft).toFixed(1)}`, 'ft', 'vs tide tables') : dash('Water level', ICON.level),
    ].join('');
    $k('condWind').innerHTML = [
      S ? tile('Surface', ICON.surf, esc(S.label), '', 'estimate · wind & waves', `sf-${S.cls}`) : dash('Surface', ICON.surf),
      P && finite(P.hPa) ? tile('Pressure', ICON.press, P.hPa.toFixed(0), 'hPa', String(P.trend || 'steady').replace('-', ' '))
        : lastP && lastP.status === 'ok' && finite(lastP.hPa) ? tile('Pressure', ICON.press, lastP.hPa.toFixed(0), 'hPa', `latest · ${esc(shortTime(new Date(lastP.t)))}`) : dash('Pressure', ICON.press),
    ].join('');
    // ---- wind at the beach ----
    const w = raw.wind, wrel = windRelation(facing, w), cw = r.current?.wind;
    const wOk = w && finite(w.mph);
    $k('wArrow').innerHTML = windArrow(wOk && w.mph >= 1 ? w.fromDeg : null, wrel);
    $k('wInset').hidden = !finite(r.spot?.lat);
    const wl = (k, v, cls = '') => `<li class="omx-wr${cls}"><span class="k">${k}</span><b>${v}</b></li>`;
    $k('wList').innerHTML = wOk
      ? wl('Speed', w.mph < 1 ? 'Calm' : `${Math.round(w.mph)}<i>mph</i>`) + wl('Gusts', finite(w.gustMph) ? `${Math.round(w.gustMph)}<i>mph</i>` : '–')
        + wl('From', finite(w.fromDeg) && w.mph >= 1 ? `${compass(w.fromDeg)} ${Math.round(w.fromDeg)}°` : '–') + wl('At this beach', wrel ? esc(cap(REL_WORD[wrel])) : '–', ` rel-${wrel || 'none'}`)
      : `<li class="omx-none">No wind for this time</li>`;
    $k('wSrc').innerHTML = isNow && cw?.source === 'obs' ? `<i class="omx-live" aria-hidden="true"></i>Measured at ${esc(r.spot?.sources?.obsName || 'the NOAA station')}${cw.t ? `, ${esc(shortTime(new Date(cw.t)))}` : ''}`
      : `${TAG.model} NWS forecast${isNow ? ' · no recent station reading' : ''}`;
    // ---- water temperature, the last 3 days at the buoy ----
    const wtRows = det?.wtmp, wtOk = Array.isArray(wtRows) && wtRows.length >= 4;
    $k('wtCard').hidden = !wtOk;
    if (wtOk) {
      const W2 = Math.max(260, Math.round($k('wtChart').clientWidth || 600)), k2 = `${detailBuoy}|${wtRows.at(-1)[0]}|${W2}`;
      if ($k('wtChart').dataset.key !== k2) { $k('wtChart').dataset.key = k2; $k('wtChart').innerHTML = waterSVG(wtRows, W2); }
      $k('wtSrc').innerHTML = `${TAG.obs} Measured at buoy ${esc(detailBuoy || '')} (NOAA NDBC), latest ${esc(shortTime(new Date(wtRows.at(-1)[0])))}`;
    }
    // ---- spectrum + advanced ----
    paintSpectrum({ r, isNow, C, facing, det, W }, false);
    let sets = null;
    if (m.advanced?.grouping?.pending && det) {
      if (setsCache.t === det.t) sets = setsCache.v;
      else if ($k('advD').open && setsCache.busy !== det.t) { setsCache.busy = det.t; setTimeout(() => { setsCache = { t: det.t, v: simulateSets(det.bands) }; if (last) paint(last); }, 30); }
    }
    if ($k('advD').open || !$k('adv').innerHTML) $k('adv').innerHTML = advancedHTML(m, { isNow, det, r, sets, open: $k('advD').open });
  }

  function paintSpectrum({ r, isNow, C, facing, det, W: Wnow }, force) {
    const box = $k('spec');
    const id = r.spot?.sources?.buoy;
    const sum = $k('specSum');
    if (!id || !BUOYS[id]?.directional) { sum.textContent = 'not available here'; box.innerHTML = '<p class="omx-fn">No directional buoy near this beach.</p>'; specKey = 'none'; return; }
    if (!isNow) { sum.textContent = 'measured · Now only'; if (specKey !== 'fc') { box.innerHTML = `<p class="omx-msg">Directional spectra are measured, not forecast (buoy ${esc(id)}, hourly). Go back to <b>Now</b> to see the latest.</p>`; specKey = 'fc'; } return; }
    if (!det) { sum.textContent = detailState === 'loading' ? 'loading…' : 'unavailable'; if (specKey !== detailState) { box.innerHTML = `<p class="omx-msg">${detailState === 'loading' ? 'Loading the latest buoy spectrum…' : 'The buoy spectrum is not available right now.'}</p>`; specKey = detailState; } return; }
    const age = Math.round((Date.now() - Date.parse(det.t)) / MIN);
    sum.textContent = `buoy ${id} · ${shortTime(new Date(det.t))}`;
    if (!$k('specD').open && !force) return;
    const k2 = `${id}|${det.t}|${r.spot?.id}|${C.map(c => c.color).join(',')}|${Wnow?.t}`;
    if (k2 === specKey && box.querySelector('canvas')) return;
    specKey = k2;
    const ds = directionalSpectrum(det.bands, { dirStep: 5 });
    const same = W0 => W0 && W0.source === 'obs' && Math.abs(Date.parse(det.t) - +new Date(W0.t)) < 45 * MIN;
    const tot = (det.partitions || []).reduce((a2, q) => a2 + q.hm0 ** 2, 0);
    const marks = (det.partitions || []).filter(q => q.hm0 >= CFG.minComponentM && q.hm0 ** 2 >= CFG.minComponentShare * tot).map((q, j) => {
      const hit = same(Wnow) ? C.findIndex(c => Math.abs(c.tpS - q.tp) < 0.6 && Math.abs(((c.fromDeg - q.dir) % 360 + 540) % 360 - 180) < 10) : -1;
      return { tpS: q.tp, fromDeg: q.dir, n: hit >= 0 ? hit + 1 : String.fromCharCode(97 + j), col: hit >= 0 ? colorOf(C[hit].color) : 'rgba(220,229,235,.8)' };
    });
    box.innerHTML = `<div class="omx-specw"><canvas class="omx-canvas" role="img" aria-label="Directional wave spectrum measured at buoy ${esc(id)}"></canvas>
<div class="omx-speck"><p><b>Measured</b> at buoy ${esc(id)}, ${esc(time(new Date(det.t)))}${age > 90 ? ` (${Math.round(age / 60)} h ago)` : ''}.</p>
<p>Angle: where the waves come from (N up). Distance from the centre: period — short chop inside, groundswell outside (rings at 5, 8, 12, 16 s). Brighter = more energy. Circles mark this spectrum's wave systems, colored like the swell rows when they match.</p>
<p class="omx-fn">Energy per period is measured; its spread across directions is reconstructed from NDBC's four directional moments (maximum-entropy estimate), so widths are approximate and faint side lobes (under ~15 % of a peak) are within its uncertainty.</p>
<div class="omx-ramp" aria-hidden="true"><span>less</span><i></i><span>more energy</span></div></div></div>`;
    requestAnimationFrame(() => drawSpectrum(box.querySelector('canvas'), ds, { facing, marks }));
  }

  // ---- charts: one style for both (night shading, hour labels, Now line, selected-time marker) ----
  function buildCharts(r, series, rg, wide) {
    const a = rg.a, b = rg.b, L = 30, Rp = 8, multi = b - a > 26 * HOUR;
    geo = { a, b, L, Rp };
    const xOf = W => t => L + (t - a) / (b - a) * (W - L - Rp);
    const now = +r.now, inV = p => +p.t >= a - HOUR && +p.t <= b + HOUR;
    // night: from this beach's sun times for every day in view (astronomy, no data needed)
    const nights = []; let cur = a;
    for (const d of daylightRanges(new Date(a - 24 * HOUR), new Date(b + 24 * HOUR), r.spot.lat, r.spot.lon)) {
      const sr = +d.sunrise, ss = +d.sunset;
      if (sr > cur) nights.push([cur, Math.min(sr, b)]);
      cur = Math.max(cur, ss);
    }
    if (cur < b) nights.push([cur, b]);
    const frame = (W, X, H, top, bot, Y, ticksY, unit, A = a, B = b) => {
      let h = '';
      for (const [x0, x1] of nights) { const p0 = Math.max(L, X(Math.max(A, x0))), p1 = Math.min(W - Rp, X(Math.min(B, x1))); if (p1 > p0) h += `<rect class="night" x="${p0.toFixed(1)}" y="${top - 6}" width="${(p1 - p0).toFixed(1)}" height="${bot - top + 6}" rx="4"/>`; }
      for (const v of ticksY) { const y = Y(v); h += `<line class="grid" x1="${L}" x2="${W - Rp}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text class="ty" x="${L - 5}" y="${(y + 3.5).toFixed(1)}">${fmtAxis(v)}${v && unit ? unit : ''}</text>`; }
      // several days: a line at each midnight with the new day's name and date after it; one day: the hours,
      // and where it runs past midnight a line there with the next day's name
      if (multi) h += dayMarks(A, B, X, top, bot, H, L, W - Rp);
      else for (const tk of ticks(A, B, false)) { const x = X(tk.t); if (x < L - 1 || x > W - Rp + 1) continue; if (tk.day) h += `<line class="dayl d" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${top - 6}" y2="${H - 14}"/>`; h += `<text class="tx${tk.day ? ' d' : ''}" x="${Math.max(L + 8, Math.min(W - Rp - 8, x)).toFixed(1)}" y="${H - 3}">${tk.label}</text>`; }
      if (now >= A && now <= B) h += `<line class="nowl" x1="${X(now).toFixed(1)}" x2="${X(now).toFixed(1)}" y1="13" y2="${bot}"/><text class="nowt" x="${Math.max(L + 10, Math.min(W - Rp - 10, X(now))).toFixed(1)}" y="10">Now</text>`;
      return h;
    };
    const segs = (P, f) => { const out = []; let cur = []; for (const p of P) { if (!finite(f(p))) continue; if (cur.length && +p.t - +cur.at(-1).t > 1.5 * HOUR) { out.push(cur); cur = []; } cur.push(p); } if (cur.length) out.push(cur); return out; };
    const yTicks = mx => { const st = niceStep(mx / 3); const out = []; for (let v = 0; v <= mx + 1e-9; v += st) out.push(Math.round(v * 1000) / 1000); return out; };
    // ---- wave power: nearshore (filled) vs offshore (dashed); the buoy's measurements as dots ----
    {
      const W = Math.max(260, wide[0]), X = xOf(W), H = 168, top = 22, bot = H - 18;
      const N = [...series.past.points, ...series.points].filter(inV), O = [...series.past.offshore, ...(series.offshore || [])].filter(inV), M = series.measured.filter(p => inV(p) && finite(p.powerKW));
      const maxP = niceMax(Math.max(0.2, ...N.map(p => p.powerKW || 0), ...O.map(p => p.powerKW || 0), ...M.map(p => p.powerKW)) * 1.08);
      const Y = v => bot - v / maxP * (bot - top);
      const line = s => s.map((p, i) => `${i ? 'L' : 'M'}${X(+p.t).toFixed(1)} ${Y(p.powerKW).toFixed(1)}`).join('');
      let h = `<svg viewBox="0 0 ${W} ${H}" class="omx-svg" preserveAspectRatio="none" role="img" aria-label="Wave power near the beach and offshore"><defs><linearGradient id="omxGN" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="g0"/><stop offset="1" class="g1"/></linearGradient><clipPath id="omxClipE"><rect x="${L}" y="0" width="${W - L - Rp}" height="${bot + 1}"/></clipPath></defs>`;
      h += frame(W, X, H, top, bot, Y, yTicks(maxP), '') + '<g clip-path="url(#omxClipE)">';
      for (const s of segs(N, p => p.powerKW)) h += `<path class="nr-ar" d="${line(s)}L${X(+s.at(-1).t).toFixed(1)} ${bot}L${X(+s[0].t).toFixed(1)} ${bot}Z"/><path class="nr-ln" d="${line(s)}"/>`;
      for (const s of segs(O, p => p.powerKW)) h += `<path class="of-ln" d="${line(s)}"/>`;
      for (const p of M) h += `<circle class="obs" cx="${X(+p.t).toFixed(1)}" cy="${Y(p.powerKW).toFixed(1)}" r="2.6"/>`;
      h += '</g>';
      if (!N.length && !O.length && !M.length) h += `<text class="nodata" x="${W / 2}" y="${H / 2}">No wave-power data for these hours</text>`;
      h += `<line class="mk" x1="0" x2="0" y1="${top - 6}" y2="${bot}"/><circle class="mkd nr" r="4" style="visibility:hidden"/><circle class="mkd of" r="3.4" style="visibility:hidden"/></svg>`;
      $k('enChart').innerHTML = h;
      $k('enLeg').innerHTML = M.length ? '<span class="lg obs"><i></i>Buoy measured</span>' : '';
      geo.en = { Y, N, O, W, X };
    }
    // ---- swells: each tracked system's height (model, solid with a faint fill); buoy-measured systems as rings ----
    {
      const W = Math.max(260, wide[1]), X = xOf(W), H = 168, top = 22, bot = H - 18;
      const sys = series.systems.map(s => ({ ...s, pts: s.points.filter(inV) }))
        .filter(s => s.pts.length >= 3 && Math.max(...s.pts.map(p => p.hsM)) >= CFG.minComponentM);
      const meas = [];
      for (const m of series.measured) {
        if (!inV(m)) continue;
        const ref = systemsAt(series.systems, m.t);
        for (const p of colorMeasured(m.parts, ref)) if (finite(p.hsM) && p.hsM >= CFG.minComponentM) meas.push({ t: m.t, hsM: p.hsM, color: p.color });
      }
      const maxH = niceMax(Math.max(1, ...sys.flatMap(s => s.pts.map(p => p.hsM * FT)), ...meas.map(p => p.hsM * FT)) * 1.12);
      const Y = v => bot - v / maxH * (bot - top);
      let h = `<svg viewBox="0 0 ${W} ${H}" class="omx-svg" preserveAspectRatio="none" role="img" aria-label="Each swell's height over the shown time"><defs><clipPath id="omxClipS"><rect x="${L}" y="0" width="${W - L - Rp}" height="${bot + 1}"/></clipPath></defs>`;
      h += frame(W, X, H, top, bot, Y, yTicks(maxH), 'ft');
      const boxes = [], free = (x, y, w) => { const q = [x - w, y - 11, x + 2, y + 3]; if (boxes.some(z => q[0] < z[2] && z[0] < q[2] && q[1] < z[3] && z[1] < q[3])) return false; boxes.push(q); return true; };
      const order = sys.slice().sort((p, q) => p.peak.hsM - q.peak.hsM);
      const labels = new Map();
      for (const s of order.slice().reverse().slice(0, 4)) {
        if (s.local || s.pts.length < 4) continue;
        const vis = s.pts.filter(p => +p.t >= a && +p.t <= b); if (!vis.length) continue;
        const pk = vis.at(-1); if (Math.max(...vis.map(p => p.hsM)) < 0.15) continue;
        const text = `${Math.round(pk.periodS)}s ${compass(pk.fromDeg)}`, w = text.length * 5.8 + 4;
        const lx = Math.min(W - Rp - 2, X(+pk.t)), ly = Math.max(top + 8, Y(pk.hsM * FT) - 8);
        if (lx - w < L + 4 || X(+pk.t) < L + (W - L - Rp) * 0.8 || !free(lx, ly, w)) continue;
        labels.set(s.id, `<text class="lb" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}">${text}</text>`);
      }
      for (const s of order) {
        let d = '', fill = '', prev = null, seg = [];
        const flush = () => { if (seg.length > 1) fill += `M${X(+seg[0].t).toFixed(1)} ${bot}` + seg.map(p => `L${X(+p.t).toFixed(1)} ${Y(p.hsM * FT).toFixed(1)}`).join('') + `L${X(+seg.at(-1).t).toFixed(1)} ${bot}Z`; seg = []; };
        for (const p of s.pts) { const gap = !prev || +p.t - +prev.t > 1.5 * HOUR; if (gap) flush(); d += `${gap ? 'M' : 'L'}${X(+p.t).toFixed(1)} ${Y(p.hsM * FT).toFixed(1)}`; seg.push(p); prev = p; }
        flush();
        h += `<g class="sys${s.local ? ' local' : ''}" data-sys="${s.id}" data-col="${s.color}" style="color:${colorOf(s.color)}">${s.local ? '' : `<path class="ar" d="${fill}" clip-path="url(#omxClipS)"/>`}<path class="ln" d="${d}" clip-path="url(#omxClipS)"/>${labels.get(s.id) || ''}</g>`;
      }
      for (const p of meas) h += `<circle class="obsr" cx="${X(+p.t).toFixed(1)}" cy="${Y(p.hsM * FT).toFixed(1)}" r="2.8" style="stroke:${colorOf(p.color)}"/>`;
      if (!sys.length && !meas.length) h += `<text class="nodata" x="${W / 2}" y="${H / 2}">No separate swell data for these hours</text>`;
      h += `<line class="mk" x1="0" x2="0" y1="${top - 6}" y2="${bot}"/><g class="mkdots"></g></svg>`;
      $k('stChart').innerHTML = h;
      $k('stLeg').innerHTML = meas.length ? '<span class="lg obsr"><i></i>Buoy measured</span>' : '';
      geo.st = { Y, sys, W, X };
    }
    // ---- wind: speed (filled) and gusts (dashed), the forecast hour by hour; arrows the way it blows,
    //      coloured by how it meets this beach; the station's reading as a dot at Now ----
    {
      // today's day view starts at the current hour: the wind forecast has no earlier hours to draw
      const A = !multi && now >= a && now < b ? Math.floor(now / HOUR) * HOUR - HOUR : a, B = A === a ? b : A + 24 * HOUR;
      const W = Math.max(260, wide[2]), X = t => L + (t - A) / (B - A) * (W - L - Rp), H = 168, top = 34, bot = H - 18, facing = r.spot?.profile?.shoreFacingDeg ?? null;
      const inW = p => +p.t >= A - HOUR && +p.t <= B + HOUR;
      const P = r.timeline.filter(q => new Date(q.t).getUTCMinutes() === 0 && inW(q) && q.wind && finite(q.wind.mph)).map(q => ({ t: new Date(q.t), mph: q.wind.mph, gust: finite(q.wind.gustMph) ? q.wind.gustMph : null, from: q.wind.fromDeg }));
      const ob = r.current?.wind?.source === 'obs' && finite(r.current.wind.mph) ? r.current.wind : null;
      const maxW = niceMax(Math.max(10, ...P.map(p => Math.max(p.mph, p.gust || 0)), ob ? Math.max(ob.mph, ob.gustMph || 0) : 0) * 1.08);
      const Y = v => bot - v / maxW * (bot - top);
      const line = (S, f) => S.map((p, i) => `${i ? 'L' : 'M'}${X(+p.t).toFixed(1)} ${Y(f(p)).toFixed(1)}`).join('');
      let h = `<svg viewBox="0 0 ${W} ${H}" class="omx-svg" preserveAspectRatio="none" role="img" aria-label="Wind speed and gusts over the shown time"><defs><clipPath id="omxClipW"><rect x="${L}" y="0" width="${W - L - Rp}" height="${bot + 1}"/></clipPath></defs>`;
      h += frame(W, X, H, top, bot, Y, yTicks(maxW), '', A, B) + '<g clip-path="url(#omxClipW)">';
      for (const sg of segs(P, p => p.mph)) h += `<path class="wi-ar" d="${line(sg, p => p.mph)}L${X(+sg.at(-1).t).toFixed(1)} ${bot}L${X(+sg[0].t).toFixed(1)} ${bot}Z"/><path class="wi-ln" d="${line(sg, p => p.mph)}"/>`;
      for (const sg of segs(P, p => p.gust)) h += `<path class="wi-gu" d="${line(sg.filter(p => finite(p.gust)), p => p.gust)}"/>`;
      if (ob && +ob.t >= A && +ob.t <= B) h += `<circle class="obs" cx="${X(+ob.t).toFixed(1)}" cy="${Y(ob.mph).toFixed(1)}" r="3"/>`;
      h += '</g>';
      const every = multi ? 12 : 3;
      for (const p of P) {
        if (hourNum(p.t) % every || !finite(p.from) || p.mph < 1) continue;
        const x = X(+p.t); if (x < L + 6 || x > W - Rp - 6) continue;
        const rel = windRelation(facing, { mph: p.mph, fromDeg: p.from });
        h += `<g class="wi-dir rel-${rel || 'none'}" transform="translate(${x.toFixed(1)} 24) rotate(${Math.round(p.from + 180)})"><path d="M0 -6 4.5 5 0 2.6 -4.5 5Z"/></g>`;
      }
      if (!P.length) h += `<text class="nodata" x="${W / 2}" y="${H / 2}">No wind forecast for these hours</text>`;
      h += `<line class="mk" x1="0" x2="0" y1="${top - 6}" y2="${bot}"/><circle class="mkd wi" r="4" style="visibility:hidden"/></svg>`;
      $k('wiChart').innerHTML = h;
      $k('wiLeg').innerHTML = '<span class="lg wi"><i></i>Wind</span><span class="lg gu"><i></i>Gusts</span>' + (ob ? '<span class="lg obs"><i></i>Station measured</span>' : '')
        + '<span class="lg dir"><b class="rel-offshore">▲</b> offshore <b class="rel-cross-shore">▲</b> cross <b class="rel-onshore">▲</b> onshore</span>';
      geo.wi = { Y, P, W, X, a: A, b: B };
    }
  }
  function placeMarker(t, series) {
    if (!geo) return;
    const inView = +t >= geo.a && +t <= geo.b;
    for (const [k, G] of [['enChart', geo.en], ['stChart', geo.st], ['wiChart', geo.wi]]) {
      const mk = $k(k).querySelector('.mk');
      if (mk && G) { const A = G.a ?? geo.a, B = G.b ?? geo.b, x = G.X(Math.max(A, Math.min(B, +t))); mk.setAttribute('x1', x.toFixed(1)); mk.setAttribute('x2', x.toFixed(1)); mk.style.opacity = +t >= A && +t <= B ? 1 : 0; }
    }
    if (geo.en) for (const [cls, P] of [['nr', geo.en.N], ['of', geo.en.O]]) {
      const dot = $k('enChart').querySelector(`.mkd.${cls}`), p = near(P, +t);
      if (!dot) continue;
      if (p && inView) { dot.setAttribute('cx', geo.en.X(+p.t).toFixed(1)); dot.setAttribute('cy', geo.en.Y(p.powerKW).toFixed(1)); dot.style.visibility = ''; } else dot.style.visibility = 'hidden';
    }
    if (geo.wi) {
      const dot = $k('wiChart').querySelector('.mkd.wi'), p = near(geo.wi.P, +t, q => q.mph);
      if (dot) { if (p && +t >= geo.wi.a && +t <= geo.wi.b) { dot.setAttribute('cx', geo.wi.X(+p.t).toFixed(1)); dot.setAttribute('cy', geo.wi.Y(p.mph).toFixed(1)); dot.style.visibility = ''; } else dot.style.visibility = 'hidden'; }
    }
    const g = $k('stChart').querySelector('.mkdots');
    if (g && geo.st) g.innerHTML = inView ? systemsAt(geo.st.sys, new Date(Math.round(+t / HOUR) * HOUR)).map(f => `<circle r="3.6" cx="${geo.st.X(+f.t).toFixed(1)}" cy="${geo.st.Y(f.hsM * FT).toFixed(1)}" style="fill:${colorOf(f.color)}"/>`).join('') : '';
  }

  // while another beach loads: keep the layout (no jump), dim it and mark it busy — never show the
  // previous beach's numbers as if they were this one's
  function reset() { chartKey = ''; geo = null; last = null; mFor = null; hl = null; specKey = ''; el.classList.add('omx-busy'); el.setAttribute('aria-busy', 'true'); tilesEl?.classList.add('omx-busy'); }
  return { render, reset, show, get title() { return zoom ? ZT[zoom] : null; } };
}

// ---------------- advanced ----------------
function advancedHTML(m, { isNow, det, sets, open }) {
  const A = m.advanced || {}, W = m.waves, C = W?.components || [];
  const tag = src => TAG[src] || '';
  const row = (k, v, note = '') => `<div class="omx-arow"><span class="k">${k}</span><span class="v">${v}</span>${note ? `<span class="nt">${note}</span>` : ''}</div>`;
  const dot = c => `<i class="omx-cd" style="background:${colorOf(c.color)}"></i>`;
  let h = '';
  // wave systems
  if (C.length) {
    h += `<div class="omx-ag"><h5>${tag(W.componentsSource)} Wave systems · ${esc(W.componentsWhere || '')}</h5>`;
    h += row('Systems', C.map(c => `${dot(c)}${ftOf(c.hsM)}ft ${fmt(c.tpS, 0)}s ${compass(c.fromDeg)} <small>${esc(kindWord(c))} · ${pct(c.share)}${c.aim ? ` · ${esc(c.aim)}` : ''}</small>`).join('<br>'), 'height · period · direction it comes from · share of the energy · aim relative to the beach');
    h += row('Directional spread', A.spread?.list ? A.spread.list.map((x, i) => `${dot(C[i])}${finite(x.deg) ? `${x.deg}°` : '–'}`).join(' ') : `<span class="muted">${esc(A.spread?.none || '–')}</span>`, A.spread?.list ? 'narrower = a cleaner, more organised swell' : '');
    h += row('Steepness (Hs / L₀)', C.map(c => `${dot(c)}${c.steep ? `${c.steep.value.toFixed(3)} <small>${c.steep.word}</small>` : '–'}`).join(' '), 'deep-water wavelength; steep = short, choppy waves');
    h += row('Shore-directed share', A.shore?.share != null ? pct(A.shore.share) : '–', A.shore?.share != null ? 'of the wave energy heading toward this coast (within 120° of straight in), the part aimed at the beach, weighted by angle (cos); waves heading out to sea are left out' : esc(A.shore?.none || ''));
    h += row('Shore-normal swell', A.shore?.normalHsM != null ? `${ftOf(A.shore.normalHsM)} ft` : '–', A.shore?.normalHsM != null ? 'swell energy projected onto straight-in, before refraction and shoaling' : esc(A.shore?.none || ''));
    h += '</div>';
  }
  // wave power and energy: the numbers behind the Wave power card
  if (W) {
    const E = finite(W.energyJm2) ? (W.energyJm2 >= 1000 ? `${(W.energyJm2 / 1000).toFixed(1)} kJ/m²` : `${W.energyJm2} J/m²`) : '–';
    h += `<div class="omx-ag"><h5>${tag(W.source)} Wave power &amp; energy · ${esc(W.where)}</h5>`;
    h += row('Wave power', finite(W.powerKW) ? `${fmt(W.powerKW, W.powerKW < 10 ? 2 : 0)} kW/m` : '–', `energy flowing per second per metre of crest: P = E · Cg — ${esc(W.powerBasis || '')}`);
    h += row('Energy density', E, 'energy stored per square metre of sea surface: E = ρg·Hs²/16 — a different quantity from power');
    h += row('Height · periods', `Hs ${ftOf(W.hsM)} ft · Tp ${fmt(W.tpS, 0)} s · Te ${fmt(W.teS, 1)} s`, `Te (energy period) ${W.source === 'obs' ? 'measured from the spectrum' : esc(W.teBasis || 'from Tp')}`);
    if (finite(W.swellPowerKW)) h += row('Swell power in the skim rating', `${W.swellPowerKW < 0.1 ? '< 0.1' : fmt(W.swellPowerKW, 1)} kW/m`, "the rating's own input (swell approaching the bars), for reference");
    h += row('Not shown', '<span class="muted">energy reaching the sand</span>', 'needs nearshore bathymetry (sandbars), which Pirate View does not have');
    h += '</div>';
  }
  // long-period share
  const LS = A.longShare;
  h += `<div class="omx-ag"><h5>${LS?.source ? tag(LS.source) : ''} Long-period energy</h5>${row(`Share ≥ ${CFG.longPeriodS} s`, finite(LS?.value) ? pct(LS.value) : '–', LS?.where ? esc(LS.where) : esc(LS?.none || ''))}</div>`;
  // sets
  const G = A.grouping;
  h += `<div class="omx-ag"><h5>${G?.source ? tag(G.source) : ''} Sets · statistical, at the buoy</h5>`;
  h += G?.pending
    ? (sets ? row('Waves per set', `≈ ${sets.wavesPerSet.toFixed(1)}`, 'waves in a row bigger than the significant height (Hs)') + row('Time between sets', `≈ ${Math.round(sets.setIntervalS / 60 * 2) / 2 || '< 0.5'} min · every ${Math.round(sets.setIntervalWaves)} waves`, `average; ±10 % run to run · mean wave period ${sets.meanPeriodS.toFixed(1)} s`)
      + `<p class="omx-fn">From ${sets.waves.toLocaleString()} waves of a simulated random sea built from the measured spectrum (linear waves, random phases). Clean, narrow swell gives longer sets and lulls; mixed seas break them up. Sandbars, breaking and refraction change what reaches the beach. Checked against Kimura's (1980) theory: waves per set agree within ~5 %; the theory gives ~30 % shorter lulls, so the simulation is used.</p>`
      : row('Sets', `<span class="muted">${open ? 'calculating…' : 'open to calculate'}</span>`))
    : row('Sets', `<span class="muted">${esc(G?.none || 'needs a measured spectrum')}</span>`);
  h += '</div>';
  // buoy vs model
  const BM = A.buoyModel;
  h += `<div class="omx-ag"><h5>Buoy vs model · NWPS at the beach vs buoy ${esc(m.buoy?.id || '')}</h5>`;
  if (BM && !BM.none) {
    h += row('Latest pair', `buoy ${ftOf(BM.buoyM)} ft · model ${ftOf(BM.modelM)} ft`, `${time(BM.t)} · swell: buoy ${ftOf(BM.buoySwellM)} ft, model ${ftOf(BM.modelSwellM)} ft`);
    h += row('Model bias', finite(BM.biasPct) ? `${BM.biasPct > 0 ? '+' : ''}${BM.biasPct}%` : '–', `median of the last ${BM.n ?? '–'} hours (model ${finite(BM.biasPct) && BM.biasPct >= 0 ? 'high' : 'low'})`);
    h += row('Correction factor', finite(BM.factor) ? `×${BM.factor.toFixed(2)}${finite(BM.swellFactor) ? ` · swell ×${BM.swellFactor.toFixed(2)}` : ''}` : '–', BM.applied ? `applied at this time with weight ${Math.round(BM.applied.weight * 100)}% (fades with lead time)` : 'not applied at this time');
  } else h += row('Comparison', `<span class="muted">${esc(BM?.none || 'not available')}</span>`);
  h += '</div>';
  // freshness + confidence
  h += '<div class="omx-ag"><h5>Data freshness &amp; confidence</h5>';
  h += row('Observations', (A.ages || []).map(a => `${esc(a.label)} <b>${a.min < 90 ? `${a.min} min` : `${Math.round(a.min / 60)} h`}</b>`).join(' · ') || '–', 'age at the time the data loaded');
  const run = x => `${String(x).slice(6, 8)}/${String(x).slice(8, 10)}Z`;
  if (A.model?.nwpsRun || A.model?.gfsRun) h += row('Wave model runs', [A.model.nwpsRun ? `NWPS ${run(A.model.nwpsRun)}` : '', A.model.gfsRun ? `GFS-Wave ${run(A.model.gfsRun)}` : ''].filter(Boolean).join(' · '), 'day/hour of the model cycle (UTC)');
  if (A.confidence) h += row('Forecast confidence', `${esc(A.confidence.level)} <small>(${A.confidence.value})</small>`, esc(A.confidence.factors.join('; ') || 'wave and weather forecast'));
  h += '</div>';
  h += `<p class="omx-fn">Sources are kept apart: buoy ${esc(m.buoy?.id || '')} is a measurement ${m.buoy?.depthM ? `in ${m.buoy.depthM} m of water` : ''}; GFS-Wave 44009 is a model ~32 km offshore; NWPS is a model ~1 km off each beach. None of them is the breaking wave on the sand. Surfline's "Wave Energy" (kJ) is a proprietary function of height and period with an unpublished definition, so it is not reproduced here; wave power (kW/m) and energy density (J/m²) are the standard, defined quantities.</p>`;
  return h;
}

// ---------------- axis helpers ----------------
function niceMax(v) { const p = 10 ** Math.floor(Math.log10(v)), n = v / p; return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(k => n <= k) || 10) * p; }
function niceStep(v) { const p = 10 ** Math.floor(Math.log10(v)), n = v / p; return ([1, 2, 2.5, 5, 10].find(k => n <= k) || 10) * p; }
function fmtAxis(v) { return v >= 10 ? String(Math.round(v)) : v >= 1 ? (Math.round(v * 10) / 10).toString() : v.toFixed(2).replace(/0$/, ''); }
/** 24 h: 3a · 6a · 9a · 12p · 3p · 6p · 9p (and the next day's name at a midnight inside the view). */
function ticks(a, b, multi) {
  const out = [];
  for (let t = Math.ceil(a / HOUR) * HOUR; t <= b; t += HOUR) {
    const hn = hourNum(new Date(t));
    if (multi) { if (hn === 0 && t > a) out.push({ t, day: true, label: '' }); if (hn === 12) out.push({ t, label: dayFmt.format(new Date(t)) }); }
    else if (hn === 0 && t > a) out.push({ t, day: true, label: dayFmt.format(new Date(t)) });   // a day view that runs past midnight
    else if (hn % 3 === 0 && hn !== 0) out.push({ t, label: shortHour(new Date(t)) });
  }
  return out;
}
