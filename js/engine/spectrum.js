// Live wave systems at the buoy (current conditions only). Input: one partitioned spectrum from
// /api/buoy?spectra= (measured), the wind at that time (measured or forecast — flagged), the beach
// orientation. Output: each system classified as local wind sea, swell, or unknown (no wind), with its
// own height, periods, direction and share — nothing is merged away, nothing is guessed.
import { SPECTRUM_CALIBRATION } from '../config/calibration.js';
import { angDiff, G } from './physics.js';
import { feature } from '../config/features.js';

const MPH = 0.44704;

/** parts: [{ hm0, tp, te, dir, spread, energyShare, ... }], wind: { mph, fromDeg, source } | null. */
export function classifyPartitions(parts, wind, cfg = SPECTRUM_CALIBRATION) {
  const U = wind && Number.isFinite(wind.mph) && Number.isFinite(wind.fromDeg) ? wind.mph * MPH : null;
  return (parts || []).map(p => {
    const cp = G * p.tp / (2 * Math.PI);                     // deep-water peak phase speed (10.6 m: approx.)
    if (feature('localSeaPeriodRule') && Number.isFinite(cfg.minSwellPeriodS) && p.tp < cfg.minSwellPeriodS) return { ...p, kind: 'wind-sea', cp: Math.round(cp * 10) / 10, criterion: { shortPeriod: true, minSwellPeriodS: cfg.minSwellPeriodS } };
    if (U == null) return { ...p, kind: 'unknown', cp, criterion: null };
    const uc = U * Math.cos(angDiff(wind.fromDeg, p.dir) * Math.PI / 180); // wind component along the waves
    const windSea = cfg.windSeaFactor * uc > cp;
    return { ...p, kind: windSea ? 'wind-sea' : 'swell', cp: Math.round(cp * 10) / 10, criterion: { windMs: Math.round(U * 10) / 10, alongMs: Math.round(uc * 10) / 10, factor: cfg.windSeaFactor, windSource: wind.source || null } };
  });
}

const sumHs = list => 4 * Math.sqrt(list.reduce((a, p) => a + (p.hm0 / 4) ** 2, 0));

/** Summary for a beach facing `facing`°: swell (non-wind-sea) height, wind-sea height, the part of
 *  the swell heading toward the beach (mean direction within 90° of the shore normal), energy period. */
export function seaState(record, wind, facing) {
  if (!record || !record.partitions?.length) return null;
  const parts = classifyPartitions(record.partitions, wind);
  const swell = parts.filter(p => p.kind !== 'wind-sea'), sea = parts.filter(p => p.kind === 'wind-sea');
  const onshore = Number.isFinite(facing) ? swell.filter(p => angDiff(p.dir, facing) < 90) : swell;
  const m0 = l => l.reduce((a, p) => a + (p.hm0 / 4) ** 2, 0), mm1 = l => l.reduce((a, p) => a + (p.hm0 / 4) ** 2 * p.te, 0);
  return {
    t: new Date(record.t), source: 'obs',
    totalHm0: record.total?.hm0 ?? sumHs(parts),
    totalTp: record.total?.tp ?? null, totalTe: record.total?.te ?? null,   // measured (whole spectrum)
    swellHm0: sumHs(swell), windSeaHm0: sumHs(sea), onshoreSwellHm0: sumHs(onshore),
    swellTe: m0(swell) > 0 ? mm1(swell) / m0(swell) : null,
    // Non-locally-forced energy is not all groundswell: split the onshore part at 8 s (null when the
    // partitions predate longShare). "Swell" here follows the wave-age definition (as WAVEWATCH III /
    // NWPS partitions do), so it includes decaying short-period sea from winds that have since changed.
    onshoreLongHm0: onshore.every(p => Number.isFinite(p.longShare)) ? 4 * Math.sqrt(onshore.reduce((a, p) => a + (p.hm0 / 4) ** 2 * p.longShare, 0)) : null,
    onshoreShortHm0: onshore.every(p => Number.isFinite(p.longShare)) ? 4 * Math.sqrt(onshore.reduce((a, p) => a + (p.hm0 / 4) ** 2 * (1 - p.longShare), 0)) : null,
    classified: parts.every(p => p.kind !== 'unknown'),
    partitions: parts,
  };
}
