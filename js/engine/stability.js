// Session-window stability: how each sport's rating is expected to move over the next few hours, and
// why. A layer ON TOP of the ratings — it never changes a score (the rating for an hour describes that
// hour; a window closing at 11 does not make 9 o'clock worse). Each sport is judged on its own
// trajectory, so a wind that ends the skim window can leave surfing unchanged. Pure.
//
// Classes: stable · improving · closing · closing-fast · shifting · uncertain.
// Drivers are found by counterfactual rescoring: the later hour is scored again with one input (wind,
// tide, waves, rain) held at its value at the start, and the inputs that undo most of the change are
// named. Thresholds are EXPERIMENTAL (config/calibration.js STABILITY_CALIBRATION).
import { STABILITY_CALIBRATION } from '../config/calibration.js';
import { windRelation, angDiff, labelFor } from './score.js';
import { pressureNote } from './pressure.js';

export const STABILITY_VERSION = '0.1.0';
export const STABILITY_CLASSES = ['stable', 'improving', 'closing', 'closing-fast', 'shifting', 'uncertain'];
const HOUR = 3600e3;
const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass8 = deg => POINTS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const finite = Number.isFinite;
const SPORT_KEYS = ['skim', 'body', 'surf'];

/** Wind evolution from the start step over the horizon (sport-independent). */
export function windTrend(start, steps, facing, cfg = STABILITY_CALIBRATION) {
  const w0 = start.wind, rel0 = windRelation(facing, w0);
  const out = { relationNow: rel0, maxRampMphPerH: null, rampAt: null, gustRiseMph: null, shiftDeg: null, shiftAt: null, shiftTo: null, transitions: [] };
  if (!w0 || !finite(w0.mph)) return out;
  let prevRel = rel0;
  for (const s of steps) {
    const w = s.wind; if (!w || !finite(w.mph)) continue;
    // hourly ramp: compare with the step about an hour before
    const back = steps.find(x => x.t >= s.t - HOUR && x.t < s.t && x.wind && finite(x.wind.mph)) || (s.t - start.t <= HOUR ? start : null);
    if (back && s.t - back.t >= 0.75 * HOUR) {
      const rate = (w.mph - back.wind.mph) / ((s.t - back.t) / HOUR);
      if (out.maxRampMphPerH == null || Math.abs(rate) > Math.abs(out.maxRampMphPerH)) { out.maxRampMphPerH = Math.round(rate * 10) / 10; out.rampAt = s.t; }
    }
    if (finite(w.gustMph) && finite(w0.gustMph ?? w0.mph)) { const g = w.gustMph - (w0.gustMph ?? w0.mph); if (out.gustRiseMph == null || g > out.gustRiseMph) out.gustRiseMph = Math.round(g * 10) / 10; }
    if (finite(w.fromDeg) && finite(w0.fromDeg) && w.mph >= cfg.minShiftMph && w0.mph >= cfg.minShiftMph) {
      const d = angDiff(w.fromDeg, w0.fromDeg);
      if (out.shiftDeg == null || d > out.shiftDeg) out.shiftDeg = Math.round(d);
      if (d >= cfg.shiftDeg && !out.shiftAt) { out.shiftAt = s.t; out.shiftTo = compass8(w.fromDeg); }
    }
    const rel = windRelation(facing, w);
    if (rel && prevRel && rel !== prevRel && rel !== 'calm' && prevRel !== 'calm') out.transitions.push({ from: prevRel, to: rel, at: s.t });
    if (rel && rel !== 'calm') prevRel = rel;
  }
  return out;
}

/** Plain words for how the wind changes between two samples (for the driver line). */
export function windWords(w0, w1, facing) {
  if (!w0 || !w1 || !finite(w0.mph) || !finite(w1.mph)) return 'wind changes';
  const r0 = windRelation(facing, w0), r1 = windRelation(facing, w1), dv = w1.mph - w0.mph;
  if (r1 === 'onshore' && r0 !== 'onshore') return 'winds turning onshore';
  if (r1 === 'onshore' && dv >= 3) return 'onshore winds increasing';
  if (r1 === 'offshore' && r0 !== 'offshore') return 'winds becoming offshore';
  if (r1 === 'offshore' && dv >= 4) return 'offshore wind strengthening';
  if (r1 === 'cross-shore' && r0 === 'offshore') return 'wind turning cross-shore';
  if (dv <= -4) return 'winds easing';
  if (dv >= 4) return 'wind picking up';
  if (finite(w1.gustMph) && finite(w0.gustMph) && w1.gustMph - w0.gustMph >= 6) return 'gusts building';
  if (finite(w0.fromDeg) && finite(w1.fromDeg) && angDiff(w0.fromDeg, w1.fromDeg) >= 45) return `wind shifting ${compass8(w1.fromDeg)}`;
  return dv > 0 ? 'wind picking up' : 'winds easing';
}
const tideDir = (s0, s1) => { const h0 = s0.tide?.height, h1 = s1.tide?.height; return !finite(h0) || !finite(h1) ? null : h1 < h0 ? 'drops' : 'rises'; };
const tideWords = (s0, s1) => ({ drops: 'the tide dropping', rises: 'the tide rising' }[tideDir(s0, s1)] || 'the tide changing');
const waveWords = (s0, s1) => (finite(s0.waves?.ft) && finite(s1.waves?.ft) && s1.waves.ft < s0.waves.ft ? 'waves easing' : 'waves building');

/**
 * Stability for one start step.
 *  timeline: the 15-min timeline (each step: t, wind, tide, tideNorm, anomalyFt, waves, pop, thunder,
 *            skimmable, sports.{skim,body,surf}.score, sports.*.confidenceInfo)
 *  i:        index of the start step
 *  rescore:  sample → { skim, body, surf } scores (the app's own engines)
 *  ctx:      { facing, now, obsWind (observed wind now) | null, forecastWindNow | null, pressure | null }
 *            pressureCanFlag (experimental, default false)
 * → { t, version, horizonEnd, wind: windTrend, pressure, mismatch, sports: { key: { class, from, change, at, drivers, driverWords } } } | null
 */
export function stabilityAt(timeline, i, rescore, ctx, cfg = STABILITY_CALIBRATION) {
  const s0 = timeline[i];
  if (!s0 || s0.skimmable === false) return null;               // night: no session to describe
  const t0 = +s0.t, end = t0 + cfg.horizonH * HOUR;
  const steps = [];
  for (let j = i + 1; j < timeline.length && +timeline[j].t <= end; j++) {
    if (timeline[j].skimmable === false) break;                 // the session window ends at dark
    steps.push(timeline[j]);
  }
  if (!steps.length || +steps.at(-1).t - t0 < HOUR) return { t: s0.t, version: STABILITY_VERSION, horizonEnd: steps.at(-1)?.t ?? s0.t, ending: true, wind: null, pressure: null, sports: {} };
  const wind = windTrend(s0, steps, ctx.facing, cfg);
  const windChangeAhead = !!(wind.transitions.length || wind.shiftAt || (finite(wind.maxRampMphPerH) && Math.abs(wind.maxRampMphPerH) >= cfg.rampMphPerH));
  const lead = (t0 - +ctx.now) / HOUR;
  const nearNow = lead <= 1;
  const pressure = nearNow && ctx.pressure ? { ...ctx.pressure, note: pressureNote(ctx.pressure, windChangeAhead) } : null;
  // observed wind far from what the forecast says for now: the forecast's timing is in doubt
  let mismatch = null;
  const ow = ctx.obsWind, fw = ctx.forecastWindNow;
  if (nearNow && ow && fw && finite(ow.mph) && finite(fw.mph)) {
    const dv = Math.abs(ow.mph - fw.mph), dd = finite(ow.fromDeg) && finite(fw.fromDeg) && Math.max(ow.mph, fw.mph) >= cfg.minShiftMph ? angDiff(ow.fromDeg, fw.fromDeg) : 0;
    if (dv >= cfg.obsMismatchMph || dd >= cfg.obsMismatchDeg) mismatch = { obsMph: Math.round(ow.mph), fcstMph: Math.round(fw.mph), deg: Math.round(dd) };
  }
  const sports = {};
  for (const k of SPORT_KEYS) {
    const a = s0.sports?.[k]?.score;
    if (!finite(a)) continue;
    const S = steps.map(x => ({ t: x.t, v: x.sports?.[k]?.score, x }));
    const known = S.filter(q => finite(q.v));
    const r = { class: 'stable', from: a, change: 0, at: null, drivers: [], reason: null };
    sports[k] = r;
    if (known.length < S.length / 2) { r.class = 'uncertain'; r.reason = 'Forecast incomplete for the next hours'; continue; }
    // Forecast UNCERTAINTY is kept apart from forecast DETERIORATION: it is recorded as a reason, and only
    // replaces the class when the trajectory itself says nothing (steady / shifting).
    let unsure = null;
    if (mismatch) unsure = `Observed wind (${mismatch.obsMph} mph) differs from the forecast (${mismatch.fcstMph} mph)${mismatch.deg >= cfg.obsMismatchDeg ? ` by ${mismatch.deg}°` : ''}`;
    else if (cfg.lowConfidenceUncertain && lead <= 24 && s0.sports?.[k]?.confidenceInfo?.environment?.level === 'low') unsure = 'Low confidence in the wave and weather forecast';
    else if (PRESSURE_FLAG(ctx, pressure, windChangeAhead)) unsure = pressure.note;
    const fastEnd = t0 + cfg.fastH * HOUR;
    let lo = known[0], hi = known[0];
    for (const q of known) { if (q.v < lo.v) lo = q; if (q.v > hi.v) hi = q; }
    // a change counts only if it is big enough AND moves the rating to another band (Poor / Fair / Good /
    // Epic) of THIS sport at THIS beach — a Good session that stays Good is not "closing"
    const band = v => labelFor(v).min, b0 = band(a);
    const worse = q => q.v <= a - cfg.changePts && band(q.v) < b0, better = q => q.v >= a + cfg.changePts && band(q.v) > b0;
    const fastLo = known.filter(q => +q.t <= fastEnd && q.v <= a - cfg.fastPts && band(q.v) < b0).reduce((m, q) => (q.v < m.v ? q : m), { v: Infinity });
    const firstDown = known.find(worse), firstUp = known.find(better);
    if (Math.max(a, hi.v) < cfg.minRelevant) { r.class = 'stable'; r.note = 'poor throughout'; continue; }
    let target = null;
    if (finite(fastLo.v)) { r.class = 'closing-fast'; target = fastLo; r.at = firstDown?.t ?? fastLo.t; }
    else if (firstDown && (!firstUp || +firstDown.t <= +firstUp.t)) { r.class = 'closing'; target = lo; r.at = firstDown.t; }
    else if (firstUp) { r.class = 'improving'; target = hi; r.at = firstUp.t; }
    else if (wind.shiftAt || wind.transitions.length) {
      r.class = 'shifting'; r.at = wind.shiftAt || wind.transitions[0].at;
      const tw = steps.find(x => +x.t === +r.at)?.wind;
      r.shiftTo = wind.shiftTo || (tw && finite(tw.fromDeg) ? compass8(tw.fromDeg) : null);
    }
    if (unsure) { r.uncertainty = unsure; if (r.class === 'stable' || r.class === 'shifting') { r.class = 'uncertain'; r.reason = unsure; r.at = null; } }
    r.label = labelFor(a).label;
    if (r.class === 'closing' && a >= cfg.goodNow) r.shortWindow = true;
    if (target) {
      r.change = Math.round((target.v - a) * 10) / 10;
      r.drivers = drivers(s0, target.x, k, target.v, a, rescore, cfg);
      r.driverWords = r.drivers.map(d => d.key === 'wind' ? windWords(s0.wind, target.x.wind, ctx.facing) : d.key === 'tide' ? tideWords(s0, target.x) : d.key === 'waves' ? waveWords(s0, target.x) : 'rain moving in');
      r.tideDir = tideDir(s0, target.x);
      // the change reverses inside the horizon (e.g. building swell that grows too big to skim)
      const after = known.filter(q => +q.t > +target.t);
      const back = r.class === 'improving' ? after.find(q => q.v <= target.v - cfg.changePts) : after.find(q => q.v >= target.v + cfg.changePts);
      if (back) r.reverseAt = back.t;
    }
  }
  return { t: s0.t, version: STABILITY_VERSION, horizonEnd: steps.at(-1).t, wind, pressure, mismatch, sports };
}
// experimental and OFF by default (PRESSURE_CALIBRATION.canFlagUncertain): a rapid fall with no forecast wind change
const PRESSURE_FLAG = (ctx, p, windChangeAhead) => ctx.pressureCanFlag === true && p?.trend === 'falling-rapidly' && !windChangeAhead;

/** Counterfactual attribution: which inputs, held at their start values, undo the change? */
function drivers(s0, s1, k, v1, v0, rescore, cfg) {
  const change = v1 - v0;
  if (!change) return [];
  const swaps = {
    wind: { wind: s0.wind },
    tide: { tide: s0.tide, tideNorm: s0.tideNorm, anomalyFt: s0.anomalyFt },
    waves: { waves: s0.waves },
    rain: { pop: s0.pop, thunder: s0.thunder },
  };
  const out = [];
  for (const [key, patch] of Object.entries(swaps)) {
    let v;
    try { v = rescore({ ...s1, ...patch })?.[k]; } catch { v = null; }
    if (!finite(v)) continue;
    const undone = (v - v1) / -change;        // 1 = this input alone explains the whole change
    out.push({ key, share: Math.round(undone * 100) / 100 });
  }
  out.sort((x, y) => y.share - x.share);
  const named = out.filter(d => d.share >= cfg.driverShare);
  return (named.length ? named : out.filter(d => d.share > 0.15).slice(0, 1)).slice(0, 2);
}

/** The sentence for one sport. fmt(Date) formats a time ("11 AM"). */
export function stabilityText(r, fmt) {
  if (!r) return null;
  const at = r.at ? ` around ${fmt(r.at)}` : '';
  const w = r.driverWords || [], keys = (r.drivers || []).map(d => d.key);
  // "winds becoming offshore as the tide drops": the tide reads as the setting of the other change
  const why = w.length === 2 ? (keys[1] === 'tide' && r.tideDir ? `${w[0]} as the tide ${r.tideDir}` : keys[0] === 'tide' && r.tideDir ? `${w[1]} as the tide ${r.tideDir}` : `${w[0]} and ${w[1]}`) : w[0] || '';
  const unsure = r.uncertainty && r.class !== 'uncertain' ? ' (timing uncertain)' : '';
  const rev = r.reverseAt ? (r.class === 'improving' ? `, then fading after ${fmt(r.reverseAt)}` : `, then recovering after ${fmt(r.reverseAt)}`) : '';
  switch (r.class) {
    case 'closing-fast': return `Window closing fast${why ? ` — ${why}` : ''}${at}${rev}${unsure}`;
    case 'closing': return (r.shortWindow ? `Good conditions now, but the session window may be short${why ? ` — ${why}` : ''}${at}` : `Window closing${why ? ` — ${why}` : ''}${at}`) + rev + unsure;
    case 'improving': return `Conditions improving${why ? ` — ${why}` : ''}${at}${rev}${unsure}`;
    case 'shifting': return `Wind shifting${r.shiftTo ? ` ${r.shiftTo}` : ''}${at} — little change in the rating`;
    case 'uncertain': return `Forecast uncertain — ${r.reason ? r.reason.charAt(0).toLowerCase() + r.reason.slice(1) : 'forecast incomplete'}; check the live cam`;
    default: return r.note === 'poor throughout' ? 'No real window in the next few hours' : 'Holding steady for the next few hours';
  }
}

/** Compact archive form: class codes and the main numbers (no prose). */
export function stabilitySummary(st) {
  if (!st) return null;
  return {
    t: st.t, version: st.version, horizonEnd: st.horizonEnd, ending: !!st.ending,
    wind: st.wind ? { rel: st.wind.relationNow, ramp: st.wind.maxRampMphPerH, rampAt: st.wind.rampAt, gustRise: st.wind.gustRiseMph, shiftDeg: st.wind.shiftDeg, shiftAt: st.wind.shiftAt, transitions: st.wind.transitions } : null,
    pressure: st.pressure ? { status: st.pressure.status, t: st.pressure.t, hPa: st.pressure.hPa, d1: st.pressure.d1, d3: st.pressure.d3, d6: st.pressure.d6, trend: st.pressure.trend } : null,
    mismatch: st.mismatch || null,
    sports: Object.fromEntries(Object.entries(st.sports || {}).map(([k, r]) => [k, { class: r.class, from: r.from, change: r.change, at: r.at, reverseAt: r.reverseAt || null, drivers: r.drivers, reason: r.reason || null, uncertainty: r.uncertainty || null }])),
  };
}
