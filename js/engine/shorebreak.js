// Accessible shorebreak — what can and cannot be estimated, each value tagged:
//   measured  — from an instrument now (buoy spectrum)
//   modeled   — computed from model or measured inputs with an established relationship
//   assumed   — depends on an assumption stated next to it
//   unknown   — no defensible estimate (and never filled in)
// Not used to change scores (no current beach survey exists — config/morphology.js); shown in
// Details and stored with calibration records so observations can test it later.
import { G, FT, deepWaterLength, iribarren, breakerType } from './physics.js';
import { MORPHOLOGY, DEAN_A_RANGE } from '../config/morphology.js';

const GAMMA_B = 0.78; // breaker index H/h for individual breaking waves (McCowan); a standard value
const v = (value, tag, basis) => ({ value: value == null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100, tag: value == null ? 'unknown' : tag, basis });

/** spotId, waves (engine/surf.js sample), tideFt above MLLW (incl. anomaly), seaState (measured, now) or null, obs (activeObservation) or null. */
export function shorebreakEstimate(spotId, waves, tideFt, seaState = null, obs = null) {
  const m = MORPHOLOGY[spotId] || null;
  if (!waves || !Number.isFinite(waves.ft)) return null;
  const Hb = waves.ft / FT, T = waves.periodS;
  const hb = Hb / GAMMA_B;
  const width = DEAN_A_RANGE.map(A => (hb / A) ** 1.5).sort((a, b) => a - b);
  const H0 = waves.approachHsM, steep = Number.isFinite(H0) && T > 0 ? H0 / deepWaterLength(T) : null;
  const slope = obs?.slope ? { flat: 0.02, moderate: 0.05, steep: 0.1 }[obs.slope] : null; // a person's report, coarse
  const xi = slope ? iribarren(slope, H0, T) : null;
  return {
    breakerHeightM: v(Hb, 'modeled', 'surf height (engine/surf.js: K × Komar–Gaughan, K unvalidated)'),
    breakingDepthM: v(hb, 'modeled', `H_b / γ_b, γ_b = ${GAMMA_B}`),
    breakingDepthBelowMllwM: v(hb - (Number.isFinite(tideFt) ? tideFt / FT : NaN), 'modeled', 'breaking depth minus the water level above MLLW'),
    surfZoneWidthM: { range: width.map(x => Math.round(x)), tag: 'assumed', basis: `Dean equilibrium profile h = A x^(2/3), A ${DEAN_A_RANGE.join('–')} m^(1/3) (grain size not surveyed); sandbars ignored` },
    approachSteepness: v(steep, seaState ? 'measured' : 'modeled', 'H₀ / L₀ of the approach height'),
    measuredSwellM: v(seaState ? seaState.onshoreSwellHm0 : null, 'measured', 'buoy 44084: systems heading for the beach, not local wind sea (now only)'),
    foreshoreSlope: v(slope, slope ? 'observed' : 'unknown', slope ? 'reported slope class' : `no current survey (latest: ${m?.survey?.source || 'none'}, ${m?.survey?.date || '—'}, before the latest storm)`),
    breakerType: slope ? { value: breakerType(xi), tag: 'modeled', basis: 'Iribarren with the reported slope' } : { value: null, tag: 'unknown', basis: 'needs the beach slope' },
    barCrestDepthM: { value: null, tag: 'unknown', basis: 'no bar survey after the 2026-11-26 storm; the score uses a sensitivity range (0.8–2.4 m), not a depth' },
    accessible: obs?.reachable === true ? { value: true, tag: 'observed' } : obs?.outerBarOnly ? { value: false, tag: 'observed' } : { value: null, tag: 'unknown' },
    usableForScoring: !!m?.usableForScoring,
  };
}
