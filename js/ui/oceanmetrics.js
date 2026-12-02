// Ocean Metrics panel (under the wind map). Follows the selected beach and the app's ONE shared time
// (the bottom dock / PirateCast / tide chart): it has no time control of its own — taps on its charts
// report a time to the app exactly like the other graphs do.
//
//   Swells        rose (directions relative to the beach) + list — buoy-measured at Now, model later
//   Wave energy   wave power over the shown day(s) (NWPS model), trend in words, the numbers
//   Swell timeline  individual GFS-Wave swell systems, tracked by direction + period (not by rank)
//   Conditions    water temperature, surface, wind sea, water level, pressure
//   Directional spectrum (expandable, measured only) and Advanced metrics (expandable)
//
// Colors: one color per tracked swell system everywhere (rose, list, timeline, spectrum markers);
// local wind sea is neutral grey. Nothing here enters a rating.
import { oceanMetrics, oceanSeries } from '../engine/oceanmetrics.js';
import { systemsAt } from '../engine/swelltrack.js';
import { directionalSpectrum, simulateSets } from '../engine/dirspec.js';
import { buoyDetail } from '../data/noaa.js';
import { BUOYS } from '../config/buoys.js';
import { OCEAN_METRICS_CONFIG as CFG } from '../config/oceanmetrics.js';
import { compass, esc, time, hour } from './format.js';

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
// small swell wedge (Surfline-style): broad end toward where the swell comes from, tip the way it travels
const WEDGE = fromDeg => `<svg class="omx-ar" viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${Math.round(fromDeg + 180)}deg)"><path d="M12 2.5 18.5 20.5Q12 17.6 5.5 20.5Z" fill="currentColor"/></svg>`;
const ARROW = deg => `<svg class="omx-ar" viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${Math.round(deg)}deg)"><path d="M12 3.5 17 11h-3.2v9.5h-3.6V11H7z" fill="currentColor"/></svg>`;
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' });
const hourWord = t => { const h = hourNum(t); return h === 0 ? '12am' : h === 12 ? 'Noon' : h < 12 ? `${h}am` : `${h - 12}pm`; };
const hourNum = t => +new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(t);

/** Plain words for a wave system. */
export function kindWord(c) {
  if (!c) return '';
  if (c.kind === 'wind sea') return 'wind sea';
  return c.tpS >= 11 ? 'groundswell' : c.tpS >= 8 ? 'swell' : 'short-period swell';
}
/** One-sentence summary of the sea at the selected time (what a glance should tell). */
export function lede(m) {
  const W = m.waves;
  if (!W) return 'No wave data for this time.';
  const C = W.components || [];
  const parts = [];
  if (C[0]) {
    const a = C[0];
    parts.push(`${compass(a.fromDeg)} ${kindWord(a)}, ${ftOf(a.hsM)}ft @ ${fmt(a.tpS, 0)}s${a.aim ? `, ${a.aim}` : ''}`);
    const b = C[1];
    if (b && b.share >= 0.2) parts.push(`with a ${compass(b.fromDeg)} ${kindWord(b)}${b.aim === 'away from beach' ? ' heading away' : ''}`);
  } else parts.push(`Waves ${ftOf(W.hsM)}ft${finite(W.tpS) ? ` @ ${fmt(W.tpS, 0)}s` : ''}`);
  let s = parts.join(' ');
  if (m.trend) s += ` · wave power ${m.trend.word} over the next ${m.trend.hours} h`;
  return s;
}

// ---------------- swell rose ----------------
export function roseSVG(comps, facing, beach, { size = 220, hl = null } = {}) {
  const c = size / 2, R = size / 2 - 36;
  let h = `<svg class="omx-rosesvg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Swell directions relative to ${esc(beach)}">`;
  h += `<circle cx="${c}" cy="${c}" r="${R}" class="rs-sea"/>`;
  if (finite(facing)) {
    // aimed zones (sea side): straight in ±45°, angled 45–90°
    const wedge = (a, b, cls) => { const [x1, y1] = pt(c, c, R, a), [x2, y2] = pt(c, c, R, b); return `<path class="${cls}" d="M${c} ${c}L${x1.toFixed(1)} ${y1.toFixed(1)}A${R} ${R} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}Z"/>`; };
    h += wedge(facing - 90, facing - 45, 'rs-ang') + wedge(facing + 45, facing + 90, 'rs-ang') + wedge(facing - 45, facing + 45, 'rs-in');
    // land: the half behind the coastline
    const [ax, ay] = pt(c, c, R, facing + 90), [bx, by] = pt(c, c, R, facing + 270);
    h += `<path class="rs-land" d="M${ax.toFixed(1)} ${ay.toFixed(1)}A${R} ${R} 0 0 1 ${bx.toFixed(1)} ${by.toFixed(1)}Z"/>`;
    h += `<line class="rs-coast" x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}"/>`;
    const [lx, ly] = pt(c, c, R * 0.42, facing + 180);
    h += `<text class="rs-beach" x="${lx.toFixed(1)}" y="${(ly + 5).toFixed(1)}">${esc(beach)}</text>`;

  }
  for (let d = 0; d < 360; d += 30) { const [x1, y1] = pt(c, c, R, d), [x2, y2] = pt(c, c, R + (d % 90 ? 3 : 5), d); h += `<line class="rs-tick" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`; }
  for (const [d, l, an] of [[0, '0°', 'middle'], [90, '90°', 'start'], [180, '180°', 'middle'], [270, '270°', 'end']]) { const [x, y] = pt(c, c, R + (d % 180 ? 8 : 15), d); h += `<text class="rs-cmp" text-anchor="${an}" x="${x.toFixed(1)}" y="${(y + 5).toFixed(1)}">${l}</text>`; }
  for (const d of [45, 135, 225, 315]) { const [x, y] = pt(c, c, R + 14, d); h += `<text class="rs-cmp sm" x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}">${d}°</text>`; }
  // wedges (the familiar Surfline mark): the broad end sits toward where the swell comes FROM, the tip
  // points the way it travels — at the beach in the middle. Length follows height (largest = full).
  const hmax = Math.max(...comps.map(k => k.hsM || 0), 0.01);
  comps.slice().reverse().forEach(k => {
    const i = comps.indexOf(k);
    const len = R * (0.38 + 0.52 * Math.sqrt((k.hsM || 0) / hmax)), half = 5 + 3 * Math.sqrt((k.hsM || 0) / hmax);
    const [tx, ty] = pt(c, c, 6, k.fromDeg), [ax, ay] = pt(c, c, len, k.fromDeg - half), [bx, by] = pt(c, c, len, k.fromDeg + half), [mx, my] = pt(c, c, len * 0.93, k.fromDeg);
    const [nx, ny] = pt(c, c, Math.min(R - 4, len + 11), k.fromDeg);
    const col = colorOf(k.color), dim = hl != null && hl !== i ? ' dim' : '';
    h += `<g class="rs-sw${dim}" data-i="${i}" style="color:${col}"><path d="M${tx.toFixed(1)} ${ty.toFixed(1)}L${ax.toFixed(1)} ${ay.toFixed(1)}Q${mx.toFixed(1)} ${my.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}Z"/>`
      + `<circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="9.5"/><text x="${nx.toFixed(1)}" y="${(ny + 4.2).toFixed(1)}">${i + 1}</text></g>`;
  });
  h += `<circle class="rs-spot" cx="${c}" cy="${c}" r="3.5"/>`;
  return h + '</svg>';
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

// ---------------- the panel ----------------
export function createOceanPanel(el, { onPick } = {}) {
  if (!el) return { render() {}, reset() {} };
  el.innerHTML = `<p class="omx-lede" data-k="lede"></p>
<div class="omx-top">
  <section class="omx-card omx-rosec" aria-label="Swell directions">
    <header class="omx-ch"><h4>Swells</h4><span class="omx-srcl" data-k="roseSrc"></span></header>
    <div class="omx-roseb"><div class="omx-rose" data-k="rose"></div><div><ul class="omx-swl" data-k="list"></ul><p class="omx-combo" data-k="combo"></p></div></div>
    <p class="omx-fn" data-k="roseFn"></p>
  </section>
  <section class="omx-card omx-enc" aria-label="Wave energy">
    <header class="omx-ch"><h4>Wave power <button type="button" class="omx-i" data-info="pw" aria-expanded="false" aria-label="What is wave power?">i</button></h4><span class="omx-trend" data-k="trend"></span></header>
    <p class="omx-info" data-k="pwInfo" hidden>How much wave energy flows toward the coast each second, per metre of wave crest (kW/m). It is <b>not</b> the same quantity as Surfline's "Wave Energy" (kJ, unpublished formula). Forecast values are a deep-water estimate ~1 km off the beach; the energy reaching the sand depends on the sandbars and is not shown. Formulas and sources: Advanced metrics.</p>
    <div class="omx-read" data-k="enRead"></div>
    <p class="omx-check" data-k="check"></p>
    <div class="omx-chart" data-k="enChart"></div>
    <p class="omx-leg" data-k="enLeg"><i class="sw"></i>Swell <i class="ws"></i>Wind sea <span data-k="enSrc"></span></p>
  </section>
</div>
<section class="omx-card omx-stc" aria-label="Swell timeline">
  <header class="omx-ch"><h4>Swell timeline</h4><span class="omx-srcl" data-k="stSrc"></span></header>
  <p class="omx-sub">Each swell's height (ft), same colors as above · tap or drag to change time</p>
  <div class="omx-chart omx-st" data-k="stChart"></div>
</section>
<div class="omx-cond" data-k="cond"></div>
<details class="omx-more" data-k="specD"><summary><span>Directional spectrum</span><em data-k="specSum"></em></summary><div class="omx-spec" data-k="spec"></div></details>
<details class="omx-more" data-k="advD"><summary><span>Advanced metrics</span><em>energy details · spread · steepness · sets · buoy vs model · data freshness</em></summary><div class="omx-adv" data-k="adv"></div></details>`;
  const $k = k => el.querySelector(`[data-k="${k}"]`);
  let setsCache = { t: null, v: null }, chartKey = '', geo = null, last = null, detail = null, detailBuoy = null, detailAt = 0, detailState = 'idle', hl = null, raf = 0, specKey = '';

  // ---- shared-time picking on the charts (reports to the app; no own time state) ----
  for (const k of ['enChart', 'stChart']) {
    const box = $k(k); let drag = false;
    const tAt = e => { const G = geo && geo[k === 'enChart' ? 'en' : 'st']; if (!G) return null; const b = box.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * G.W; const t = geo.a + (x - geo.L) / (G.W - geo.L - geo.Rp) * (geo.b - geo.a); return new Date(Math.round(Math.max(geo.a, Math.min(geo.b, t)) / (15 * MIN)) * 15 * MIN); };
    box.addEventListener('pointerdown', e => { const t = tAt(e); if (!t || !onPick) return; drag = true; try { box.setPointerCapture?.(e.pointerId); } catch { /* no active pointer (synthetic or cancelled) */ } onPick(t, { dragging: true }); });
    box.addEventListener('pointermove', e => { if (!drag) return; const t = tAt(e); if (t) onPick(t, { dragging: true }); });
    const end = e => { if (!drag) return; drag = false; const t = tAt(e); if (t) onPick(t, { dragging: false }); };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', () => { drag = false; });
  }
  // highlight one system (rose arrow, list row, timeline line)
  el.addEventListener('click', e => {
    const row = e.target.closest('[data-i]'); if (!row || !el.contains(row)) return;
    const i = +row.dataset.i; hl = hl === i ? null : i; if (last) paint(last);
  });
  $k('specD').addEventListener('toggle', () => { if ($k('specD').open && last) { specKey = ''; paint(last); } });
  $k('advD').addEventListener('toggle', () => { if ($k('advD').open && last) paint(last); });
  el.querySelector('[data-info=pw]').addEventListener('click', e => { const p = $k('pwInfo'), open = p.hidden; p.hidden = !open; e.currentTarget.setAttribute('aria-expanded', open); });

  function wantDetail(r) {
    const id = r.spot?.sources?.buoy;
    if (!id || !BUOYS[id]?.directional) return;
    if (detailBuoy === id && (detailState === 'loading' || Date.now() - detailAt < 30 * MIN)) return;
    detailBuoy = id; detailState = 'loading'; detailAt = Date.now();
    Promise.resolve().then(() => buoyDetail(id)).then(d => { if (detailBuoy !== id) return; detail = d; detailState = d ? 'ok' : 'none'; specKey = ''; if (last) paint(last); },
      e => { console.warn('ocean metrics: buoy detail unavailable', e?.message); if (detailBuoy !== id) return; detail = null; detailState = 'none'; specKey = ''; if (last) paint(last); });
  }

  function render(r, raw, t, { isNow = !t, label = '', range = null, dragging = false } = {}) {
    if (!r || !raw) { el.classList.add('omx-empty'); return; }
    el.classList.remove('omx-empty', 'omx-busy'); el.removeAttribute('aria-busy');
    last = { r, raw, t, isNow, label, range };
    wantDetail(r);
    if (dragging) { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(last); }); return; }
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    paint(last);
  }

  function paint({ r, raw, t, isNow, label, range }) {
    const head = el.closest('section')?.querySelector('.omx-when');
    if (head) head.innerHTML = isNow ? '<i class="omx-pill live"><span class="omx-dot"></span>Live</i>Now' : `<i class="omx-pill fc">Forecast</i>${esc(label)}`;
    const det = detail && detailBuoy === r.spot?.sources?.buoy ? detail : null;
    const m = oceanMetrics(r, raw, { isNow, detail: det });
    const series = oceanSeries(r);
    const facing = r.spot?.profile?.shoreFacingDeg ?? null;
    const W = m.waves, C = W?.components || [];
    const mode = isNow ? 'obs' : 'model';
    const tag = src => (src && src !== mode ? TAG[src] || '' : '');

    // ---- lede ----
    $k('lede').textContent = lede(m);

    // ---- rose + list ----
    if (hl != null && hl >= C.length) hl = null;
    $k('roseSrc').innerHTML = W ? (W.componentsSource === 'obs' ? `${TAG.obs} ${esc(W.componentsWhere)} · ${esc(time(new Date(W.t)))}` : W.limited ? 'not available for this beach' : `${isNow ? TAG.model + ' ' : ''}${esc(W.componentsWhere || '')}`) : '';
    $k('rose').innerHTML = roseSVG(C, facing, r.spot?.name || 'Beach', { hl });
    $k('roseFn').textContent = finite(facing) ? 'Each wedge points from where the swell comes from toward the beach; longer = bigger. Green sea: aimed at the beach.' : 'Each wedge points from where the swell comes from; longer = bigger. Beach orientation: unavailable (not yet validated for this beach), so no coastline, aim or shore-directed values are shown.';
    $k('list').innerHTML = C.length ? C.map((k, i) => `<li class="omx-sr${hl != null && hl !== i ? ' dim' : ''}${hl === i ? ' on' : ''}" data-i="${i}" style="--c:${colorOf(k.color)}" tabindex="0" aria-label="${esc(`${k.rank}: ${ftOf(k.hsM)} feet at ${fmt(k.tpS, 0)} seconds from ${compass(k.fromDeg)}, ${k.aim}, ${pct(k.share)} of the energy`)}">`
      + `<span class="n">${i + 1}</span><span class="rk">${k.rank}<small>${esc(kindWord(k))}</small></span>`
      + `<span class="hv"><b>${ftOf(k.hsM)}ft</b> <i>@</i> <b>${fmt(k.tpS, 0)}s</b></span>`
      + `<span class="dv">${WEDGE(k.fromDeg)}${compass(k.fromDeg)} <small>${Math.round(k.fromDeg)}°</small></span>`
      + (k.aim ? `<span class="am am-${k.aim.replace(/ /g, '-')}">${esc(k.aim)}</span>` : '<span class="am am-na">aim n/a</span>')
      + `<span class="sh"><b style="width:${Math.round((k.share ?? 0) * 100)}%"></b><small>${pct(k.share)}</small></span></li>`).join('')

      : `<li class="omx-none">${W?.limited ? 'Only a single wave height is forecast for this beach — no separate swells.' : 'No separate wave systems for this time.'}</li>`;

    $k('combo').innerHTML = W && finite(W.hsM) && !W.limited
      ? (W.source === 'obs' ? `All waves at the buoy: <b>${ftOf(W.hsM)}ft @ ${fmt(W.tpS, 0)}s</b>` : `All waves near the beach: <b>${ftOf(W.hsM)}ft @ ${fmt(W.tpS, 0)}s</b>`) + `<small>${W.source === 'obs' ? 'Swells add by energy, not height.' : 'NWPS ~1 km out; the swells above are 32 km offshore.'}</small>`
      : '';

    // ---- energy ----
    const tr = m.trend;
    $k('trend').innerHTML = tr ? `<span class="tr tr-${tr.word}">${tr.word === 'building' ? '↗' : tr.word === 'easing' ? '↘' : '→'} ${tr.word[0].toUpperCase() + tr.word.slice(1)}</span><small>next ${tr.hours} h</small>` : '';
    const ws = W?.windSea?.share;
    $k('enRead').innerHTML = W && finite(W.powerKW)
      ? `<b>${fmt(W.powerKW, W.powerKW < 10 ? 1 : 0)}</b><span class="u">kW/m</span>${tag(W.source)}<span class="mix">${finite(ws) ? `<b class="sw">${Math.round((1 - ws) * 100)}% swell</b> · <b class="ws">${Math.round(ws * 100)}% wind sea</b>` : ''}</span><span class="sub">${W.source === 'obs' ? `measured at buoy ${esc(m.buoy?.id || '')} · ${esc(time(new Date(W.t)))}` : 'forecast ~1 km off the beach (NWPS)'}</span>`
      : `<span class="sub">${W?.limited ? 'Wave power needs a wave period, which this forecast does not give.' : 'No wave power for this time.'}</span>`;
    $k('enSrc').textContent = series.points.length ? 'NWPS forecast, ~1 km off the beach' : '';
    // buoy vs forecast, in words, always visible (details in Advanced metrics)
    const ck = m.check, ckEl = $k('check');
    if (!ck) { ckEl.className = 'omx-check'; ckEl.textContent = ''; }
    else {
      const when = time(ck.t).replace(':00', '');
      ckEl.className = `omx-check ${ck.agree ? 'ok' : 'warn'}`;
      ckEl.innerHTML = ck.agree
        ? `<b>Forecast matches the buoy</b> at ${esc(when)}: ${fmt(ck.modelFt, 1)} ft forecast vs ${fmt(ck.buoyFt, 1)} ft measured.`
        : `<b>Forecast differs from the buoy</b> at ${esc(when)}: ${[ck.heightOff ? `height ${fmt(ck.modelFt, 1)} ft vs ${fmt(ck.buoyFt, 1)} ft measured (${ck.heightPct > 0 ? '+' : ''}${ck.heightPct}%)` : '', ck.swellOff ? `${Math.round(ck.modelSwellShare * 100)}% swell vs ${Math.round(ck.buoySwellShare * 100)}% measured — the forecast has ${ck.swellWord} swell than the buoy sees` : ''].filter(Boolean).join('; ')}.`;
    }

    // ---- charts (rebuilt only when what they span changes) ----
    const wide = [Math.round($k('enChart').clientWidth || 600), Math.round($k('stChart').clientWidth || 600)];
    const rg = range && range.start && range.end ? range : { start: r.now, end: new Date(+r.now + 24 * HOUR) };
    const key = [r.spot?.id, +rg.start, +rg.end, +r.now, ...wide, series.points.length].join('|');
    if (key !== chartKey) { chartKey = key; buildCharts(r, series, rg, wide); }
    placeMarker(t || r.now, series);
    $k('stSrc').innerHTML = series.systems.length ? `${TAG.model} GFS-Wave · 32 km offshore` : 'no separate swell forecast';
    el.querySelectorAll('.omx-st .sys').forEach(g => { g.classList.toggle('dim', hl != null && C[hl] && +g.dataset.sys !== C[hl].system && !(C[hl].color != null && +g.dataset.col === C[hl].color)); });

    // ---- conditions ----
    const tile = (k, v, u, sub, src, cls = '') => `<div class="omx-t ${cls}"><div class="omx-k">${k}${tag(src)}</div><div class="omx-v">${v}${u ? `<span class="omx-u">${u}</span>` : ''}</div><div class="omx-s">${sub || ''}</div></div>`;
    const na = (k, why) => `<div class="omx-t omx-na"><div class="omx-k">${k}</div><div class="omx-v">–</div><div class="omx-s">${esc(why)}</div></div>`;
    const sst = m.sst, L = m.waterLevel, P = m.pressure, S = m.surface, WS = W?.windSea;
    $k('cond').innerHTML = [
      sst?.liveOnly ? na('Water temp', 'measured only — see Now') : sst ? tile('Water temp', String(sst.f), '°F', `${sst.trend ? `${sst.trend.dF > 0 ? '+' : sst.trend.dF < 0 ? '−' : '±'}${Math.abs(sst.trend.dF).toFixed(1)}° in ${sst.trend.hours} h · ` : ''}buoy ${esc(m.buoy?.id || '')}`, 'obs') : na('Water temp', 'no recent reading'),
      S ? tile('Surface', esc(S.label), '', esc(S.why), S.source, `sf-${S.cls}`) : na('Surface', 'no wind for this time'),
      !L ? na('Water level', 'not measured near this beach') : finite(L.ft) ? tile('Water level', `${L.ft >= 0 ? '+' : '−'}${Math.abs(L.ft).toFixed(1)}`, 'ft', L.source === 'obs' ? `vs predicted tide · ${L.gauges.length > 1 ? `${L.gauges.length} gauges` : esc(L.gauges.join(''))}` : 'vs predicted tide · estimate', L.source === 'obs' ? 'obs' : 'est') : na('Water level', L.note),
      P?.liveOnly ? na('Pressure', 'measured only — see Now') : P?.stale ? na('Pressure', 'reading out of date') : P && finite(P.hPa)
        ? tile('Pressure', P.hPa.toFixed(0), 'hPa', finite(P.d3) ? `${P.d3 > 0 ? '+' : P.d3 < 0 ? '−' : '±'}${Math.abs(P.d3).toFixed(1)} in 3 h · ${String(P.trend || 'steady').replace('-', ' ')}` : '3-h change unavailable', 'obs') : na('Pressure', 'no recent reading'),
    ].join('');

    // ---- spectrum + advanced ----
    paintSpectrum({ r, isNow, C, facing, det, W }, false);
    // sets: simulated from the measured spectrum only when this section is open (≈0.2 s, once per spectrum)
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
    if (!id || !BUOYS[id]?.directional) { sum.textContent = 'not available for this beach'; box.innerHTML = '<p class="omx-fn">No directional buoy near this beach.</p>'; specKey = 'none'; return; }
    if (!isNow) { sum.textContent = 'measured only · see Now'; if (specKey !== 'fc') { box.innerHTML = '<p class="omx-msg">Directional spectra are <b>measured</b>, not forecast: buoy ' + esc(id) + ' records one every hour. The forecast models give separate swells instead (see the swell timeline). Go back to <b>Now</b> to see the latest measured spectrum.</p>'; specKey = 'fc'; } return; }
    if (!det) { sum.textContent = detailState === 'loading' ? 'loading…' : 'unavailable'; if (specKey !== detailState) { box.innerHTML = `<p class="omx-msg">${detailState === 'loading' ? 'Loading the latest buoy spectrum…' : 'The buoy spectrum is not available right now.'}</p>`; specKey = detailState; } return; }
    const age = Math.round((Date.now() - Date.parse(det.t)) / MIN);
    sum.textContent = `buoy ${id} · ${time(new Date(det.t))}`;
    if (!$k('specD').open && !force) return;
    const k2 = `${id}|${det.t}|${r.spot?.id}|${C.map(c => c.color).join(',')}|${Wnow?.t}`;
    if (k2 === specKey && box.querySelector('canvas')) return;
    specKey = k2;
    const ds = directionalSpectrum(det.bands, { dirStep: 5 });
    // marks: this spectrum's OWN systems (its partitions), numbered like the Swells list only when the
    // list was measured from the same spectrum hour; otherwise lettered and neutral
    const same = W0 => W0 && W0.source === 'obs' && Math.abs(Date.parse(det.t) - +new Date(W0.t)) < 45 * MIN;
    const tot = (det.partitions || []).reduce((a2, q) => a2 + q.hm0 ** 2, 0);
    const marks = (det.partitions || []).filter(q => q.hm0 >= CFG.minComponentM && q.hm0 ** 2 >= CFG.minComponentShare * tot).map((q, j) => {
      const hit = same(Wnow) ? C.findIndex(c => Math.abs(c.tpS - q.tp) < 0.6 && Math.abs(((c.fromDeg - q.dir) % 360 + 540) % 360 - 180) < 10) : -1;
      return { tpS: q.tp, fromDeg: q.dir, n: hit >= 0 ? hit + 1 : String.fromCharCode(97 + j), col: hit >= 0 ? colorOf(C[hit].color) : 'rgba(220,229,235,.8)' };
    });
    box.innerHTML = `<div class="omx-specw"><canvas class="omx-canvas" role="img" aria-label="Directional wave spectrum measured at buoy ${esc(id)}"></canvas>
<div class="omx-speck"><p><b>Measured</b> at buoy ${esc(id)}, ${esc(time(new Date(det.t)))}${age > 90 ? ` (${Math.round(age / 60)} h ago)` : ''}.</p>
<p>Angle: direction the waves come from (N up). Distance from the centre: wave period — short chop in the middle, groundswell toward the edge (rings at 5, 8, 12, 16 s). Brighter = more energy. Rings mark this spectrum's wave systems — numbered and colored like the Swells list when they are the same systems.</p>
<p class="omx-fn">The energy at each period is measured. How it spreads across directions is <b>reconstructed</b> from the four directional moments NDBC reports per period (maximum-entropy estimate) — exact widths are an estimate, faint side lobes (under ~15 % of a peak) are within its uncertainty, and two systems from close directions at the same period can blur into one.</p>
<div class="omx-ramp" aria-hidden="true"><span>less</span><i></i><span>more energy</span></div></div></div>`;
    requestAnimationFrame(() => drawSpectrum(box.querySelector('canvas'), ds, { facing, marks }));
  }

  // ---- charts ----
  function buildCharts(r, series, rg, wide) {
    const a = +rg.start, b = +rg.end, L = 30, Rp = 8;
    geo = { a, b, L, Rp };
    const xOf = W => t => L + (t - a) / (b - a) * (W - L - Rp);
    let W = Math.max(280, wide[0]), X = xOf(W);
    const pts = series.points.filter(p => +p.t >= a - HOUR && +p.t <= b + HOUR);
    const now = +r.now;
    const ticks = timeTicks(a, b, W);
    const axis = H => ticks.map(t => `<line class="gx${t.minor ? ' mi' : ''}" x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="14" y2="${H - 16}"/>${t.label ? `<text class="tx" x="${X(t).toFixed(1)}" y="${H - 3}">${t.label}</text>` : ''}`).join('');
    const pastRect = h => (now > a ? `<rect class="past" x="${L}" y="14" width="${Math.max(0, Math.min(X(now), W - Rp) - L).toFixed(1)}" height="${h - 10}"/>` : '');
    // night (the app's own daylight flags), shaded like the other graphs
    const nights = []; let n0 = null;
    for (const s of r.timeline) { const tt = +s.t; if (tt < a - HOUR || tt > b + HOUR) continue; if (s.daylight === false) { if (n0 == null) n0 = tt; } else if (n0 != null) { nights.push([n0, tt]); n0 = null; } }
    if (n0 != null) nights.push([n0, b]);
    const nightRects = h => nights.map(([x0, x1]) => { const p0 = Math.max(L, X(x0)), p1 = Math.min(W - Rp, X(x1)); return p1 > p0 ? `<rect class="night" x="${p0.toFixed(1)}" y="14" width="${(p1 - p0).toFixed(1)}" height="${h - 10}"/>` : ''; }).join('');
    const nowLine = h => (now >= a && now <= b ? `<line class="nowl" x1="${X(now).toFixed(1)}" x2="${X(now).toFixed(1)}" y1="14" y2="${h}"/>` : '');
    // energy: power (total) with the swell part shaded
    {
      const H = 132, top = 26, bot = H - 18;
      const P = pts.filter(p => finite(p.powerKW));
      const maxP = niceMax(Math.max(0.2, ...P.map(p => p.powerKW)) * 1.12);
      const Y = v => bot - v / maxP * (bot - top);
      const seg = []; let cur = [];
      for (const p of P) { if (cur.length && +p.t - +cur.at(-1).t > 1.5 * HOUR) { seg.push(cur); cur = []; } cur.push(p); }
      if (cur.length) seg.push(cur);
      const area = (s, f) => `M${X(+s[0].t).toFixed(1)} ${bot}` + s.map(p => `L${X(+p.t).toFixed(1)} ${Y(f(p)).toFixed(1)}`).join('') + `L${X(+s.at(-1).t).toFixed(1)} ${bot}Z`;
      const line = (s, f) => s.map((p, i) => `${i ? 'L' : 'M'}${X(+p.t).toFixed(1)} ${Y(f(p)).toFixed(1)}`).join('');
      const swellP = p => p.powerKW * (finite(p.windSeaShare) ? 1 - p.windSeaShare : 1);
      let h = `<svg viewBox="0 0 ${W} ${H}" class="omx-svg" preserveAspectRatio="none" role="img" aria-label="Wave power over the shown time"><defs><pattern id="omxHatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" class="hb"/><line x1="0" y1="0" x2="0" y2="5" class="hl"/></pattern></defs>`;
      h += nightRects(bot) + pastRect(bot) + axis(H) + nowLine(bot);
      for (const v of [maxP / 2, maxP]) h += `<line class="gy" x1="${L}" x2="${W - Rp}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="ty" x="${L - 4}" y="${(Y(v) + 3).toFixed(1)}">${fmtAxis(v)}</text>`;
      h += `<text class="ty u" x="${L - 4}" y="${(bot + 3).toFixed(1)}">0</text>`;
      for (const s of seg) h += `<path class="en-all" d="${area(s, p => p.powerKW)}" fill="url(#omxHatch)"/><path class="en-sw" d="${area(s, swellP)}"/><path class="en-ln" d="${line(s, p => p.powerKW)}"/>`;
      if (!P.length) h += `<text class="nodata" x="${W / 2}" y="${H / 2}">No wave-power forecast for these hours</text>`;
      h += `<line class="mk" x1="0" x2="0" y1="14" y2="${bot}"/><circle class="mkd" r="3.5" cx="0" cy="0" style="visibility:hidden"/></svg><span class="mkt" aria-hidden="true"></span>`;
      $k('enChart').innerHTML = h;
      geo.en = { Y, P, W, X };
    }
    W = Math.max(280, wide[1]); X = xOf(W);
    // swell timeline: each tracked system's height
    {
      const sys = series.systems.map(s => ({ ...s, pts: s.points.filter(p => +p.t >= a - HOUR && +p.t <= b + HOUR) }))
        // every system the rose can list is here too; brief ones (< 3 h) are drawn as dots, unlabeled
        .filter(s => s.pts.length && Math.max(...s.pts.map(p => p.hsM)) >= CFG.minComponentM);
      const boxes = [], free = (x, y, w) => { const b = [x - w / 2, y - 12, x + w / 2, y + 3]; if (boxes.some(q => b[0] < q[2] && q[0] < b[2] && b[1] < q[3] && q[1] < b[3])) return false; boxes.push(b); return true; };
      let localLabel = false;
      const H = 150, top = 28, bot = H - 18;
      const maxH = niceMax(Math.max(1, ...sys.flatMap(s => s.pts.map(p => p.hsM * FT))) * 1.15);
      const Y = v => bot - v / maxH * (bot - top);
      let h = `<svg viewBox="0 0 ${W} ${H}" class="omx-svg" preserveAspectRatio="none" role="img" aria-label="Individual swell systems over the shown time">`;
      h += nightRects(bot) + pastRect(bot) + axis(H) + nowLine(bot);
      for (const v of [maxH / 2, maxH]) h += `<line class="gy" x1="${L}" x2="${W - Rp}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="ty" x="${L - 4}" y="${(Y(v) + 3).toFixed(1)}">${fmtAxis(v)}</text>`;
      h += `<text class="ty u" x="${L - 4}" y="${(bot + 3).toFixed(1)}">0 ft</text>`;
      // draw the smaller systems first so the big ones sit on top
      const order = sys.slice().sort((p, q) => p.peak.hsM - q.peak.hsM);   // small first, big on top
      // labels: period + direction at each system's highest point in view, biggest systems first,
      // skipped where they would collide; one "wind sea" label at most
      const labels = new Map();
      for (const s of order.slice().reverse().sort((p, q) => p.local - q.local)) {   // swells before wind sea
        const vis = s.pts.filter(p => +p.t >= a && +p.t <= b);
        if (!vis.length) continue;
        const pk = vis.reduce((m, p) => (p.hsM > m.hsM ? p : m));
        if (pk.hsM < 0.15 || (s.local && localLabel)) continue;
        const lx = Math.max(L + 24, Math.min(W - Rp - 24, X(+pk.t))), ly = Math.max(top + 10, Y(pk.hsM * FT) - 14);
        const text = s.local ? 'wind sea' : `${Math.round(pk.periodS)}s ${compass(pk.fromDeg)}`;
        if (!free(lx, ly, text.length * 6 + 6)) continue;
        if (s.local) localLabel = true;
        labels.set(s.id, `<text class="lb" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}">${text}</text>`);
      }
      for (const s of order) {
        let d = '', prev = null;
        for (const p of s.pts) { d += `${!prev || +p.t - +prev.t > 1.5 * HOUR ? 'M' : 'L'}${X(+p.t).toFixed(1)} ${Y(p.hsM * FT).toFixed(1)}`; prev = p; }
        h += `<g class="sys${s.local ? ' local' : ''}" data-sys="${s.id}" data-col="${s.color}" style="color:${colorOf(s.color)}"><path d="${d}"/>`;
        if (s.points.length < 3) { for (const p of s.pts) h += `<circle class="pt" r="2.6" cx="${X(+p.t).toFixed(1)}" cy="${Y(p.hsM * FT).toFixed(1)}"/>`; h += '</g>'; continue; }
        // direction chevrons (the way the swell travels; N up) every ~70 px
        let lastX = -1e9;
        for (const p of s.pts) { const x = X(+p.t); if (x < L + 6 || x > W - Rp - 6 || x - lastX < 70) continue; lastX = x; h += `<path class="chev" transform="translate(${x.toFixed(1)} ${(Y(p.hsM * FT) - 9).toFixed(1)}) rotate(${Math.round(p.fromDeg + 180)})" d="M0 -5L3.6 3.2H-3.6Z"/>`; }
        h += (labels.get(s.id) || '') + '</g>';
      }
      if (!sys.length) h += `<text class="nodata" x="${W / 2}" y="${H / 2}">No separate swell forecast for these hours</text>`;
      h += `<line class="mk" x1="0" x2="0" y1="14" y2="${bot}"/><g class="mkdots"></g></svg><span class="mkt" aria-hidden="true"></span>`;
      $k('stChart').innerHTML = h;
      geo.st = { Y, sys, W, X };
    }
  }
  function placeMarker(t, series) {
    if (!geo) return;
    const tc = Math.max(geo.a, Math.min(geo.b, +t)), inView = +t >= geo.a && +t <= geo.b;
    for (const [k, G] of [['enChart', geo.en], ['stChart', geo.st]]) {
      const mk = $k(k).querySelector('.mk'), lab = $k(k).querySelector('.mkt');
      if (mk && G) { const x = G.X(tc); mk.setAttribute('x1', x.toFixed(1)); mk.setAttribute('x2', x.toFixed(1)); mk.style.opacity = inView ? 1 : 0;
        if (lab) { lab.textContent = Math.abs(+t - (last?.r?.now ?? 0)) < 8 * MIN || !last?.t ? 'Now' : `${dayFmt.format(new Date(+t))} ${time(new Date(+t)).replace(':00', '').toLowerCase().replace(' ', '')}`; lab.style.transform = `translateX(calc(${(x / G.W * $k(k).clientWidth).toFixed(1)}px - 50%))`; lab.style.opacity = inView ? 1 : 0; } }
    }
    const near = (P, tt) => { let best = null; for (const p of P) if (Math.abs(+p.t - tt) <= 45 * MIN && (!best || Math.abs(+p.t - tt) < Math.abs(+best.t - tt))) best = p; return best; };
    const pe = geo.en && near(geo.en.P, +t), dot = $k('enChart').querySelector('.mkd');
    if (dot) { if (pe && inView) { dot.setAttribute('cx', geo.en.X(+pe.t).toFixed(1)); dot.setAttribute('cy', geo.en.Y(pe.powerKW).toFixed(1)); dot.style.visibility = ''; } else dot.style.visibility = 'hidden'; }
    const g = $k('stChart').querySelector('.mkdots');
    if (g && geo.st) g.innerHTML = inView ? systemsAt(geo.st.sys, new Date(Math.round(+t / HOUR) * HOUR)).map(f => `<circle r="3.5" cx="${geo.st.X(+f.t).toFixed(1)}" cy="${geo.st.Y(f.hsM * FT).toFixed(1)}" style="fill:${colorOf(f.color)}"/>`).join('') : '';
  }

  // while another beach loads: keep the layout (no jump), dim it and mark it busy — never show the
  // previous beach's numbers as if they were this one's (they are hidden from assistive tech too)
  function reset() { chartKey = ''; geo = null; last = null; hl = null; specKey = ''; el.classList.add('omx-busy'); el.setAttribute('aria-busy', 'true'); $k('lede').textContent = 'Loading…'; }
  return { render, reset };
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
function fmtAxis(v) { return v >= 10 ? String(Math.round(v)) : v >= 1 ? (Math.round(v * 10) / 10).toString() : v.toFixed(2).replace(/0$/, ''); }
function timeTicks(a, b, W) {
  // one day: 3am · 6am · 9am · Noon · 3pm …; several days: the day at midnight, a light line at noon
  const span = (b - a) / HOUR, pxh = (W - 40) / span;
  const step = [1, 2, 3, 6, 12, 24].find(k => k * pxh >= 40) || 24;
  const out = [];
  for (let t = Math.ceil(a / HOUR) * HOUR; t <= b; t += HOUR) {
    const hn = hourNum(new Date(t));
    if (step >= 12) {
      if (hn === 0) out.push(Object.assign(new Number(t), { label: dayFmt.format(new Date(t)) }));
      else if (hn === 12) out.push(Object.assign(new Number(t), { label: step === 12 ? 'Noon' : '', minor: true }));
      continue;
    }
    if (hn % step) continue;
    out.push(Object.assign(new Number(t), { label: hn === 0 ? dayFmt.format(new Date(t)) : hourWord(new Date(t)) }));
  }
  return out;
}
