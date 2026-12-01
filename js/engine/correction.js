// Conservative near-term correction of the NWPS wave forecast from buoy measurements.
//
//   pairs   = for each hourly buoy spectrum in the last `windowH` hours at or after the model run's
//             first hour: ln(measured / modelled) at the buoy, for total Hs and for the APPROACH
//             height the engines use (model: NWPS SWELL; buoy: measured systems that are not local
//             wind sea and travel toward the beach). Model taken at the NWPS node nearest the buoy
//             (must be within maxNodeOffsetKm). The two definitions of "swell" differ (SWAN's own
//             split vs wave-age on measured systems): the approach ratio corrects the model toward
//             what the engines need — energy measured heading for the beach — not toward SWAN's label.
//   log     = median of the pairs, shrunk toward 0 by n / (n + n0), limited to ±ln(maxFactor);
//             no correction with < minPairs pairs or when the pairs disagree (MAD > maxSpreadLog)
//   weight  = exp(−lead / τ) · freshness(age of last record) · exp(−distance(buoy, spot node) / L),
//             0 beyond maxLeadH and for any time before the last measurement window
//   factor  = exp(log · weight) — applied to that hour's model heights (originals kept)
// Today's discrepancy is never assumed permanent: it is re-estimated from the newest pairs on every
// load and fades within hours.
import { CORRECTION_CALIBRATION } from '../config/calibration.js';
import { BUOYS, distanceKm } from '../config/buoys.js';
import { seaState } from './spectrum.js';
import { feature } from '../config/features.js';

const HOUR = 3600e3, FT = 3.28084;
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * records: /api/buoy?spectra= records (newest first or any order); nwps: wrapped run (at(id, t));
 * nodes: [{ id, lat, lon }] (spots' NWPS points); windAt(t) → wind or null; now (ms).
 * → { status: 'ok' | 'none', reason?, buoy, node, pairs, total: { log, n, mad }, swell: {...}, lastObsT, weightFor(spotNode, t) }
 */
export function buildCorrection({ records, nwps, nodes, windAt, now, facing = null, buoyId = '44084', cfg = CORRECTION_CALIBRATION }) {
  const none = reason => ({ status: 'none', reason, weightFor: () => 0, factorsFor: () => ({ total: 1, swell: 1, weight: 0 }) });
  const buoy = BUOYS[buoyId];
  if (!buoy || !Array.isArray(records) || !records.length || !nwps) return none('no buoy spectra or model');
  const near = (nodes || []).map(n => ({ ...n, d: distanceKm(buoy, n) })).sort((a, b) => a.d - b.d)[0];
  if (!near || near.d > cfg.maxNodeOffsetKm) return none('no model node at the buoy');
  const recs = records.map(r => ({ ...r, tm: Date.parse(r.t) })).filter(r => r.tm <= now && r.tm >= now - cfg.windowH * HOUR).sort((a, b) => b.tm - a.tm);
  if (!recs.length) return none('no recent buoy spectra');
  const lastObsT = recs[0].tm;
  const pairs = [];
  for (const r of recs) {
    const m = nwps.at(near.id, new Date(r.tm));
    if (!m || !Number.isFinite(m.ft)) continue;                 // model run does not cover that hour
    const st = seaState(r, windAt ? windAt(new Date(r.tm)) : null, facing);
    if (!st) continue;
    const mT = m.ft / FT, mS = Number.isFinite(m.swellFt) ? m.swellFt / FT : null;
    pairs.push({ t: new Date(r.tm), logTe: st.classified && st.swellTe > 0 && m.periodS > 0 && st.onshoreSwellHm0 >= 0.1 ? Math.log(st.swellTe / m.periodS) : null, buoyTotal: st.totalHm0, modelTotal: mT, buoySwell: st.classified ? st.onshoreSwellHm0 : null, modelSwell: mS,
      logTotal: mT >= cfg.minModelHsM && st.totalHm0 > 0 ? Math.log(st.totalHm0 / mT) : null,
      logSwell: st.classified && mS != null && mS >= cfg.minModelHsM && st.onshoreSwellHm0 > 0 ? Math.log(st.onshoreSwellHm0 / mS) : null });
  }
  const est = key => {
    const v = pairs.map(p => p[key]).filter(Number.isFinite);
    if (v.length < cfg.minPairs) return { log: 0, n: v.length, mad: null, used: false, why: 'too few pairs' };
    const med = median(v), mad = median(v.map(x => Math.abs(x - med)));
    if (mad > cfg.maxSpreadLog) return { log: 0, n: v.length, mad, used: false, why: 'pairs disagree' };
    const lim = Math.log(cfg.maxFactor), shr = med * v.length / (v.length + cfg.shrinkN0);
    return { log: Math.max(-lim, Math.min(lim, shr)), raw: med, n: v.length, mad, used: true };
  };
  const total = est('logTotal'), swell = est('logSwell');
  if (!total.used && !swell.used) return { ...none(total.why || swell.why), pairs, total, swell, node: near, lastObsT: new Date(lastObsT) };
  const ageH = (now - lastObsT) / HOUR;
  const fresh = ageH <= cfg.freshFullH ? 1 : ageH >= cfg.freshZeroH ? 0 : (cfg.freshZeroH - ageH) / (cfg.freshZeroH - cfg.freshFullH);
  const weightFor = (node, t, tau = cfg.tauH) => {
    const lead = (t.getTime() - lastObsT) / HOUR;
    if (!(lead >= -0.5) || lead > cfg.maxLeadH || !node) return 0;  // never earlier hours, never past 24 h
    return fresh * Math.exp(-Math.max(0, lead) / tau) * Math.exp(-distanceKm(buoy, node) / cfg.spatialKm);
  };
  // approach height: its own estimate and a faster decay; without one (no wind to classify the
  // measured systems) it is left uncorrected rather than borrowing the total-height ratio
  const corrected = (node, t) => {
    const w = weightFor(node, t), ws = swell.used ? weightFor(node, t, cfg.approachTauH) : 0;
    return { total: Math.exp(total.log * w), swell: Math.exp(swell.log * ws), weight: w, swellWeight: ws };
  };
  // hybrid: tendency-persistence anchor = mean log ratio of the newest 1–2 pairs (≤ anchorMaxGapH apart)
  const H = cfg.hybrid || {}, hLim = Math.log(H.maxFactor || 2);
  const anchor = key => {
    const v = pairs.filter(p => Number.isFinite(p[key])); if (!v.length) return null;
    const use = v.slice(0, H.anchorRecords || 1).filter(p => v[0].t - p.t <= (H.anchorMaxGapH ?? 1.5) * HOUR);
    const m = use.reduce((a, p) => a + p[key], 0) / use.length;
    return Math.max(-hLim, Math.min(hLim, m));
  };
  const aT = anchor('logTotal'), aS = anchor('logSwell'), aTe = anchor('logTe');   // aTe: measured Te / model Tp
  const m0 = nwps.at(near.id, new Date(lastObsT));
  const hybridWeight = (node, t, key) => {
    const lead = (t.getTime() - lastObsT) / HOUR;
    if (!(lead >= -0.5) || lead > cfg.maxLeadH || !node) return 0;
    const m = nwps.at(near.id, t), a = key === 'swellFt' ? m0?.swellFt : m0?.ft, b = key === 'swellFt' ? m?.swellFt : m?.ft;
    const change = a > 0 && b > 0 ? Math.abs(Math.log(b / a)) : 0;   // the model's own predicted change since the measurement
    return fresh * Math.exp(-Math.max(0, lead) / (H.tauH || 6)) * Math.exp(-change / (H.deltaLog || Infinity)) * Math.exp(-distanceKm(buoy, node) / cfg.spatialKm);
  };
  const hybrid = (node, t) => {
    const c = corrected(node, t);
    if (aT == null && aS == null) return { ...c, hybridWeight: 0, swellHybridWeight: 0 };
    const wT = aT == null ? 0 : hybridWeight(node, t, 'ft'), wS = aS == null ? 0 : hybridWeight(node, t, 'swellFt');
    const lt = Math.log(c.total), ls = Math.log(c.swell);
    return { total: Math.exp(wT * (aT ?? 0) + (1 - wT) * lt), swell: Math.exp(wS * (aS ?? 0) + (1 - wS) * ls), weight: Math.max(c.weight, wT), swellWeight: Math.max(c.swellWeight, wS), hybridWeight: wT, swellHybridWeight: wS };
  };
  // factorsFor follows cfg.mode; every mode also returns the other baselines for comparison/storage
  const mode = cfg.mode || (feature('hybridForecast') ? 'hybrid' : 'corrected');
  const factorsFor = (node, t) => {
    const c = corrected(node, t), h = hybrid(node, t);
    const pick = mode === 'raw' ? { total: 1, swell: 1, weight: 0, swellWeight: 0 } : mode === 'corrected' ? c : h;
    const teW = aTe == null ? 0 : hybridWeight(node, t, 'swellFt');
    return { ...pick, teLog: aTe, teWeight: teW, mode, baselines: { corrected: { total: c.total, swell: c.swell }, hybrid: { total: h.total, swell: h.swell } } };
  };
  const persistence = { totalHm0: pairs[0]?.buoyTotal ?? null, swellHm0: pairs[0]?.buoySwell ?? null, t: new Date(lastObsT) };
  return { status: 'ok', buoy: buoyId, node: near, pairs, total, swell, anchor: { total: aT, swell: aS, teRatio: aTe == null ? null : Math.exp(aTe) }, persistence, mode, lastObsT: new Date(lastObsT), freshness: fresh, weightFor, factorsFor };
}

/** Apply to one model sample (before engine/surf.js). Originals kept; swell never exceeds total. */
export function applyCorrection(w, f) {
  if (!w || !f) return w;
  if (f.teWeight > 0.005 && Number.isFinite(f.teLog)) w = { ...w, teMeasured: { log: f.teLog, weight: f.teWeight } };
  if (!(f.weight > 0.005 || f.swellWeight > 0.005)) return w;
  const ft = w.ft * f.total, swellFt = Number.isFinite(w.swellFt) ? Math.min(ft, w.swellFt * f.swell) : w.swellFt;
  const b = f.baselines;
  return { ...w, ft, swellFt, modelFt: w.ft, modelSwellFt: w.swellFt,
    correction: { mode: f.mode || 'corrected', total: +f.total.toFixed(3), swell: +f.swell.toFixed(3), weight: +f.weight.toFixed(3), swellWeight: +(f.swellWeight ?? 0).toFixed(3),
      ...(b ? { correctedFt: +(w.ft * b.corrected.total).toFixed(2), hybridFt: +(w.ft * b.hybrid.total).toFixed(2) } : {}) } };
}
