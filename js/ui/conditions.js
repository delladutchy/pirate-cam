// Score details (follow the selected time), the Tide card's header, live observations.
import { outlookRow } from './stability.js';
import { time, hour, compass, esc, mins, SOURCE_TAG } from './format.js';
import { sizeWords } from '../engine/surf.js';
import { surfaceQuality, SURFACE } from '../engine/surface.js';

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

// ---------- Score details ----------
// The end of the Score sheet: why this score (its factors and reasons, confidence), then one level deeper
// behind "Readings & sources": each fact once (gusts, wave direction, the model run, surface, tide rate),
// the live observations with their stations and times. The advice sentence opens the sheet (#sdTake).
export function mountScore(el, cond) {
  const notCfg = cond.score.reason === 'not-configured';
  el.className = 'score';
  el.innerHTML = `
    ${notCfg ? '' : '<h3 class="sd-h">Why this score</h3><div class="factors"></div><ul></ul>'}
    <p class="fine conf-x"></p>
    <details class="why"><summary>Readings &amp; sources</summary>
      <dl class="more"></dl>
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

export function updateScore(el, cond, s, { isNow = s === cond.timeline[0], relation = null, rec = null } = {}) {
  const ul = el.querySelector('.why ul');
  if (ul) ul.innerHTML = s.score != null ? (s.reasons || []).map(r => `<li class="${r.sign === '+' ? 'pos' : 'neg'}"><b>${r.sign === '+' ? '+' : '−'}</b>${esc(r.text)}</li>`).join('') : '';
  // Details: the finer print, each fact once
  const f = facts(s);
  const gust = s.wind && Number.isFinite(s.wind.gustMph) && s.wind.gustMph > s.wind.mph + 0.5 ? `gusts ${Math.round(s.wind.gustMph)} mph` : '';
  const energy = isNow && cond.current.energy ? `${cond.current.energy.label.toLowerCase()} shorebreak (estimate)` : '';
  const rows = [
    ['Wind', [f.wind, gust, relation ? LONG_REL[relation] : ''].filter(Boolean).join(' · ')],
    ['Waves', s.waves ? [f.waves, Number.isFinite(s.waves.fromDeg) ? `from ${compass(s.waves.fromDeg)} (${Math.round(s.waves.fromDeg)}°)` : '', energy].filter(Boolean).join(' · ') : 'Not available'],
    ['Surface', (() => { const q = surfaceQuality(cond.spot.profile?.shoreFacingDeg ?? null, s.wind, s.waves); return q ? `${SURFACE[q.cls].label} (est.) · ${q.why}` : ''; })()],
    ['Model', s.waves ? (s.waves.source === 'model' ? `${modelLabel(s.waves)} · ~1 km offshore` : WAVE_SRC[s.waves.source] || '') : ''],
    ['Tide', s.tide ? [`${s.tide.height.toFixed(1)} ft ${s.tide.rising ? 'rising' : 'falling'}${Number.isFinite(s.tide.rateFtHr) ? ` ${Math.abs(s.tide.rateFtHr).toFixed(1)} ft/hr` : ''}`, `NOAA ${cond.spot.sources?.tideName || 'CO-OPS'} predictions`, 'heights above MLLW'].join(' · ') : 'Not available'],
    ['Outlook', s.night ? '' : outlookRow(cond, s)],   // next few hours, every sport (engine/stability.js; experimental)
  ].filter(([, v]) => v);
  el.querySelector('.more').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  const fx = el.querySelector('.factors');
  if (fx) {
    // weighted core factors show their weight; multipliers (reach, peel) show "×"
    const w = s.weights || cond.spot.profile.weights || {};
    const wt = x => (Number.isFinite(x.w) ? x.w : w[x.key]);
    fx.innerHTML = s.score != null && s.factors?.length
      ? `${s.factors.map(x => `<div class="fx"><span>${FK[x.key] || x.key}<i>${Number.isFinite(wt(x)) ? Math.round(wt(x) * 100) + '%' : '×'}</i></span><span class="fx-bar"><b style="width:${Math.round(x.q * 100)}%"></b></span><span class="fx-v">${x.q.toFixed(2)}</span></div>`).join('')}`
      : '';
  }
  el.querySelector('.conf-x').textContent = s.score != null ? confWhy(s, cond) + (s.night ? ' Night: best times keep to daylight.' : '') : '';
}

/** The Score sheet's opening sentence: the advice (Skim's Go/Wait), else the rating in words. */
export function scoreTake(cond, s, { rec = null, label = 'Now' } = {}) {
  if (!cond) return '';
  if (cond.score.reason === 'not-configured') return 'This beach has no rating yet: its camera, tide and weather are here, its score is not.';
  if (s?.score == null) return 'No score for this time: part of the forecast is missing.';
  if (rec?.head) return `<b>${esc(rec.head)}</b>${rec.sub ? ` ${esc(rec.sub)}` : ''}`;
  return `<b>${esc(label === 'Now' ? 'Now' : label)}: ${s.score.toFixed(1)}, ${esc(String(s.label || '').toLowerCase())}.</b>${s.night ? ' Night: the best times keep to daylight.' : ''}`;
}

// ---------- the Tide card (under Conditions Now) ----------
const signed = v => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
const GL_CHEV = '<svg class="gl-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg>';
const HR = 3600e3;
const hm = d => time(d).replace(':00', '').replace(' AM', 'a').replace(' PM', 'p');

/** The Tide card's still curve: 4 h back to 20 h ahead of now, the highs and lows with their times, a dot
 *  at now. Drawn once per loaded tide (not on time changes); nothing on it is interactive. */
export function renderTideMini(el, cond) {
  const curve = cond?.tideCurve;
  const key = curve ? `${cond.spot?.id}|${+cond.now}|${el.clientWidth}` : 'none';
  if (el.dataset.k === key) return;
  el.dataset.k = key;
  if (!curve) { el.innerHTML = ''; return; }
  const W = Math.max(260, Math.round(el.clientWidth || 340)), H = 58, top = 14, bot = 44;
  const a = +cond.now - 4 * HR, b = +cond.now + 20 * HR;
  const pts = []; for (let t = a; t <= b; t += 15 * 60e3) { const q = curve.at(t); if (q) pts.push([t, q.height]); }
  if (pts.length < 2) { el.innerHTML = ''; return; }
  const hs = pts.map(p => p[1]), lo = Math.min(...hs), hi = Math.max(...hs), span = Math.max(0.5, hi - lo);
  const X = t => ((t - a) / (b - a)) * W, Y = h => top + (1 - (h - lo) / span) * (bot - top);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join('');
  let g = `<path class="tm-area" d="${line}L${W} ${bot + 4}L0 ${bot + 4}Z"/><path class="tm-line" d="${line}"/>`;
  for (const e of curve.events) {
    const t = +e.t; if (t < a + 0.4 * HR || t > b - 0.4 * HR) continue;
    const x = X(t), y = Y(curve.at(t)?.height ?? e.v), up = e.type === 'H';
    const tx = Math.max(16, Math.min(W - 16, x));
    g += `<circle class="tm-ev" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6"/><text class="tm-t${up ? ' h' : ''}" x="${tx.toFixed(1)}" y="${(up ? y - 6 : y + 13).toFixed(1)}" text-anchor="middle">${hm(e.t)}</text>`;
  }
  const n = curve.at(cond.now), nx = X(+cond.now);
  if (n) g += `<line class="tm-now" x1="${nx.toFixed(1)}" x2="${nx.toFixed(1)}" y1="2" y2="${bot + 4}"/><circle class="tm-dot" cx="${nx.toFixed(1)}" cy="${Y(n.height).toFixed(1)}" r="4"/>`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none">${g}</svg>`;
}

/** The Tide sheet: its opening sentence (now, the next turn, the one after; the chosen time when there is
 *  one), the highs and lows day by day, and the source. */
export function renderTideDetail({ take, days, src }, cond, { selT = null, label = '' } = {}) {
  const curve = cond?.tideCurve;
  if (!curve) { take.innerHTML = cond?._pending?.length ? 'Loading the tide…' : 'NOAA\'s tide predictions are not responding right now. Pirate View tries again every 10 minutes.'; days.innerHTML = ''; src.textContent = ''; return; }
  const now = curve.at(cond.now), ev = curve.events.filter(e => +e.t > +cond.now);
  const word = e => (e.type === 'H' ? 'high' : 'low');
  const inMin = e => mins(Math.max(1, Math.round((+e.t - +cond.now) / 60e3)));
  let t = now ? `<b>${now.rising ? 'Rising' : 'Falling'} now, ${signed(now.height)} ft.</b>` : '';
  if (ev[0]) t += ` ${word(ev[0])[0].toUpperCase() + word(ev[0]).slice(1)} tide ${signed(ev[0].v)} ft at ${time(ev[0].t)}, in ${inMin(ev[0])}`;
  if (ev[1]) t += `; then ${ev[1].type === 'H' ? 'up' : 'down'} to a ${word(ev[1])} of ${signed(ev[1].v)} ft at ${time(ev[1].t)}`;
  if (ev[0]) t += '.';
  const sel = selT ? curve.at(selT) : null;
  if (sel) t += ` <span class="sd-at">At ${esc(label)}: ${signed(sel.height)} ft, ${sel.rising ? 'rising' : 'falling'}.</span>`;
  take.innerHTML = t;
  // highs and lows, today and the next three days
  const dayKey = d => d.toLocaleDateString('en-US', { timeZone: 'America/New_York' });
  const order = [], by = new Map();
  for (const e of curve.events) {
    const k = dayKey(e.t); if (+e.t < +cond.now - 18 * HR) continue;
    if (!by.has(k)) { if (order.length >= 4) break; by.set(k, []); order.push(k); }
    by.get(k).push(e);
  }
  const today = dayKey(cond.now), tomorrow = dayKey(new Date(+cond.now + 864e5));
  days.innerHTML = order.map(k => {
    const list = by.get(k), d0 = list[0].t;
    const name = k === today ? 'Today' : k === tomorrow ? 'Tomorrow' : wk(d0);
    return `<div class="td-day"><span class="td-dn">${name}</span>${list.map(e => `<span class="td-e ${e.type === 'H' ? 'h' : 'l'}${+e.t < +cond.now ? ' past' : ''}"><i>${e.type === 'H' ? 'High' : 'Low'}</i><b>${signed(e.v)}<small>ft</small></b><span>${hm(e.t)}</span></span>`).join('')}</div>`;
  }).join('');
  const st = cond.spot?.sources?.tideName, wl = cond.waterLevel;
  const ftv = m => `${Math.abs(m * 3.28084).toFixed(1)} ft ${m >= 0 ? 'above' : 'below'}`;
  src.textContent = `NOAA CO-OPS tide predictions${st ? ` for ${st}` : ''}${curve.source === 'noaa6' ? ' (6-minute curve)' : ''}; heights in feet above mean lower low water (MLLW).`
    + (wl?.status === 'live' ? ` Measured water level now: ${ftv(wl.nowM)} the tide tables (${wl.stations.filter(x => x.used).map(x => x.name).join(' & ')}, ${time(wl.t)}).` : '');
}
/** The level NOW (NOAA predictions, the drawn curve), clearly rising or falling; on the right the next
 *  high or low — or, while a later time is chosen in PirateCast, the level at that time (same slot, so
 *  nothing below moves). */
export function renderTideCard(el, cond, { selT = null, label = '' } = {}) {
  const curve = cond?.tideCurve, st = cond?.spot?.sources?.tideName;
  const head = `<div class="pe-k"><i class="pd-sw tide"></i>Tide<span class="tc-src">${st ? `${esc(st)} · ` : ''}NOAA prediction</span>${GL_CHEV}</div>`;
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
  const sr = cond.daylight.find(r => r.sunset > cond.now);
  if (sr) h += row(sr.sunrise > cond.now ? 'Sunrise' : 'Sunset', time(sr.sunrise > cond.now ? sr.sunrise : sr.sunset), '');
  const n0 = cond.timeline[0];
  if (cond.score.score != null) h += row('Pirate Score', `${cond.score.score.toFixed(1)} ${cond.score.label}${n0.skimmable === false ? ' · night' : ''}`, 'Pirate View', 'est');
  el.innerHTML = h;
}
