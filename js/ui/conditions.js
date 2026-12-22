// Score card (follows the selected PirateCast time), tide summary, details.
import { outlookRow } from './stability.js';
import { time, hour, compass, ft, esc, mins, SOURCE_TAG, MOON } from './format.js';
import { sizeWords } from '../engine/surf.js';
import { setNumbers, cancelNumberTween, rotateTo } from './motion.js';
import { surfaceQuality, SURFACE } from '../engine/surface.js';
import { conditionText } from '../engine/weather.js';
import { wxIcon } from './wxicons.js';

const etDate = d => d.toLocaleDateString('en-US', { timeZone: 'America/New_York' });
const wk = d => d.toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' });
export const whenLabel = (s, cond) => (s === cond.timeline[0] ? 'Now' : `${etDate(s.t) === etDate(cond.now) ? '' : wk(s.t) + ' '}${hour(s.t).replace('a', ' AM').replace('p', ' PM')}`);
/** Label for an exact selected time (null = now): "Now", "8 PM", "Sun 8:15 AM". */
export const timeLabel = (t, cond) => (!t ? 'Now' : `${etDate(t) === etDate(cond.now) ? '' : wk(t) + ' '}${t.getMinutes() ? time(t) : hour(t).replace('a', ' AM').replace('p', ' PM')}`);

const WAVE_SRC = { obs: 'offshore buoy', model: 'nearshore model', fcst: 'offshore fcst' };
const utcRun = d => `${String(d.getUTCHours()).padStart(2, '0')}Z ${d.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })}`;
/** "NOAA NWPS run 06Z Nov 24 (previous run)" — the model and run behind a wave value. */
export const modelLabel = w => `NOAA NWPS run ${w.runTime ? utcRun(new Date(w.runTime)) : w.run}${w.fallback ? ' (previous run)' : ''}${w.stale ? ' (delayed)' : ''}`;

/** Plain-language condition facts for a sample. Missing values are left out, never guessed. */
export function facts(s) {
  const out = {};
  if (s.waves && Number.isFinite(s.waves.ft)) out.waves = `${s.waves.ft.toFixed(1)}′${s.waves.periodS ? ` @ ${Math.round(s.waves.periodS)}s` : ''}`;
  if (s.wind && Number.isFinite(s.wind.mph)) out.wind = s.wind.mph < 1 ? 'Calm' : `${compass(s.wind.fromDeg)} ${Math.round(s.wind.mph)} mph`.trim();
  if (s.tide) out.tide = `${s.tide.height.toFixed(1)}′ ${s.tide.rising ? '↑' : '↓'}`;
  return out;
}
export function factSentence(s) {
  const bits = [];
  if (s.tide) bits.push(s.tide.rising ? 'Rising tide' : 'Falling tide');
  if (s.wind && Number.isFinite(s.wind.mph)) bits.push(s.wind.mph < 8 ? `Light ${compass(s.wind.fromDeg)} wind` : `${compass(s.wind.fromDeg)} wind ${Math.round(s.wind.mph)} mph`);
  const f = facts(s);
  if (f.waves) bits.push(f.waves);
  return bits.join(' · ');
}

// ---------- score card ----------
// Minimal (it sits above the camera on a phone): the Pirate Score with its rating and the selected
// time, then wind · waves · tide · air in one row. A small moon marks night (the score is still the
// conditions' own). Everything else — the advice line, gusts, wave direction, the model run,
// confidence and why, the factors and the live observations — is one tap away in Details.
const ARROW = '<svg class="f-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l6 10h-4v9h-4v-9H6z"/></svg>';
export function mountScore(el, cond) {
  const notCfg = cond.score.reason === 'not-configured';
  el.className = 'score';
  el.innerHTML = `
    <div class="sc-top">
      ${notCfg ? '<span class="big muted small">Not rated yet</span>' : '<span class="big num" role="img" aria-label="Pirate Score">–</span>'}
      <span class="sc-meta">${notCfg ? '' : `<span class="lbl"><i></i><span class="sc-moon" hidden>${MOON}</span><span class="lbltxt"></span></span>`}<span class="kicker"><span class="mode"></span><span class="when">Now</span></span></span>
      <button type="button" class="backnow" hidden>Now</button>
    </div>
    <div class="facts">
      <div class="f fwind"><span class="fk">Wind</span><span class="fv">${ARROW}<span data-f="wind">–</span></span></div>
      <div class="f"><span class="fk">Waves</span><span class="fv"><span data-f="waves">–</span></span></div>
      <div class="f"><span class="fk">Tide</span><span class="fv"><span data-f="tide">–</span></span></div>
      <div class="f"><span class="fk">Air</span><span class="fv"><span data-f="air">–</span></span></div>
    </div>
    <details class="why"><summary>Score details</summary>
      <p class="rec"><b class="rec-h"></b> <span class="rec-s"></span></p>
      <dl class="more"></dl>
      ${notCfg ? '' : '<div class="factors"></div><p class="why-h">Why this score</p><ul></ul>'}
      <p class="fine conf-x"></p>
      <p class="why-h">Live observations</p><div class="obs"></div><p class="fine src"></p>
    </details>`;
}

const CONF = { high: 'High confidence', medium: 'Medium confidence', low: 'Lower confidence' };
const LONG_REL = { offshore: 'offshore', 'cross-shore': 'cross-shore', onshore: 'onshore', calm: 'calm' };
const FK = { energy: 'Wave energy', tide: 'Tide', wind: 'Wind', reach: 'Reachable shorebreak', peel: 'Peel / closeout', waves: 'Waves' };
/** Why a score has the confidence it has. The Skim Engine's own confidence (engine/confidence.js)
 *  lists its reasons; samples without it keep the timeline rules (engine/timeline.js). */
function confWhy(s, cond) {
  if (!s.confidence) return '';
  const ci = s.confidenceInfo;
  // measurements/forecast vs what the shorebreak is doing: an accurate buoy does not show the sandbar
  if (ci && ci.level && ci.environment && ci.riding) {
    const part = (name, d) => `${name}: ${d.level}${d.factors.length ? ` (${d.factors.join('; ')})` : ''}`;
    return `${CONF[ci.level]} overall, combining ${part('wave & weather data', ci.environment)} and ${part('riding conditions at the shore', ci.riding)}.`;
  }
  if (ci && ci.level) return `${CONF[ci.level]}${ci.factors?.length ? ': ' + ci.factors.join('; ') : ''}.`;
  const ahead = (s.t - cond.now) / 3600e3, why = [];
  if ((s.coverage ?? 1) < 0.999) why.push('some inputs are missing');
  if (ahead > 48) why.push('it is more than 2 days ahead');
  if (s.waves?.stale) why.push('the wave model run is late');
  if (s.confidence === 'high') return `${CONF.high}: observed wind and buoy waves.`;
  if (s.confidence === 'medium') return `${CONF.medium}: NWS wind and NOAA NWPS waves, within 2 days.`;
  return `${CONF.low} (dotted underline): ${why.join(', ') || 'less certain inputs'}.`;
}

export function updateScore(el, cond, s, { onBackToNow, label, isNow = s === cond.timeline[0], relation = null, rec = null } = {}) {
  el.querySelector('.mode').textContent = isNow ? '● Live' : '';
  el.querySelector('.mode').classList.toggle('live', isNow);
  el.querySelector('.when').textContent = isNow ? '' : (label || whenLabel(s, cond));
  const back = el.querySelector('.backnow');
  back.hidden = isNow;
  back.onclick = onBackToNow;
  const ul = el.querySelector('.why ul');
  const moon = el.querySelector('.sc-moon'); if (moon) moon.hidden = !s.night;
  if (s.score != null) {
    el.className = `score tone-${s.tone}${s.confidence === 'low' ? ' low' : ''}${s.night ? ' night' : ''}`;
    setNumbers([{ el: el.querySelector('.num'), format: v => v.toFixed(1) }], s.score); // instant: same value as the dock
    el.querySelector('.lbltxt').textContent = s.label;
    const rs = s.reasons || [];
    if (ul) ul.innerHTML = rs.map(r => `<li class="${r.sign === '+' ? 'pos' : 'neg'}"><b>${r.sign === '+' ? '+' : '−'}</b>${esc(r.text)}</li>`).join('');
  } else if (el.querySelector('.num')) {
    cancelNumberTween();
    el.className = `score tone-none${s.night ? ' night' : ''}`;
    el.querySelector('.num').textContent = '–'; el.querySelector('.num').dataset.v = '';
    el.querySelector('.lbltxt').textContent = cond._pending?.length ? 'Loading…' : s.missing?.includes('waves') ? 'No wave data' : 'No data';
    if (ul) ul.innerHTML = '';
  }
  const set = (k, v) => { const e = el.querySelector(`[data-f=${k}]`); if (e.textContent !== v) e.textContent = v; };
  set('wind', s.wind && Number.isFinite(s.wind.mph) ? (s.wind.mph < 1 ? 'Calm' : `${compass(s.wind.fromDeg)} ${Math.round(s.wind.mph)}`) : '–');
  set('waves', s.waves && Number.isFinite(s.waves.ft) ? `${s.waves.ft.toFixed(1)}′${s.waves.periodS ? ` ${Math.round(s.waves.periodS)}s` : ''}` : '–');
  set('tide', s.tide ? `${s.tide.height.toFixed(1)}′ ${s.tide.rising ? '↑' : '↓'}` : '–');
  set('air', Number.isFinite(s.airF) ? `${Math.round(s.airF)}°` : '–');
  // Details: the finer print, each fact once
  const f = facts(s);
  const gust = s.wind && Number.isFinite(s.wind.gustMph) && s.wind.gustMph > s.wind.mph + 0.5 ? `gusts ${Math.round(s.wind.gustMph)} mph` : '';
  const water = isNow && cond.current.water ? `water ${Math.round(cond.current.water.f)}°F` : '';
  const energy = isNow && cond.current.energy ? `${cond.current.energy.label.toLowerCase()} shorebreak (estimate)` : '';
  const rows = [
    ['Wind', [f.wind, gust, relation ? LONG_REL[relation] : ''].filter(Boolean).join(' · ')],
    ['Waves', s.waves ? [f.waves, Number.isFinite(s.waves.fromDeg) ? `from ${compass(s.waves.fromDeg)} (${Math.round(s.waves.fromDeg)}°)` : '', energy].filter(Boolean).join(' · ') : 'Not available'],
    ['Surface', (() => { const q = surfaceQuality(cond.spot.profile?.shoreFacingDeg ?? null, s.wind, s.waves); return q ? `${SURFACE[q.cls].label} (est.) · ${q.why}` : ''; })()],
    ['Model', s.waves ? (s.waves.source === 'model' ? `${modelLabel(s.waves)} · ~1 km offshore` : WAVE_SRC[s.waves.source] || '') : ''],
    ['Tide', s.tide ? [`${s.tide.height.toFixed(1)} ft ${s.tide.rising ? 'rising' : 'falling'}${Number.isFinite(s.tide.rateFtHr) ? ` ${Math.abs(s.tide.rateFtHr).toFixed(1)} ft/hr` : ''}`, `NOAA ${cond.spot.sources?.tideName || 'CO-OPS'} predictions`, 'heights above MLLW'].join(' · ') : 'Not available'],
    ['Weather', [Number.isFinite(s.airF) ? `${Math.round(s.airF)}°F air` : '', water, Number.isFinite(s.pop) ? `rain ${Math.round(s.pop)}%` : ''].filter(Boolean).join(' · ') || 'Not available'],
    ['Outlook', s.night ? '' : outlookRow(cond, s)],   // next few hours, every sport (engine/stability.js; experimental)
  ].filter(([, v]) => v);
  el.querySelector('.more').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  const fx = el.querySelector('.factors');
  if (fx) {
    // weighted core factors show their weight; multipliers (reach, peel) show "×"
    const w = s.weights || cond.spot.profile.weights || {};
    const wt = x => (Number.isFinite(x.w) ? x.w : w[x.key]);
    fx.innerHTML = s.score != null && s.factors?.length
      ? `<p class="why-h">Score factors</p>${s.factors.map(x => `<div class="fx"><span>${FK[x.key] || x.key}<i>${Number.isFinite(wt(x)) ? Math.round(wt(x) * 100) + '%' : '×'}</i></span><span class="fx-bar"><b style="width:${Math.round(x.q * 100)}%"></b></span><span class="fx-v">${x.q.toFixed(2)}</span></div>`).join('')}`
      : '';
  }
  el.querySelector('.conf-x').textContent = s.score != null ? confWhy(s, cond) + (s.night ? ' Night: best times keep to daylight.' : '') : '';
  const r = el.querySelector('.rec');
  r.className = `rec rec-${rec?.kind || ''}`;
  r.querySelector('.rec-h').textContent = rec?.head || '';
  r.querySelector('.rec-s').textContent = rec?.sub || '';
  const rel = el.querySelector('.fwind'); rel.dataset.rel = relation || '';
  rel.title = relation ? `${LONG_REL[relation]} wind` : '';
  const arrow = el.querySelector('.f-arrow');
  const hasDir = s.wind && Number.isFinite(s.wind.fromDeg) && s.wind.mph >= 1;
  arrow.style.visibility = hasDir ? 'visible' : 'hidden';
  if (hasDir) rotateTo(arrow, s.wind.fromDeg + 180); // arrow shows where the wind blows
}

// ---------- conditions now: one compact row under the camera ----------
// What the live camera shows, in numbers: wind (coloured by how it meets this beach), waves, tide,
// water and air — always NOW, whatever forecast time PirateCast is showing (it has its own label).
// The same values the rest of the page uses for Now: the live reading, the tide curve the chart draws,
// the latest water temperature. Missing stays "–"; still loading shows a quiet placeholder.
const NB_KEYS = ['Wind', 'Waves', 'Tide', 'Water', 'Air'];
export function renderNowBar(el, cond, { relation = null, loading = false } = {}) {
  // the green dot marks a live station reading; a value that is a forecast fallback says "fcst"
  const cell = (k, v, cls = '', live = false, fc = false) => `<div class="nb-c${cls}"><span class="nb-k">${live ? '<i class="nb-live" aria-hidden="true"></i>' : ''}${k}${fc ? '<em class="nb-fc">fcst</em>' : ''}</span><span class="nb-v">${v}</span></div>`;
  if (!cond) {
    el.innerHTML = loading ? NB_KEYS.map(k => cell(k, '<span class="ps-load nb-load"></span>')).join('') : '<p class="nb-na">Current conditions unavailable</p>';
    el.setAttribute('aria-label', loading ? 'Conditions now: loading' : 'Conditions now: unavailable');
    return;
  }
  const s = cond.timeline[0], c = cond.current, wait = !!cond._pending?.length;
  const none = wait ? '<span class="ps-load nb-load"></span>' : '–';
  const w = s.wind, v = s.waves, tc = cond.tideCurve?.at(cond.now), t = s.tide ? { ...s.tide, ...(tc || {}) } : null;
  const air = c.air && Number.isFinite(c.air.f) ? c.air.f : s.airF, cw = conditionText(s.sky, s.wx);
  const wind = w && Number.isFinite(w.mph) ? (w.mph < 1 ? 'Calm' : `${Number.isFinite(w.fromDeg) ? compass(w.fromDeg) + ' ' : ''}${Math.round(w.mph)}<small>mph</small>`) : none;
  const waves = v && Number.isFinite(v.ft) ? `${v.ft.toFixed(1)}<small>ft</small>${v.periodS ? ` ${Math.round(v.periodS)}<small>s</small>` : ''}` : none;
  const tide = t && Number.isFinite(t.height) ? `${t.height < 0 ? '−' : ''}${Math.abs(t.height).toFixed(1)}<small>ft</small> ${t.rising ? '↑' : '↓'}` : none;
  const water = c.water && Number.isFinite(c.water.f) ? `${Math.round(c.water.f)}°` : none;
  const airv = Number.isFinite(air) ? `${cw ? wxIcon(cw, s.daylight === false) : ''}${Math.round(air)}°` : none;
  const windLive = c.wind?.source === 'obs', airFc = !(c.air && c.air.source === 'obs' && Number.isFinite(c.air.f)) && Number.isFinite(air);
  el.innerHTML = cell('Wind', wind, ` rel-${relation || 'none'}`, windLive, !windLive && !!w && Number.isFinite(w.mph)) + cell('Waves', waves) + cell('Tide', tide) + cell('Water', water) + cell('Air', airv, '', false, airFc);
  const words = [w && Number.isFinite(w.mph) ? (w.mph < 1 ? 'wind calm' : `wind ${compass(w.fromDeg)} ${Math.round(w.mph)} mph${relation ? ', ' + LONG_REL[relation] : ''}`) : '',
    v && Number.isFinite(v.ft) ? `waves ${v.ft.toFixed(1)} feet${v.periodS ? ' at ' + Math.round(v.periodS) + ' seconds' : ''}` : '',
    t && Number.isFinite(t.height) ? `tide ${t.height.toFixed(1)} feet ${t.rising ? 'rising' : 'falling'}` : '',
    c.water && Number.isFinite(c.water.f) ? `water ${Math.round(c.water.f)} degrees` : '', Number.isFinite(air) ? `air ${Math.round(air)} degrees${airFc ? ' (forecast)' : ''}${cw ? ', ' + cw : ''}` : ''].filter(Boolean);
  el.setAttribute('aria-label', `Conditions now: ${words.join('; ') || 'not available'}`);
}

// ---------- the Tide card (under Conditions Now) ----------
const signed = v => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
/** The level NOW (NOAA predictions, the drawn curve), clearly rising or falling; on the right the next
 *  high or low — or, while a later time is chosen in PirateCast, the level at that time (same slot, so
 *  nothing below moves). */
export function renderTideCard(el, cond, { selT = null, label = '' } = {}) {
  const curve = cond?.tideCurve, st = cond?.spot?.sources?.tideName;
  const head = `<div class="pe-k"><i class="pd-sw tide"></i>Tide<span class="tc-src">${st ? `${esc(st)} · ` : ''}NOAA prediction</span></div>`;
  const nowS = curve ? curve.at(cond.now) : null;
  if (!nowS) {
    const wait = !cond || cond._pending?.length;
    el.innerHTML = head + `<div class="tc-row"><div class="tc-now"><span>Now</span><div class="pe-v">${wait ? '<span class="ps-load th-load" role="status" aria-label="Loading tide"></span>' : '<b class="na">–</b>'}</div></div><div class="tc-next"><span>${wait ? '' : 'Not available right now'}</span></div></div>`;
    el.setAttribute('aria-label', wait ? 'Tide: loading' : 'Tide: unavailable');
    return;
  }
  const dir = s => `<span class="tc-dir ${s.rising ? 'up' : 'down'}">${s.rising ? '↑ Rising' : '↓ Falling'}</span>`;
  const sel = selT ? curve.at(selT) : null, next = curve.events.find(e => +e.t > +cond.now);
  const right = sel
    ? `<div class="tc-next tc-at"><span>${esc(label)}</span><b>${signed(sel.height)} ft</b>${dir(sel)}</div>`
    : next ? `<div class="tc-next"><span>Next ${next.type === 'H' ? 'high' : 'low'}</span><b>${signed(next.v)} ft</b><span>${time(next.t)} · in ${mins(Math.max(1, Math.round((+next.t - +cond.now) / 60e3)))}</span></div>` : '<div class="tc-next"></div>';
  el.innerHTML = head + `<div class="tc-row"><div class="tc-now"><span>Now</span><div class="pe-v"><b>${signed(nowS.height)}</b><span class="u">ft</span>${dir(nowS)}</div></div>${right}</div>`;
  el.setAttribute('aria-label', `Tide now ${signed(nowS.height)} feet, ${nowS.rising ? 'rising' : 'falling'}${sel ? `; at ${label} ${signed(sel.height)} feet, ${sel.rising ? 'rising' : 'falling'}` : next ? `; next ${next.type === 'H' ? 'high' : 'low'} ${signed(next.v)} feet at ${time(next.t)}` : ''}`);
}

// ---------- details (current observations; secondary) ----------
const APPROACH = { swell: 'swell (NOAA NWPS)', estimated: 'swell estimated (NWPS split missing)', total: 'no swell split — total height', 'swell+': 'arriving swell incl. 6–10 s (NWPS total × swell share; NWPS SWELL alone counts only > 10 s)' };
const BUOY_NAME = '44084';
export function renderDetails(el, cond) {
  const c = cond.current, src = cond.spot.sources;
  const row = (k, v, s, source) => `<div class="row"><span class="k">${k}</span><span class="v">${v}</span><span class="s">${s || ''}${source ? ' · ' + SOURCE_TAG[source] : ''}</span></div>`;
  let h = '';
  if (c.wind) h += row('Wind', `${compass(c.wind.fromDeg)} ${Math.round(c.wind.mph)} mph${Number.isFinite(c.wind.gustMph) ? `, gusts ${Math.round(c.wind.gustMph)}` : ''}`, c.wind.source === 'obs' ? `${src.obsName}, ${time(c.wind.t)}` : 'NWS', c.wind.source);
  else h += row('Wind', 'Not available');
  const wk = c.usesNwps ? 'Waves · buoy' : 'Waves';
  if (c.waves) h += row(wk, `${c.waves.ft.toFixed(1)} ft${c.waves.periodS ? ` @ ${Math.round(c.waves.periodS)} s` : ''}${Number.isFinite(c.waves.fromDeg) ? ` from ${compass(c.waves.fromDeg)} (${Math.round(c.waves.fromDeg)}°)` : ''}`, c.waves.source === 'obs' ? `${src.buoyName}, ${time(c.waves.t)}` : 'NWS', c.waves.source);
  else h += row(wk, 'Not available', c.usesNwps ? `${src.buoyName}: no recent report` : '');
  if (c.energy) h += row('Shorebreak energy', c.energy.label, 'From wave height & period', 'est');
  // measured wave systems (buoy directional spectrum): each with its own height, period, direction
  const ss = cond.seaState;
  if (ss && ss.partitions?.length) h += row('Wave systems · buoy', ss.partitions.slice(0, 3).map(p => `${(p.hm0 * 3.28084).toFixed(1)} ft ${Math.round(p.tp)} s ${compass(p.dir)}${p.kind === 'wind-sea' ? ' (local wind sea)' : p.kind === 'unknown' ? '' : ''}`).join(' · '),
    `${src.buoyName} spectrum, ${time(ss.t)}${Number.isFinite(ss.onshoreLongHm0) ? ` · toward beach: ${(ss.onshoreLongHm0 * 3.28084).toFixed(1)} ft at ≥ 8 s, ${(ss.onshoreShortHm0 * 3.28084).toFixed(1)} ft shorter-period` : ''}${ss.classified ? '' : ' · wind unknown: not classified'}`, 'obs');
  if (c.usesNwps) {
    if (c.waveModel && c.waveModel.kind === 'breaking') {
      const m = c.waveModel;
      h += row('Waves · breaking (est.)', `${m.ft.toFixed(1)} ft · ${sizeWords(m.ft)}${Number.isFinite(m.periodS) ? ` @ ${Math.round(m.periodS)} s` : ''}${Number.isFinite(m.fromDeg) ? ` from ${compass(m.fromDeg)}` : ''}`,
        `From ${modelLabel(m)} ${m.hsFt.toFixed(1)} ft ~1 km offshore · ${APPROACH[m.approachKind] || ''} ${(m.approachHsM * 3.28084).toFixed(1)} ft${m.correction ? ` · adjusted toward buoy ${BUOY_NAME} ×${m.correction.swell.toFixed(2)} (fading over hours)` : ''}${Number.isFinite(m.te) ? ` · energy period ${m.te.toFixed(1)} s (${m.teApprox})` : ''} · used by the ratings`, 'model');
    } else if (c.waveModel) h += row('Waves · nearshore model', `${c.waveModel.ft.toFixed(1)} ft @ ${Math.round(c.waveModel.periodS)} s from ${compass(c.waveModel.fromDeg)} (${Math.round(c.waveModel.fromDeg)}°)`, `${modelLabel(c.waveModel)}, ~1 km offshore · used by Pirate Score`, 'model');
    else h += row('Waves · nearshore model', 'Not available', 'NOAA NWPS · no Pirate Score without it');
  }
  const ct = c.tide && cond.tideCurve?.at(cond.now), tt = ct ? { ...c.tide, ...ct } : c.tide; // same curve as the chart
  if (tt) h += row('Tide', `${tt.height.toFixed(2)} ft, ${tt.rising ? 'rising' : 'falling'} ${Math.abs(tt.rateFtHr).toFixed(1)} ft/hr`, `NOAA ${src.tideName}`, 'fcst');
  else h += row('Tide', 'Not available');
  // observed water level vs the tide tables (engine/waterlevel.js) and station pressure (supporting evidence)
  const wl = cond.waterLevel;
  if (wl) {
    const used = wl.stations.filter(x => x.used), ftv = m => `${Math.abs(m * 3.28084).toFixed(1)} ft ${m >= 0 ? 'above' : 'below'}`;
    h += wl.status === 'live'
      ? row('Water level', `${ftv(wl.nowM)} tide tables`, `${used.map(x => x.name).join(' & ')} gauge${used.length > 1 ? 's' : ''}, ${time(wl.t)}${wl.inScore ? ` · eases toward ${ftv(wl.offsetM)} over ~${Math.round(wl.halfLifeH / 24 * 10) / 10} days` : ''}`, 'obs')
      : row('Water level', 'No recent gauge reading', wl.inScore ? `typical ${ftv(wl.offsetM)} tide tables assumed` : 'tide tables only', 'est');
  }
  const pr = cond.pressure, pn = cond.stability?.pressure?.note;
  if (pr && pr.status === 'ok' && Number.isFinite(pr.hPa)) h += row('Pressure', `${pr.hPa.toFixed(1)} hPa${Number.isFinite(pr.d3) ? `, ${pr.d3 > 0 ? '+' : pr.d3 < 0 ? '−' : '±'}${Math.abs(pr.d3).toFixed(1)} in 3 h` : ''}`, pn || `${pr.station || 'NOAA'} station, ${time(pr.t)} · supporting evidence only`, 'obs');
  if (c.water) h += row('Water', `${Math.round(c.water.f)}°F`, c.water.where, c.water.source);
  if (c.air) h += row('Air', `${Math.round(c.air.f)}°F`, c.air.where, c.air.source);
  if (c.pop != null) h += row('Rain chance', `${Math.round(c.pop)}%`, 'NWS', 'fcst');
  const sr = cond.daylight.find(r => r.sunset > cond.now);
  if (sr) h += row(sr.sunrise > cond.now ? 'Sunrise' : 'Sunset', time(sr.sunrise > cond.now ? sr.sunrise : sr.sunset), '');
  const n0 = cond.timeline[0];
  if (cond.score.score != null) h += row('Pirate Score', `${cond.score.score.toFixed(1)} ${cond.score.label}${n0.skimmable === false ? ' · night' : ''}`, 'Pirate View', 'est');
  el.innerHTML = h;
}
