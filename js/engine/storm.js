// Storm memory — a continuous erosion / recovery RISK index (0..1) from the recent measured wave
// record at NDBC 44084 (Waverider, 10.6 m depth, ~1 km off Bethany). It is an indicator that the
// beach profile may have changed (more uncertainty), not a measurement of erosion and not a
// statement that a trough or soft sand exists.
//
// Per observation interval (actual elapsed time, gaps > 3 h not bridged):
//   P  = wave power at the buoy, finite-depth group velocity (depth known), Te ≈ APD × 1.15
//        (Tm02 → Te approximation; DPD × 0.9 when APD is missing)
//   Ω  = Hs / (w_s · Tp)  (Dean's dimensionless fall velocity, w_s from calibration)
//   erosive when Ω ≥ erosiveOmega AND P ≥ minErosivePowerKW: index += rate · (P / P_ref) · Δt · (1 − index)
//   constructive when Ω ≤ constructiveOmega AND P ≥ minConstructivePowerKW (some swell, gentle):
//                                                          index −= recoveryRate · Δt · index
//   otherwise (flat, or in-between) the index holds — elapsed time alone restores nothing.
import { wavePowerKW, dimensionlessFallVelocity } from './physics.js';
import { STORM_CALIBRATION } from '../config/calibration.js';

const HOUR = 3600e3;

/** series: [[tMs, hsM, dpdS, apdS, mwdDeg], ...] in any order. → { status, index, peak, ... } */
export function stormMemory(series, now = Date.now(), cfg = STORM_CALIBRATION) {
  if (!Array.isArray(series) || series.length < 12) return { status: 'unknown', index: null };
  const from = now - cfg.windowDays * 24 * HOUR;
  const rows = series.filter(r => r[0] >= from && r[0] <= now && Number.isFinite(r[1])).sort((a, b) => a[0] - b[0]);
  if (rows.length < 12 || (now - rows[rows.length - 1][0]) > 6 * HOUR) return { status: 'unknown', index: null };
  let idx = 0, peak = null, lastErosive = null, erosiveHours = 0;
  for (let i = 1; i < rows.length; i++) {
    const [t0] = rows[i - 1], [t1, hs, dpd, apd] = rows[i];
    const dt = (t1 - t0) / HOUR;
    if (!(dt > 0) || dt > 3) continue;
    const te = Number.isFinite(apd) ? apd * 1.15 : Number.isFinite(dpd) ? dpd * 0.9 : null;
    const tp = Number.isFinite(dpd) ? dpd : Number.isFinite(apd) ? apd * 1.3 : null;
    if (!te || !tp) continue;
    const P = wavePowerKW(hs, te, cfg.buoyDepthM), omega = dimensionlessFallVelocity(hs, cfg.sedimentFallVelocity, tp);
    if (!peak || hs > peak.hsM) peak = { hsM: hs, periodS: tp, powerKW: P, t: new Date(t1) };
    if (omega >= cfg.erosiveOmega && P >= cfg.minErosivePowerKW) {
      idx += cfg.erosionRatePerH * (P / cfg.erosionReferencePowerKW) * dt * (1 - idx);
      lastErosive = t1; erosiveHours += dt;
    } else if (omega <= cfg.constructiveOmega && P >= cfg.minConstructivePowerKW) {
      idx -= cfg.recoveryRatePerH * dt * idx;
    }
  }
  idx = Math.max(0, Math.min(1, idx));
  return {
    status: 'ok', index: Math.round(idx * 1000) / 1000, peak, erosiveHours: Math.round(erosiveHours * 10) / 10,
    lastErosiveAt: lastErosive ? new Date(lastErosive) : null,
    hoursSinceErosive: lastErosive ? Math.round((now - lastErosive) / HOUR) : null,
    high: idx >= cfg.highIndex,
  };
}
