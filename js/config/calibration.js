// CENTRALIZED CALIBRATION — every empirical threshold, curve and weight Pirate View uses that is NOT
// established physics (that is js/engine/physics.js). Values here are STARTING HYPOTHESES from local
// skimboarding experience, published rules of thumb and one observed case — not validated local
// thresholds. Change them here only; engines read them through getSkimConfig / SHARED_CALIBRATION.
//
// Curves are piecewise-linear knot lists [[x, y], ...] (physics.curve). Quality values are 0..1.

/** Shared environmental estimates (all sports). */
export const SHARED_CALIBRATION = {
  // Rideable surf height = surfHeightK × Komar–Gaughan(H_approach, Tp). Set to 0.55 from one
  // observed case (Bethany 2026-11-28, camera + Surfline 0–1 ft) under the FIRST pipeline, which
  // also scaled height by an aimed share. Under the corrected pipeline the same case implies ~0.3
  // with NWPS total height and ~0.55 with NWPS / buoy swell height: UNVALIDATED — calibrate with
  // height observations before trusting absolute surf heights (it scales every beach and sport).
  // Approach V2 (wave pipeline 2.2.0) feeds K the arriving-swell height it was fitted with: the 11-28 case
  // itself is unchanged, and over 12-01 → 12-03 the approach ran 0.82 × buoy 44084's onshore swell (median).
  surfHeightK: 0.55,
  // Rain: a continuous deduction by chance of rain (%), every sport (replaces 40 % / 70 % steps).
  rain: [[30, 0], [50, 0.6], [80, 1.5], [100, 1.8]],
  // Superseded by WATER_LEVEL_CALIBRATION when the `waterLevelV2` feature is on (default); kept for
  // ?ff=-waterLevelV2 comparisons and replay of older hours: the residual decayed to ZERO with a 12 h half-life.
  anomalyHalfLifeH: 12,
  anomalyMaxAgeH: 3,          // ignore observations older than this
  // Wave-height uncertainty used to show how sensitive a skim rating is (not to change it): the
  // 2026-11-28 hindcast against buoy 44084 had mean errors of ×1.15–×1.36 by lead time.
  heightUncertainty: 0.25,
  // observed wind → forecast continuity (engine/conditions.js): weight exp(−lead/τ), only from a fresh observation
  windBlend: { tauH: 1, maxLeadH: 4, maxObsAgeH: 1.5 },
  sensitiveRangePts: 2,       // a range wider than this is reported as a confidence factor
};

/** Skim engine: global defaults. Per-spot overrides below are deep-merged on top. */
const SKIM_GLOBAL = {
  // Component weights in the weighted geometric mean (sum 1). Geometric: one poor component limits
  // the score instead of being averaged away. Hypothesis.
  weights: { energy: 0.35, tide: 0.3, wind: 0.35 },

  // Wave-power suitability: approach wave power P (kW/m, deep-water approximation at the NWPS node,
  // swell only) → quality. Replaces separate height / period rewards (no double counting).
  // ~0.4 kW/m ≈ shin–knee push; ~1–1.5 ≈ knee–waist; no upper ceiling (big waves are limited by
  // reachability / closeout / wind instead). Hypothesis.
  wavePower: [[0, 0], [0.1, 0.05], [0.25, 0.25], [0.45, 0.5], [0.8, 0.8], [1.2, 1]],
  // EXPERIMENTAL single energy response (energyModel 'single'; production stays 'core+cap').
  // One curve, used once, replaces energy^0.35 AND the small-wave ceiling, in a breaking-height index
  // x = Komar–Gaughan Hb of the approach height (m, UNSCALED — independent of surfHeightK). Riders
  // judge shorebreak by its height; in power (∝ H²·Te) the existing ceiling took skim from Poor to
  // Good over < 2× in wave height. Here Poor → Good spans ≈ 3× (ankle → knee–thigh), still a real
  // threshold (flat → shin is the steepest part). Knots are hypotheses to be calibrated from the
  // observation archive; ×0.55·3.28 ≈ the estimated face height in ft shown for surf.
  energyModel: null,            // null → feature flag skimSingleEnergy; 'core+cap' | 'single' to force
  // knots (Hb index m → energy quality): ankle ≈0.3 → 0.35 (Poor), shin–knee ≈0.5 → 0.57 (Fair),
  // knee–thigh ≈0.75 → 0.76 (Good with a fair tide/wind), thigh–waist ≈1.0 → 0.9, waist+ ≥1.3 → ~1.
  singleEnergy: { knots: [[0.1, 0], [0.18, 0.08], [0.3, 0.35], [0.5, 0.57], [0.75, 0.76], [1.0, 0.9], [1.3, 0.97], [1.6, 1]] },
  // Small waves can't rate high: score ceiling by energy quality (0.45 → 5.6 FAIR max). Hypothesis.
  energyCeiling: [[0, 1], [0.25, 3.5], [0.45, 5.6], [0.8, 8.4], [1, 10]],
  // Weakest link (smooth, estimated conditions): the weighted geometric mean alone lets one very bad
  // factor through (a flooded runway at q 0.2 costs only ×0.62 at weight 0.3). Below `below`, the
  // worse of tide / wind takes an extra, continuous multiplier 1 − depth·((below − q)/below)^power:
  // q 0.4 → ×0.96, 0.2 → ×0.79, 0.1 → ×0.68. No ceiling: estimated conditions never hard-cap.
  // Hypothesis (2026-11-28 audit; replaces the first refactor's hard "limiting ceiling").
  weakLink: { below: 0.5, depth: 0.45, power: 1.5 },
  // Hard ceilings are kept only for strongly supported limits: observed outer-bar-only / closeouts /
  // flooded runway (scaled by the observation's weight), thunderstorms (safety) and severe wind —
  // sustained ≥ 25 mph or gusts ≥ 35 mph, where board handling is impractical (hypothesis threshold).
  // The cap ramps in from 85 % of either threshold (no step at the threshold itself).
  severeWind: { mph: 25, gustMph: 35, cap: 3, rampFrom: 0.85 },
  rain: null, // set below from SHARED_CALIBRATION.rain (one rain rule for every sport)

  // Outer-bar reachability: plausible bar crest depths below MLLW (m), sampled uniformly; an
  // irregular-wave breaking ratio H/h ≈ γ with a soft logistic edge. Risk = share of depth scenarios
  // where depth-limited breaking on the bar is expected — a sensitivity index, not a probability.
  sandbar: { depthMinM: 0.8, depthMaxM: 2.4, samples: 17, gamma: 0.5, softness: 0.06 },
  outerBarPenalty: [[0, 1], [0.2, 0.95], [0.5, 0.72], [0.8, 0.45], [1, 0.3]],   // reach mode 'index' (earlier behaviour)
  // Reach mode 'robust' (feature skimReachMode): three cases kept apart —
  //   unknown / depends on the bar depth (index < 0.75): NO score effect, riding confidence only;
  //   inferred outer-bar breaking at (almost) every plausible bar depth: a conditional penalty, so an
  //   unverified bathymetry cannot create it — only the depth-limited breaking physics across the
  //   whole range can (strength configurable; hypothesis to calibrate with observations);
  //   observed outer-bar-only (camera / beach): confirmedOuterBarCap below, scaled by observation weight.
  reachMode: null,               // null → feature flag; 'robust' | 'index' | 'off'
  outerBarRobustPenalty: [[0, 1], [0.75, 1], [0.9, 0.7], [1, 0.45]],
  // With the robust reach mode, large waves are no longer penalised through the bar-depth index, so the
  // skimmer's size preference is stated directly (as for surf / bodyboard): no effect through about
  // waist-high shorebreak, a gentle decline at chest-high and steeper above head-high (local knowledge:
  // knee to waist is best; bigger reachable shorebreak can still be ridden, so it stays smooth). Index =
  // Komar–Gaughan Hb of the approach height (m, unscaled); ×0.55×3.28 ≈ the est. face height in ft.
  sizePreference: [[0, 1], [1.7, 1], [2.2, 0.88], [3.0, 0.62], [4.0, 0.4], [5.0, 0.25]],
  confirmedOuterBarCap: 3.5,     // an observed "breaking only on the outer bar, unreachable" caps the score
  confirmedCloseoutCap: 3.5,     // observed simultaneous closeouts without a rideable face

  // Tide & runway: quality by normalized tide (0 = MLLW, 1 = MHHW; values outside kept) and trend.
  // Local rule: low incoming and high outgoing favourable; dead low exposes bars; very high water
  // floods the runway. Hypothesis — tune per beach.
  tide: {
    rising: [[-0.3, 0.35], [-0.05, 0.5], [0.08, 0.9], [0.15, 1], [0.5, 1], [0.75, 0.65], [1, 0.4], [1.2, 0.2]],
    falling: [[-0.3, 0.25], [0, 0.32], [0.2, 0.4], [0.4, 0.62], [0.6, 0.92], [0.92, 0.92], [1.05, 0.55], [1.25, 0.2]],
    floodedAbove: 1.1,           // normalized level above which the runway may be flooded (tag + uncertainty)
    // The incoming-vs-outgoing preference is a local empirical rule, not a mechanism. When a recent
    // observation confirms a reachable shorebreak, up to this share of a below-flood tide penalty is
    // relieved (scaled by the observation's weight). Hypothesis.
    reachableRelief: 0.6,
    confirmedFloodedCap: 3,      // observed flooded runway
  },

  // Wind: board handling (sprint, drop) by speed, regardless of direction; onshore additionally
  // roughens the face. Absolute gusts count even when close to the mean. Hypothesis.
  wind: {
    speed: [[0, 1], [7, 0.95], [10, 0.8], [15, 0.48], [20, 0.28], [30, 0.1]],
    onshoreFace: 0.35,           // up to this much extra loss for strong onshore
    gust: [[0, 1], [15, 1], [20, 0.85], [25, 0.65], [35, 0.4]],
    gustSpreadMph: [6, 10, 0.92], // gust − mean from 6 to 10 mph: extra loss ramps smoothly to ×0.92
  },

  // Peeling / closeout geometry. Sectors are [fromDeg, toDeg] swell-from directions; empty = unknown
  // (neutral). Straight-in energetic swell only RAISES closeout risk (never confirms closeouts).
  peel: { favorableSectors: [], closeoutSectors: [], straightInDeg: 15, straightInMinHsM: 0.8, closeoutPenalty: 0.12, favorableBonus: 0 },

  // Breaker type from the Iribarren number — neutral when slope is unknown.
  breaker: { tanBeta: null, spilling: 0.92, plunging: 1, surging: 0.85 },

  // Longshore exposure proxy (relative, H^2.5 |sin 2α|): tag only by default (penalty 0).
  longshore: { reference: 0.6, penalty: 0 },

  // Static geography modifiers — neutral unless verified.
  slope_modifier: 1.0,
  wind_shelter_factor: 0.0,       // 0 = no shelter; verified shelter reduces wind loss
  structure_modifier: 1.0,        // groins / jetties: neutral unless a directional relationship is configured
  structures: [],                 // [{ kind: 'groin'|'jetty', orientationDeg, favorableSwellFrom: [a, b], modifier }]

  // Dynamic morphology (from observations only): multiplier by observed sand state.
  morphology: { unknown: 1, firm_berm: 1, ridge_runnel: 0.6, eroded_soft: 0.8, outer_bar_dominant: 0.55, recovering: 0.9, nourishment: 0.85 },

  // Epic needs alignment: a smooth ceiling by the weakest core factor (energy, tide, wind, reach):
  // q ≤ 0.6 → at most 8.4 (Good), rising linearly to no limit at q 0.8. Replaces a 0.75 step.
  epicCeiling: [[0.6, 8.4], [0.8, 10]],
};

SKIM_GLOBAL.rain = SHARED_CALIBRATION.rain;

/** Storm memory and beach-state indicators (Stage 3). Hypotheses unless noted. */
export const STORM_CALIBRATION = {
  windowDays: 14,
  sedimentFallVelocity: 0.04,     // m/s — uncalibrated assumption for fine–medium sand
  erosiveOmega: 4,                 // Ω above this (with enough power) counts as erosive
  constructiveOmega: 2.5,          // Ω below this (with some swell) counts as constructive
  minErosivePowerKW: 8,            // tiny / short-period waves never count as an erosion event
  minConstructivePowerKW: 0.5,
  erosionRatePerH: 0.035,          // index gain per hour at the reference power below
  erosionReferencePowerKW: 25,
  recoveryRatePerH: 0.006,         // index loss per hour of constructive conditions
  buoyDepthM: 10.6,                // NDBC 44084 water depth (verified, NDBC station page)
  highIndex: 0.5,                  // above this the beach profile is considered unverified
};

/** Buoy spectrum: separating local wind sea from swell (engine/spectrum.js). */
export const SPECTRUM_CALIBRATION = {
  // Wave-age criterion (Hanson & Phillips 2001, as used in spectral partitioning): a wave system is
  // locally generated wind sea when its peak phase speed c_p < windSeaFactor · U · cos(Δθ), with U
  // the measured / forecast wind (assumed ≈ U10 — the station height is not 10 m: an uncertainty),
  // Δθ between wind and wave directions. Without wind the class is 'unknown', never guessed.
  windSeaFactor: 1.5,
  windMaxAgeH: 1.5,            // observed wind older than this is not used for "now"
  // Systems with a peak period below this are local sea whatever the instantaneous wind says: 3–4 s
  // waves cannot have travelled from a distant source (live case 2026-11-30 22Z: a 0.38 m 3 s system
  // from the NNE counted as 'swell' at Bethany under a weak local wind and doubled the approach ratio).
  minSwellPeriodS: 5,
};

/** Near-term model correction from buoy measurements (engine/correction.js). Conservative,
 *  hypotheses — validate before trusting (every application is stored with its factors). */
export const CORRECTION_CALIBRATION = {
  windowH: 6,                  // buoy / model pairs from the last 6 h
  minPairs: 2,                 // fewer → no correction
  shrinkN0: 2,                 // log-ratio shrunk toward 0 by n / (n + n0)
  maxFactor: 1.5,              // |correction| ≤ ×1.5 / ÷1.5, however large the disagreement
  maxSpreadLog: 0.35,          // pairs disagreeing more than this (MAD of log ratios) → no correction
  tauH: 6,                     // e-folding decay with lead time after the last measurement (total Hs)
  // Approach (swell) height: hindcast of the 2026-11-28 00/06/12/18Z runs against 44084 improved it
  // only for leads ≤ 3 h (×1.51 → ×1.32 mean error, n = 5) and not beyond (n = 10–20) — a tiny,
  // one-day sample, so the approach correction fades fast. Re-check as hindcasts accumulate.
  approachTauH: 2,
  maxLeadH: 24,                // nothing beyond 24 h
  freshFullH: 1.5, freshZeroH: 3, // the last buoy record must be fresh: full weight ≤ 1.5 h, none ≥ 3 h
  spatialKm: 15,               // weight exp(−distance / 15 km) from the buoy to the spot's model node
  maxNodeOffsetKm: 1,          // the model must have a node within 1 km of the buoy for the comparison
  minModelHsM: 0.1,            // no ratios against near-flat model values
  // Hybrid (mode 'hybrid'): blend the corrected forecast with buoy "tendency persistence" — the
  // newest measured/model ratio carried along the model's own forecast change (so a new swell or a
  // storm the model sees still arrives; the buoy is never simply held constant). Weight
  //   w = freshness · exp(−lead/τ) · exp(−|ln(model(t)/model(t_obs))| / δ) · exp(−distance/L)
  // Leakage-free hindcast, 16 NWPS runs / 99 spectra (2026-11-25…29), rolling-origin holdout:
  // fitted τ ran to the grid edge (18–24 h) — NOT adopted: four days cannot set permanent weights.
  // τ 6 h / δ 1 is a conservative choice inside the range that beat both baselines at every lead;
  // re-fit from the forecast archive once it holds months, seasons and storms.
  mode: null,                  // null → feature flag hybridForecast ('hybrid' | 'corrected'); 'raw' to switch off — baselines always kept
  hybrid: { tauH: 6, deltaLog: 1, maxFactor: 2, anchorRecords: 2, anchorMaxGapH: 1.5 },
};

/** Energy period Te (m₋₁/m₀) for wave power. Measured whenever a fresh buoy spectrum exists (the
 *  onshore non-wind-sea Te of the newest records, carried into the next hours with the hybrid weight).
 *  Otherwise APPROXIMATED from the model peak period — not a physical constant: NWPS Tp vs 44084
 *  (2026-11-25…29, 94 h) gave Te/Tp 0.76–0.82 when the model's swell share (SWELL/total)² ≥ 0.2 and
 *  ~1.0 (wide spread) when local sea dominates; 0.8 beat 0.9 on the later holdout days (|err| ×1.06
 *  vs ×1.15). Sea-dominated hours keep the earlier 0.9 (the approach swell's own period is unknown). */
export const ENERGY_PERIOD_CALIBRATION = { swellDominated: 0.8, seaDominated: 0.9, swellShareMin: 0.2, label: 'approx.' };

/** Observations (local calibration). */
export const OBS_CALIBRATION = {
  relevanceHalfLifeH: 2.5,          // influence halves every 2.5 h
  maxAgeH: 8,                      // beyond this an observation has no influence
  maxTideChange: 0.35,             // normalized tide change that invalidates an observation
  maxPowerChange: 0.6,             // relative wave-power change that invalidates it
  minWeight: 0.25,                 // below this weight an observation is ignored
};

/** Observed water level − tide prediction ("residual": surge, setdown, sea level above the 1983–2001
 *  tidal epoch). engine/waterlevel.js. SHADOW by default (features.js waterLevelV2): shown, archived and
 *  used for confidence notes, never in a score.
 *  Evidence (NOAA CO-OPS hourly verified data, Lewes 8557380 + Ocean City Inlet 8570283, Dec 2025 – Oct 2026),
 *  strictly chronological: offset and half-life chosen by grid search (offset 0–0.30 m, half-life 12–240 h)
 *  on Dec 2025 – May 2026 ONLY (issue and verifying times inside that window); tested once on Jun – Oct 2026.
 *  Train-selected: offset 0.17 m, half-life 30 h. Test mean |error| over leads 1–72 h, both gauges:
 *  0.077 m vs 0.173 m for the production rule (decay to zero, 12 h) = 55 % less; persistence 0.089,
 *  offset only 0.099, no correction 0.222. With a 1-h-old reading: 0.078 vs 0.175 (55 %). Every test
 *  month improved (49–64 %). Leads ≤ 3 h are about equal; the gain is at 6–72 h.
 *  Limits: the test period is Jun–Oct (no winter nor'easters); verified data, not the real-time feed;
 *  the offset is climatological (monthly means 0.10–0.35 m) — re-fit yearly. */
export const WATER_LEVEL_CALIBRATION = {
  offsetM: 0.17,             // typical residual the forecast relaxes toward (m) — train-selected
  halfLifeH: 30,             // how fast today's departure from the offset fades (h) — train-selected
  currentWindowMin: 30,      // "now" = median of the matched 6-min residuals in the newest 30 min
  // a reading up to 6 h old still beats the offset alone (holdout: ~0.082 / 0.085 m with a 3 / 6 h old
  // reading vs ~0.10 m offset-only); its age counts in the decay, and confidence notes it past 90 min
  maxAgeMin: 360,            // older than this → no live residual: the offset alone, with lower confidence
  freshMin: 90,              // older than this → "reading is N h old" confidence note
  disagreeM: 0.15,           // two stations further apart than this → lower confidence (2.6 % of hours)
  largeDepartureM: 0.2,      // |now − offset| above this: how long it lasts is uncertain (confidence, not score)
  // stations blended by inverse distance for each spot (no gauge on the ocean beaches themselves)
  stations: { '8557380': { name: 'Lewes', lat: 38.7828, lon: -75.1193 }, '8570283': { name: 'Ocean City Inlet', lat: 38.3283, lon: -75.0917 } },
};

/** Session-window stability (engine/stability.js): how each sport's rating is expected to move over the
 *  next hours. EXPERIMENTAL: thresholds are judgement, not fitted — the archive records every class with
 *  its inputs so they can be checked against what happened. Score points on the 0–10 scale. */
export const STABILITY_CALIBRATION = {
  horizonH: 6,               // look-ahead
  fastH: 2,                  // a change this soon counts as "fast"
  changePts: 1.0,            // rise / fall that counts as improving / closing
  fastPts: 1.5,              // fall within fastH that counts as closing fast
  goodNow: 6.5,              // "good now, but the window may be short" from this score
  minRelevant: 3,            // below this now AND later, closing/improving is not worth saying
  shiftDeg: 70,              // wind direction change (≥ minShiftMph both ends) that counts as a shift
  minShiftMph: 6,
  rampMphPerH: 4,            // forecast speed change per hour reported as a ramp
  gustRiseMph: 8,            // gust increase over the horizon reported
  // observed wind far from the forecast now → the forecast's timing is in doubt
  obsMismatchMph: 8, obsMismatchDeg: 60,
  lowConfidenceUncertain: true,   // environment confidence 'low' for the next hours → Uncertain
  driverShare: 0.4,          // a driver explaining ≥ 40 % of the change is named
};

/** Station pressure as SUPPORTING evidence only (engine/pressure.js). Evidence (hourly, Dec 2025 – Nov
 *  2026): a 3-h fall ≥ 3 hPa (3 % of hours) was followed by a defined wind change within 6 h in 24–26 %
 *  of cases vs 8–13 % on average — but 3 in 4 rapid falls were followed by none. It never changes a
 *  score; by default it never changes a stability class either. */
export const PRESSURE_CALIBRATION = {
  rapidHpa3h: 3,             // |Δp over 3 h| at or beyond this is "rapid"
  maxAgeMin: 45,             // newest reading older than this → stale, not used
  canFlagUncertain: false,   // experimental: a rapid fall with no forecast change → Uncertain
  stations: { dewey: '8557380', bethany: '8570283', southside: '8557380', northside: '8557380', conquest: '8557380', 'oc-downtown': '8570283', 'oc-midtown': '8570283' },
};

/** Per-spot overrides. Only what is verified or locally stated; everything else stays neutral. */
const SKIM_SPOTS = {
  dewey: {},
  bethany: {},
  southside: {},
  northside: {},
};

const isObj = x => x && typeof x === 'object' && !Array.isArray(x);
function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) out[k] = isObj(v) && isObj(a[k]) ? merge(a[k], v) : v;
  return out;
}

/** The skim calibration for one spot (global defaults + that spot's overrides). */
export function getSkimConfig(spotId, overrides = null) {
  return merge(merge(SKIM_GLOBAL, SKIM_SPOTS[spotId] || {}), overrides || {});
}
export const SKIM_CALIBRATION_CONFIG = { global: SKIM_GLOBAL, spots: SKIM_SPOTS };

/** Bump on any deliberate calibration change; the hash below also catches an unversioned edit. */
export const CALIBRATION_CONFIG_VERSION = '2026-12-01.1'; // .1: water-level residual relaxes to a typical offset; stability + pressure (experimental). 2026-11-30.5: .5: feature flags, reach tiers, size preference, local-sea rule, wind blend, energy-period regime
function fnv1a(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); }
export const CALIBRATION_CONFIG_HASH = fnv1a(JSON.stringify({ SHARED_CALIBRATION, SKIM_GLOBAL, SKIM_SPOTS, STORM_CALIBRATION, OBS_CALIBRATION, WATER_LEVEL_CALIBRATION, STABILITY_CALIBRATION, PRESSURE_CALIBRATION }));
