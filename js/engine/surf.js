// Shared wave estimates at a beach (all sports) — from the NWPS nearshore model, without
// transforming twice.
//
// 2026-11-28 audit: NWPS (SWAN, ~1 km grid) already refracts and shoals offshore swell toward the
// beach. The first version of this file also scaled the NWPS height by the share of OFFSHORE
// (GFS-Wave, 44009) energy aimed at the beach — a second transformation that discarded energy the
// model had already brought in (the NDBC 44084 Waverider, 1 km off Bethany, measured 0.6 m arriving
// from SE/ESE while that share was 20 %). Now:
//   approach height  = NWPS SWELL height at the node (the local wind sea excluded — with an offshore
//                      wind it travels out to sea); NWPS total height when SWELL isn't available
//   wave power       = deep-water approximation at the node (node depth unknown), Te ≈ 0.9 Tp
//   surf height      = SHARED_CALIBRATION.surfHeightK × Komar–Gaughan(approach, Tp)  [empirical]
//   swell geometry   = the GFS-Wave bulletin's fields (directions / periods / share aimed at the
//                      beach) — used for peel, closeout and longshore geometry only, never to scale
//                      height again.
// Every value carries what it is: model, derived estimate or empirical proxy.
import { FT, komarGaughanM, wavePowerKW, energyPeriodFromPeak, angDiff, G } from './physics.js';
import { SHARED_CALIBRATION, ENERGY_PERIOD_CALIBRATION as TE, SPECTRUM_CALIBRATION } from '../config/calibration.js';
import { feature } from '../config/features.js';

export const SHELF_K = SHARED_CALIBRATION.surfHeightK; // kept name: the one surf-height tuning knob
/** Wave-input pipeline version (approach height, fallback, buoy correction), stored with observations. */
export const WAVE_PIPELINE_VERSION = '2.2.0'; // 2.2: approach V2 (arriving 6–10 s swell, flag approachV2); 2.1: hybrid buoy blend, measured / regime-dependent energy period, short-period local sea

export function breakerHeightM(hsM, periodS, k = SHELF_K) { return k * komarGaughanM(hsM, periodS); }

/** Geometry of the offshore wave fields relative to a beach facing `facing`°: share of energy
 *  aimed at it (H²·cos α over fields < 90° off; fields > 120° off — heading out to sea — left out),
 *  and the energy-weighted period / direction of the aimed fields. Geometry only. */
export function aimedShare(parts, facing) {
  let all = 0, aimed = 0, aT = 0, ax = 0, ay = 0;
  for (const p of parts) {
    const a = angDiff(p.fromDeg, facing), e = p.hsM * p.hsM;
    if (a > 120) continue;
    all += e;
    if (a >= 90) continue;
    const w = e * Math.cos(a * Math.PI / 180);
    aimed += w; aT += w * p.periodS;
    ax += w * Math.sin(p.fromDeg * Math.PI / 180); ay += w * Math.cos(p.fromDeg * Math.PI / 180);
  }
  if (!(all > 0)) return { share: 0, periodS: null, fromDeg: null };
  return { share: aimed / all, periodS: aimed > 0 ? aT / aimed : null, fromDeg: aimed > 0 ? (Math.atan2(ax, ay) * 180 / Math.PI + 360) % 360 : null };
}

/** The same sample with the approach height scaled by k (power ∝ H², surf height recomputed) —
 *  for uncertainty ranges only. */
export function scaleWaves(w, k) {
  if (!w || !Number.isFinite(w.approachHsM)) return w;
  const h = w.approachHsM * k;
  return { ...w, approachHsM: h, powerKW: Number.isFinite(w.powerKW) ? w.powerKW * k * k : w.powerKW, ft: breakerHeightM(h, w.periodS) * FT };
}

/** Everyday size words for a breaking height (ft). */
export function sizeWords(ft) {
  if (!Number.isFinite(ft)) return '';
  return ft < 0.6 ? 'flat' : ft < 1.2 ? 'shin to knee' : ft < 2 ? 'knee to thigh' : ft < 3 ? 'thigh to waist'
    : ft < 4 ? 'waist to chest' : ft < 5.5 ? 'chest to head' : ft < 7 ? 'head high' : 'overhead';
}

const MPH_MS = 0.44704;
const ramp = (x, a, b) => Math.min(1, Math.max(0, (x - a) / (b - a)));   // 0 at a, 1 at b (either order)
/** Wave age ratio x = factor · U · cos(wind vs waves) / c_p: x ≥ 1 is locally forced wind sea
 *  (SPECTRUM_CALIBRATION, Hanson & Phillips); null without wind. */
export function windSeaRatio(periodS, fromDeg, wind, cfg = SPECTRUM_CALIBRATION) {
  if (!wind || !Number.isFinite(wind.mph) || !Number.isFinite(wind.fromDeg) || !Number.isFinite(periodS) || !Number.isFinite(fromDeg) || !(periodS > 0)) return null;
  const cp = G * periodS / (2 * Math.PI), uc = wind.mph * MPH_MS * Math.cos(angDiff(wind.fromDeg, fromDeg) * Math.PI / 180);
  return cfg.windSeaFactor * uc / cp;
}
/** Swell weight of a wave system, 0…1. Never above the app's existing hard rules — 0 wherever they say
 *  "not arriving swell" — and smooth on the swell side so no input causes a step in the approach height:
 *  wave age (0 at x ≥ 1, 1 at x ≤ 0.7), period (0 at ≤ minSwellPeriodS, 1 at 1.5 s above), direction
 *  (0 at ≥ 90° off the shore normal, 1 within 60°: oblique swell also loses height to refraction). */
export function swellWeight(periodS, fromDeg, wind, facing, cfg = SPECTRUM_CALIBRATION) {
  const x = windSeaRatio(periodS, fromDeg, wind, cfg), wAge = x == null ? 1 : ramp(x, 1, 0.7);
  const minT = feature('localSeaPeriodRule') && Number.isFinite(cfg.minSwellPeriodS) ? cfg.minSwellPeriodS : 0;
  const wT = minT > 0 ? ramp(periodS, minT, minT + 1.5) : 1;
  const wDir = Number.isFinite(facing) ? ramp(angDiff(fromDeg, facing), 90, 60) : 1;
  // the weight applies to ENERGY; squared ramps make the height (∝ √energy) change linearly across each edge
  return (wAge * wT * wDir) ** 2;
}
/** Approach V2: NWPS total × √(swell-weighted share of the offshore GFS-Wave energy) — see toBreaking.
 *  Hs² adds over wave fields (Hm0 = 4√m0), so an energy share s is √s of the height.
 *  → { ft, nodeWeight } or null. nodeWeight = swell weight of the NWPS nearshore peak itself (onshore
 *  chop / storms → 0: nothing is added). GFS-Wave '*' (locally generated) fields count 0. */
export function arrivingSwell(waves, parts, facing, wind = null, cfg = SPECTRUM_CALIBRATION) {
  if (!parts || !parts.length || !Number.isFinite(waves.ft) || !Number.isFinite(facing)) return null;
  const E = parts.reduce((a, q) => a + q.hsM * q.hsM, 0);
  if (!(E > 0)) return null;
  const sw = parts.reduce((a, q) => a + (q.local ? 0 : swellWeight(q.periodS, q.fromDeg, wind, facing, cfg)) * q.hsM * q.hsM, 0);
  const xn = windSeaRatio(waves.periodS, waves.fromDeg, wind, cfg);
  return { ft: waves.ft * Math.sqrt(sw / E), share: sw / E, nodeWeight: xn == null ? 1 : ramp(xn, 1, 0.7) };  // nodeWeight blends heights: linear
}

/**
 * waves: the NWPS sample { ft (Hs), swellFt?, periodS (Tp), fromDeg, source: 'model', ... }.
 * parts: GFS-Wave fields for that hour ([{ hsM, periodS, fromDeg }]) or null; facing: beach normal.
 * → the sample with ft = rideable surf height (derived), plus hsFt (model Hs), approachHsM,
 *   approachKind ('swell' | 'total'), te, teApprox, powerKW (deep-water approx), geometry.
 * Non-model samples (the NWS surf-zone height for unrated beaches) are returned unchanged.
 */
export function toBreaking(waves, parts, facing, wind = null) {
  if (!waves || waves.source !== 'model' || !Number.isFinite(waves.ft)) return waves;
  // Approach height, in order of preference (every value says which it is):
  //  'swell'     NWPS SWELL at the node (model)
  //  'estimated' NWPS total × √(non-local share of the offshore GFS-Wave energy) — used only when SWELL
  //              is missing; an energy PROPORTION, not a directional transformation. Live check
  //              (2026-11-28 18Z run, 145 h × 3 nodes): median ×2.2 above SWELL, vs ×4.7 for the total
  //  'total'     NWPS total (no split available at all) — confidence is capped low (engine/confidence.js)
  const swell = Number.isFinite(waves.swellFt) && waves.swellFt >= 0;
  let approachKind = swell ? 'swell' : 'total', approachFt = swell ? waves.swellFt : waves.ft;
  if (!swell && parts && parts.length) {
    const E = parts.reduce((a, q) => a + q.hsM * q.hsM, 0), nl = parts.filter(q => !q.local).reduce((a, q) => a + q.hsM * q.hsM, 0);
    if (E > 0) { approachFt = waves.ft * Math.sqrt(nl / E); approachKind = 'estimated'; }
  } else if (swell && feature('approachV2') && parts && parts.length && Number.isFinite(facing)) {
    // HSWELL is SWAN's < 0.1 Hz energy only (periods > 10 s): it misses 6–10 s swell. Approach V2 adds the
    // part of the model total that is arriving swell: total × √(energy share), because Hs² is additive over
    // wave fields (Hm0 = 4√m0). A field counts as swell only where the app's existing rules allow — not
    // flagged locally generated by GFS-Wave ('*'), not short-period local sea (≤ minSwellPeriodS), not wind
    // sea by the wave-age criterion with the beach's own wind (1.5·U·cosΔθ ≥ c_p, as for the buoy), heading
    // toward the beach — with smooth weights on the swell side (swellWeight), so nothing steps. When the
    // nearshore peak itself is wind-forced (onshore chop, storms) nothing is added (nodeWeight 0).
    // HSWELL is kept as the floor: never below the old value, never above the NWPS total, no double counting.
    const a = arrivingSwell(waves, parts, facing, wind);
    if (a && a.ft > approachFt && a.nodeWeight > 0) { approachFt += (a.ft - approachFt) * a.nodeWeight; approachKind = 'swell+'; }
  }
  const approachHsM = approachFt / FT;
  const T = waves.periodS;
  // energy period: measured ratio (fresh buoy spectrum, fading with the hybrid weight) blended into the
  // labelled approximation; the approximation depends on whether the model's energy is mostly swell
  const share = swell && waves.ft > 0 ? (waves.swellFt / waves.ft) ** 2 : null;
  // smooth in the share (no step where the regime changes): sea-dominated ≤ 0.1, swell-dominated ≥ 0.3
  const sw = share == null ? 0 : Math.min(1, Math.max(0, (share - (TE.swellShareMin - 0.1)) / 0.2));
  const kApprox = feature('energyPeriodRegime') ? Math.round((TE.seaDominated + (TE.swellDominated - TE.seaDominated) * sw) * 1000) / 1000 : TE.seaDominated;
  const m = feature('measuredEnergyPeriod') ? waves.teMeasured : null, wM = m && Number.isFinite(m.log) ? Math.min(1, Math.max(0, m.weight)) : 0;
  const kTe = Math.exp(wM * (m?.log ?? 0) + (1 - wM) * Math.log(kApprox));
  const te = T > 0 ? kTe * T : null;
  const teApprox = wM >= 0.95 ? 'measured (buoy spectrum)' : wM > 0.005 ? `blend: buoy-measured ${Math.round(wM * 100)} % / approx. ${kApprox}·Tp` : `approx. ${kApprox}·Tp`;
  const geometry = parts && parts.length && Number.isFinite(facing) ? { ...aimedShare(parts, facing), parts } : null;
  return {
    ...waves, kind: 'breaking',
    ft: breakerHeightM(approachHsM, T) * FT,              // rideable surf height (derived, empirical K)
    hsFt: waves.ft,                                        // NWPS significant height (model)
    approachHsM, approachKind,                             // height approaching the bars (see above)
    te, teApprox, teRatio: Math.round(kTe * 1000) / 1000,
    powerKW: wavePowerKW(approachHsM, te, null),           // deep-water approximation (node depth unknown)
    geometry,                                              // offshore fields: directions / aimed share (model)
    aimed: geometry ? geometry.share : null, split: !!geometry,
  };
}
