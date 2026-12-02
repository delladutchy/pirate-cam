// Ocean Metrics display settings (view only — nothing here enters a Pirate Score). Documented
// values, not tuned against ratings.
export const OCEAN_METRICS_CONFIG = {
  // Long-period energy share: the fraction of wave energy at periods ≥ this value. 8 s is the
  // usual split between short-period wind waves and groundswell on the U.S. East Coast.
  longPeriodS: 8,
  // A wave system worth listing: at least this height and this share of the energy.
  minComponentM: 0.1,
  minComponentShare: 0.05,
  maxComponents: 6,
  // Following one model swell system from hour to hour (engine/swelltrack.js). Two hourly fields
  // are the same system only when direction and period both stay close; nothing is linked by rank.
  track: { maxDirDeg: 35, maxLogPeriod: 0.2, maxGapH: 3 },
  // Energy trend words (engine/oceanmetrics.js energyTrend): the change in wave power over ±3 h
  // that counts as building or easing (fraction of the larger value).
  trend: { windowH: 3, minChange: 0.15 },
  // Swell mix (engine/oceanmetrics.js swellMix): share of the wave energy in the main system.
  // ≥ 70 %: one main swell; 45–70 %: mixed; below: many systems of comparable size.
  swellMix: { clean: 0.7, mixed: 0.45 },
  // Deep-water steepness Hs / L₀ words.
  steepness: { gentle: 0.01, steep: 0.025 },
};
