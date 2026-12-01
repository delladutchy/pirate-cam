// Observed water level vs the tide tables: the "residual" (observed − predicted) — storm surge, wind
// setdown, and sea level standing above the 1983–2001 epoch the predictions are referenced to. It is
// measured at NOAA CO-OPS gauges (Lewes, Ocean City Inlet; none on the ocean beaches themselves) and
// added to the predicted tide for the skim engine's water depth and tide position. Pure.
//
// Forecast: residual(L) = offset + (now − offset)·0.5^(L / halfLife) — today's departure fades toward
// the typical offset rather than to zero (config/calibration.js WATER_LEVEL_CALIBRATION has the
// evidence). The observed residual ALREADY contains the inverse-barometer and wind setup/setdown
// effects, so nothing separate is added for pressure or wind (that would count them twice).
import { WATER_LEVEL_CALIBRATION } from '../config/calibration.js';

export const WATER_LEVEL_VERSION = '2.0.0'; // 2.0.0: two stations, median "now", relax to offset (was: Lewes latest value → 0, 12 h)
const FT = 3.28084, MIN = 60e3, HOUR = 3600e3;

/** Great-circle distance (km). */
export function km(a, b) {
  const R = Math.PI / 180, dLat = (b.lat - a.lat) * R, dLon = (b.lon - a.lon) * R;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

/** One station's live residual from matched 6-min pairs [{t: ms, r: ft}] (oldest → newest):
 *  the median of the pairs in the newest `currentWindowMin` (robust to a single spike). */
export function stationNow(pairs, cfg = WATER_LEVEL_CALIBRATION) {
  if (!Array.isArray(pairs) || !pairs.length) return null;
  const tN = pairs.at(-1).t, win = pairs.filter(p => p.t >= tN - cfg.currentWindowMin * MIN);
  return { t: tN, residualFt: Math.round(median(win.map(p => p.r)) * 1000) / 1000, n: win.length };
}

/**
 * Combine the stations for one spot. readings: { stationId: { t (Date|ms), residualFt, medianFt?, n? } | null }.
 * → { status: 'live' | 'offset-only', nowM, offsetM, halfLifeH, t, stations: [...], disagreeM, factors: [{why, x, when}] }
 */
export function combineResidual(spot, readings, now, cfg = WATER_LEVEL_CALIBRATION) {
  const nowMs = +now, rows = [];
  for (const [id, st] of Object.entries(cfg.stations)) {
    if (!readings || !(id in readings)) continue;
    const r = readings[id], dist = km(spot, st);
    const tMs = r ? +new Date(r.t) : NaN, v = r ? (Number.isFinite(r.medianFt) ? r.medianFt : r.residualFt) : NaN;
    const ageMin = Number.isFinite(tMs) ? (nowMs - tMs) / MIN : null;
    const used = Number.isFinite(v) && ageMin != null && ageMin <= cfg.maxAgeMin && ageMin >= -10;
    rows.push({ id, name: st.name, km: Math.round(dist * 10) / 10, residualM: Number.isFinite(v) ? Math.round(v / FT * 1000) / 1000 : null, ageMin: ageMin == null ? null : Math.round(ageMin), used, w: 0 });
  }
  const use = rows.filter(r => r.used);
  // inverse-distance² weights: the nearer gauge dominates (Dewey ≈ 92 % Lewes; Bethany ≈ 58 % Ocean City)
  const W = use.reduce((a, r) => a + 1 / Math.max(1, r.km) ** 2, 0);
  for (const r of use) r.w = Math.round(1 / Math.max(1, r.km) ** 2 / W * 1000) / 1000;
  const factors = [];
  const disagreeM = use.length >= 2 ? Math.round((Math.max(...use.map(r => r.residualM)) - Math.min(...use.map(r => r.residualM))) * 1000) / 1000 : null;
  if (!use.length) {
    factors.push({ why: 'Live water level unavailable — water depth from the tide tables only', x: 0.95, when: 'all' });
    return { status: 'offset-only', nowM: null, offsetM: cfg.offsetM, halfLifeH: cfg.halfLifeH, t: null, stations: rows, disagreeM, factors };
  }
  const nowM = Math.round(use.reduce((a, r) => a + r.w * r.residualM, 0) * 1000) / 1000;
  if (disagreeM != null && disagreeM > cfg.disagreeM) factors.push({ why: `Water-level gauges disagree by ${(disagreeM * FT).toFixed(1)} ft`, x: 0.95, when: 'all' });
  const dep = nowM - cfg.offsetM;
  if (Math.abs(dep) > cfg.largeDepartureM) factors.push({ why: `Water running ${(Math.abs(dep) * FT).toFixed(1)} ft ${dep > 0 ? 'above' : 'below'} its usual level — how long it lasts is uncertain`, x: 0.95, when: 'ahead' });
  // the blend's time: weighted reading time (the decay runs from it, so an older reading has already faded)
  const t = new Date(nowMs - use.reduce((a, r) => a + r.w * r.ageMin, 0) * MIN);
  const oldest = Math.max(...use.map(r => r.ageMin));
  if (oldest > cfg.freshMin) factors.push({ why: `Water-level reading is ${Math.round(oldest / 60 * 10) / 10} h old`, x: 0.97, when: 'all' });
  return { status: 'live', nowM, offsetM: cfg.offsetM, halfLifeH: cfg.halfLifeH, t, stations: rows, disagreeM, factors };
}

/** Residual (ft) to add to the predicted tide at time t. */
export function residualAt(wl, t, now) {
  if (!wl) return 0;
  if (+t < +now - 15 * MIN) return 0;   // past steps keep the tables (nothing is scored there)
  if (wl.status !== 'live') return wl.offsetM * FT;
  const lead = Math.max(0, (+t - +(wl.t ?? now)) / HOUR);   // from the reading, not from now
  return (wl.offsetM + (wl.nowM - wl.offsetM) * Math.pow(0.5, lead / wl.halfLifeH)) * FT;
}
