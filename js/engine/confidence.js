// Forecast confidence — separate from quality, computed independently per sport. Confidence never
// changes the score: excellent potential stays visible; uncertainty is reported next to it.
// Multiplicative factors (hypotheses, documented): the result maps to high ≥ 0.8, medium ≥ 0.6, low.
import { dimensionlessFallVelocity } from './physics.js';
import { STORM_CALIBRATION, SHARED_CALIBRATION as SHARED } from '../config/calibration.js';
const HOUR = 3600e3;

/**
 * sport: 'skim' | 'surf' | 'bodyboard'; s: the sample; ctx: { now, storm, obs, mhhwEstimated,
 * buoyGap (|model − buoy| / buoy at now, or null) }.
 * → { level, value, factors, environment, riding, access? }
 *
 * Two kinds of uncertainty are kept apart (both shown; the overall level is their product):
 *   environment — how well the INPUTS are known: lead time, model run age, the swell/wind-sea split,
 *                 model–buoy disagreement, datums, and how much the rating moves for a plausible
 *                 wave-height error. A fresh buoy and a matching model make this high.
 *   riding      — how well those inputs translate into the shorebreak people actually ride: sandbar
 *                 position and slope, post-storm change. No offshore measurement resolves this; only
 *                 an observation of the beach (camera / calibration record) does.
 * Skim also reports `access`: whether a reachable shorebreak has been observed. Unverified access is
 * not a score penalty (no bathymetry to justify one) — it limits how confidently a Good/Epic skim
 * rating is presented: at most medium, and low after an erosive storm.
 */
export function confidenceFor(sport, s, ctx) {
  if (s.score == null) return { level: null, value: null, factors: [], environment: null, riding: null };
  const dom = { environment: { v: 1, f: [] }, riding: { v: 1, f: [] } };
  const hit = (d, x, why) => { dom[d].v *= x; if (why) dom[d].f.push(why); };
  const ahead = (s.t - ctx.now) / HOUR;
  if (ahead > 48) hit('environment', 0.72, 'More than 2 days ahead');
  else if (ahead > 24) hit('environment', 0.88, 'More than a day ahead');
  if (s.waves?.stale) hit('environment', 0.75, 'Wave model run is late');
  if (s.waves?.approachKind === 'total') hit('environment', 0.7, 'Swell/wind-sea split unavailable — size may be overstated');
  else if (s.waves?.approachKind === 'estimated') hit('environment', 0.82, 'Swell height estimated (model split missing)');
  if (Number.isFinite(ctx.buoyGap) && ahead < 6 && ctx.buoyGap > 0.4) hit('environment', 0.85, 'Model and buoy disagree right now');
  // missing checks must never read as MORE certain than a check that disagrees (2026-12-01 audit)
  if (ctx.buoyCheck === false && ahead < 24) hit('environment', 0.9, 'No recent buoy check of the wave model');
  if (ctx.liveWind === false && ahead < 3) hit('environment', 0.95, 'No live wind observation — forecast wind only');
  if (sport === 'skim' && Array.isArray(s.range) && s.range[1] - s.range[0] > SHARED.sensitiveRangePts) hit('environment', 0.9, `Rating sensitive to wave-height error (${s.range[0].toFixed(1)}–${s.range[1].toFixed(1)} for ±${Math.round(SHARED.heightUncertainty * 100)} %)`);
  if (sport === 'skim' && !s.waves?.split) hit('environment', 0.92, 'Swell directions unavailable');
  if (sport === 'skim' && ctx.mhhwEstimated) hit('environment', 0.96, null);
  // water level (engine/waterlevel.js): only the skim rating uses water depth / tide height
  if (sport === 'skim' && ctx.waterLevel?.factors) for (const f of ctx.waterLevel.factors) if (f.when === 'all' || ahead > 3) hit('environment', f.x, f.why); // Rehoboth: no published datums (estimate) — small, not worth a line
  // storm memory is measured up to NOW; for later hours it is carried forward unchanged (the profile
  // does not recover without waves), and forecast storm waves at THAT hour are flagged separately
  const w = s.waves, sc = STORM_CALIBRATION;
  const stormAhead = ahead > 1 && Number.isFinite(w?.approachHsM) && Number.isFinite(w?.powerKW) && w.powerKW >= sc.minErosivePowerKW
    && dimensionlessFallVelocity(w.approachHsM, sc.sedimentFallVelocity, w.periodS) >= sc.erosiveOmega;
  if (stormAhead) hit('riding', sport === 'skim' ? 0.85 : 0.93, 'Storm waves forecast — sandbars may shift');
  const postStorm = ctx.storm?.status === 'ok' && ctx.storm.index >= 0.5;
  let access = null;
  if (sport === 'skim') {
    const o = ctx.obs, seen = !!o && (o.weight ?? 1) > 0;
    access = seen && o.outerBarOnly ? 'outer-bar-observed' : seen && o.reachable === true ? 'reachable-observed' : 'unverified';
    if (!o?.sand_state) hit('riding', 0.9, 'Sandbar and slope unverified');
    if (postStorm && !o?.sand_state) hit('riding', 0.75, 'Post-storm beach profile unverified — check live cam for inside trough');
    // missing history must not read as MORE certain than a known recent storm: between the two
    else if (ctx.storm?.status === 'unknown') hit('riding', 0.85, 'Recent storm history unavailable — beach state unknown');
    // outer-bar breaking that depends on an unknown bar depth: confidence, never the score
    if (s.detail?.reachTier === 'depends-on-bar-depth' && access === 'unverified') hit('riding', 0.92, 'Some waves may break on the outer bar — depends on bar depth (not surveyed)');
    // wave energy offshore is potential; whether it breaks within reach of the sand is not measured
    if (access === 'unverified' && s.score >= 6.5) {
      const cap = postStorm ? 0.59 : 0.79;
      if (dom.riding.v > cap) dom.riding.v = cap;
      dom.riding.f.push(postStorm ? 'Shorebreak access unverified after the storm — waves may break only on the outer bar' : 'Shorebreak access unverified — offshore energy may break on the outer bar');
    }
  } else if (sport === 'bodyboard') {
    if (postStorm) hit('riding', 0.9, 'Sandbars may have shifted after the storm');
  } else if (sport === 'surf') {
    if (postStorm) hit('riding', 0.93, 'Sandbars may have shifted after the storm');
  }
  // predicted closeout risk (engine/sports.js): geometry only — reported, never scored
  if ((sport === 'surf' || sport === 'bodyboard') && !s.closeout?.observed && s.closeout?.predictedRisk >= 0.3) hit('riding', 0.9, 'Closeouts possible (straight-in swell; bar shape unknown)');
  // a size that may be overstated can never read as more than low confidence
  if (s.waves?.approachKind === 'total') dom.environment.v = Math.min(dom.environment.v, 0.59);
  const lvl = x => (x >= 0.8 ? 'high' : x >= 0.6 ? 'medium' : 'low');
  const pack = d => { const value = Math.round(dom[d].v * 100) / 100; return { level: lvl(value), value, factors: dom[d].f }; };
  const environment = pack('environment'), riding = pack('riding');
  // overall: the product, never above either part (the level follows the value that is shown)
  const value = Math.round(Math.min(dom.environment.v * dom.riding.v, dom.environment.v, dom.riding.v) * 100) / 100;
  return { level: lvl(value), value, factors: [...environment.factors, ...riding.factors], environment, riding, ...(access ? { access } : {}) };
}
