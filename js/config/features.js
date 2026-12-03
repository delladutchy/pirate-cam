// Feature flags: every change that is not yet validated well enough to be simply "the engine" sits
// behind one. Defaults below are the PROPOSED production configuration (see the project doc
// "pirate-view-production-readiness-2026-11-30"); `status` says how much evidence stands behind each.
// Engines read flags at call time, so a preview can switch them with ?ff=name,-name,name=value
// (js/app.js) and the forecast archive records the active set with every issued forecast.
export const FEATURE_DEFAULTS = {
  // near-term wave forecast: hybrid (buoy tendency persistence + correction) vs correction only
  hybridForecast: { value: true, status: 'validated-limited', note: '4-day leakage-free hindcast, 16 runs; better than raw and corrected at every lead; not seasonal' },
  // energy period from a fresh buoy spectrum (a measurement), fading into the approximation
  measuredEnergyPeriod: { value: true, status: 'validated-limited', note: 'measured quantity; carry-forward weight shared with the hybrid' },
  // approximation without a spectrum: 0.8–0.9·Tp by the model's swell share (else fixed 0.9·Tp)
  energyPeriodRegime: { value: true, status: 'provisional', note: 'Te/Tp from 94 h of one buoy (0.76–0.90 by regime); 0.8 beat 0.9 on the later days' },
  // systems below minSwellPeriodS are local sea whatever the wind (wave age alone otherwise)
  localSeaPeriodRule: { value: true, status: 'provisional', note: 'physically one-sided (short waves cannot be distant swell); the 5 s boundary is a judgement, see limitations' },
  // observed wind fades into the forecast over ~1 h instead of a jump at the first forecast step
  windBlend: { value: true, status: 'continuity-only', note: 'removes a discontinuity; accuracy unvalidated (no archived NWS forecasts yet)' },
  // skim: reach penalty from inferred outer-bar breaking — 'robust' (only when breaking is implied
  // across the whole plausible bar-depth range), 'index' (earlier smooth sensitivity penalty), 'off'
  // 'index' (default): expected penalty over the plausible bar-depth range (unchanged behaviour);
  // 'robust' raised 10.6 % of the sensitivity grid by > 1.5 pts (328 Fair→Epic) — not adopted unvalidated
  skimReachMode: { value: 'index', status: 'index: current behaviour; robust: experimental', note: 'robust = penalty only where bathymetry uncertainty cannot change the conclusion' },
  // skim: experimental single energy curve (energy counted once) instead of core + small-wave cap
  skimSingleEnergy: { value: false, status: 'experimental', note: 'needs labelled observations across sizes before replacing the current curve' },
  // surf / bodyboard: re-based rider presets (recreational surf peaking at 4–6 ft est. face)
  surfPresetsV2: { value: true, status: 'provisional', note: 'climatology-based defaults; preferences, not measurements' },
  // surf / bodyboard: an observed closeout caps the rating (scaled by observation weight)
  observedCloseoutCap: { value: true, status: 'observation-based', note: 'acts only on a recorded observation' },
  // water level IN THE SCORE: today's observed residual relaxes toward the typical offset (36 h) instead of
  // decaying to zero (12 h), two gauges. OFF by default (2026-12-01, Jeff: new environmental indicators stay
  // out of the core score until their predictive value is shown). Always computed in SHADOW: shown,
  // archived per hour (anomalyV2Ft) and used for confidence notes, so its effect on skim can be validated.
  waterLevelV2: { value: false, status: 'shadow', note: 'better water-level forecast (chronological holdout: 55 % less error at leads 1–72 h); effect on skim accuracy not yet shown' },
  // approach height (wave pipeline 2.2.0): SWAN's HSWELL counts only energy below 0.1 Hz (periods > 10 s; SWAN
  // user manual, QUANTITY fswell default 0.1 Hz), so arriving 6–10 s swell was missing (archive 11-30T22 → 12-03T12:
  // HSWELL 0.19–0.36 × buoy 44084 while NWPS total ran 1.07 ×). ON: approach = max(HSWELL, NWPS total ×
  // √(arriving-swell share of the GFS-Wave energy)) — local, short-period, wind-forced and outgoing fields
  // excluded; nothing added when the nearshore peak is wind sea (engine/surf.js arrivingSwellFt).
  // OFF = the 2.1.0 behaviour. Disable with ?ff=-approachV2 (one browser) or value: false here (everyone).
  // `historical: false` = the value for archived forecasts issued before this flag existed (exact replay).
  approachV2: { value: true, historical: false, status: 'validated-limited', note: '2026-12-03 audit: 54-h archive replay, approach vs buoy onshore swell; approved conditionally by Jeff 2026-12-03' },
  // session-window stability classes and explanations (never change a score)
  windowStability: { value: true, status: 'experimental', note: 'thresholds are judgement; archived for validation' },
};

let overrides = {};
/** The active value of a flag (override, else default). Unknown names throw (typos must not pass). */
export function feature(name) {
  if (!(name in FEATURE_DEFAULTS)) throw new Error('unknown feature ' + name);
  return name in overrides ? overrides[name] : FEATURE_DEFAULTS[name].value;
}
export function setFeatureOverrides(o = {}) { overrides = {}; for (const [k, v] of Object.entries(o)) if (k in FEATURE_DEFAULTS) overrides[k] = v; return activeFeatures(); }
export function activeFeatures() { return Object.fromEntries(Object.keys(FEATURE_DEFAULTS).map(k => [k, feature(k)])); }
/** The flag set an archived forecast was issued with: its recorded flags; flags added since then take their
 *  `historical` value (the behaviour before the flag existed), else today's default. For exact replay. */
export function issuedFeatures(recorded) {
  const r = recorded && typeof recorded === 'object' ? recorded : {};
  return Object.fromEntries(Object.entries(FEATURE_DEFAULTS).map(([k, d]) => [k, k in r ? r[k] : 'historical' in d ? d.historical : d.value]));
}
/** Parse "?ff=skimSingleEnergy,-windBlend,skimReachMode=index". */
export function parseFeatureParam(s) {
  const o = {};
  for (const part of String(s || '').split(',').map(x => x.trim()).filter(Boolean)) {
    const m = /^(-)?([A-Za-z0-9]+)(?:=(.+))?$/.exec(part); if (!m || !(m[2] in FEATURE_DEFAULTS)) continue;
    o[m[2]] = m[1] ? false : m[3] == null ? true : m[3] === 'true' ? true : m[3] === 'false' ? false : m[3];
  }
  return o;
}
