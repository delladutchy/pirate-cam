// EXPERIMENTAL — reachable-shorebreak assessment. Never used by any score, rating or confidence; kept
// in the conditions output and in calibration records so the archive can calibrate it later.
//
// Question: does the incoming energy pass the outer bar and break within reach of the sand, or is it
// spent on the bar? What we can compute without bathymetry: for a plausible range of outer-bar crest
// depths (below MLLW), whether the approach height breaks there at the current water level
// (H/h > γ, the same depth-limited criterion as the Skim Engine's sensitivity index). After an
// erosive storm the plausible range is widened (bars move offshore and deepen in storms, onshore in
// recovery — direction and amount at these beaches are unknown, so only the range grows).
//
// Output is an INTERVAL and a class, not a probability: 'reachable-likely' if the waves pass even the
// shallowest plausible bar, 'outer-bar-likely' if they break even on the deepest, else 'uncertain'.
// A calibrated probability needs labelled observations (reachable / outer bar only) against these
// inputs — tide level, approach height and period, direction, storm index, days since the storm and,
// once available, surveyed bar depth (DNREC). Until then `p` stays null.
import { SKIM_CALIBRATION_CONFIG } from '../config/calibration.js';

export const ACCESS_EXPERIMENT = { postStormExtraDepthM: 0.6, postStormIndex: 0.5, version: 'access-exp-1' };

export function accessExperimental({ approachHsM, etaM, storm, obs }, cfg = SKIM_CALIBRATION_CONFIG.global.sandbar, X = ACCESS_EXPERIMENT) {
  if (!(approachHsM >= 0) || !Number.isFinite(etaM)) return null;
  const post = storm?.status === 'ok' && storm.index >= X.postStormIndex;
  const zMin = cfg.depthMinM, zMax = cfg.depthMaxM + (post ? X.postStormExtraDepthM : 0);
  const breaksAt = z => { const h = z + etaM; return h <= 0.05 || approachHsM / h > cfg.gamma; };
  const shallow = breaksAt(zMin), deep = breaksAt(zMax);
  // share of plausible depths where it passes the bar (uniform over the range; a range, not a prior)
  let pass = 0; const n = 25;
  for (let i = 0; i < n; i++) if (!breaksAt(zMin + (zMax - zMin) * i / (n - 1))) pass++;
  const cls = !shallow ? 'reachable-likely' : deep ? 'outer-bar-likely' : 'uncertain';
  return {
    status: 'experimental-uncalibrated', version: X.version, class: cls, p: null,
    passShare: Math.round((pass / n) * 100) / 100, barDepthRangeM: [zMin, Math.round(zMax * 100) / 100], postStorm: post,
    observed: obs ? (obs.outerBarOnly ? 'outer-bar' : obs.reachable === true ? 'reachable' : null) : null,
    inputs: { approachHsM: Math.round(approachHsM * 100) / 100, etaM: Math.round(etaM * 100) / 100, gamma: cfg.gamma, stormIndex: storm?.index ?? null },
  };
}
