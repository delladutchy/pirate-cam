// Three ratings from the same conditions: Skim (the Pirate Score — each beach's own profile in
// config/spots.js), Bodyboard and Surf. Bodyboard and Surf use general preferences for Delaware
// beach breaks, with each beach's own orientation, wind shelter and inlet current limit.
//
// Wave sizes are BREAKING heights (engine/surf.js), in feet:
//  - Skim: knee to waist (1–3 ft), close-in shorebreak, between tides (low incoming / high
//    outgoing), light or offshore wind — set per beach in config/spots.js.
//  - Bodyboard: peaked size preference (default rider: best around chest–head), punchy longer-period waves; tide matters less.
//  - Surf: peaked size preference (default rider: best head-high and a bit over), clean wind; tide matters least. Presets: config/riders.js.
// Wave size caps every rating (engine/score.js): a tiny clean day can't rate high for any sport.
import { scoreSample, labelFor } from './score.js';
import { makeForecast } from './contract.js';
import { riderPreset } from '../config/riders.js';
import { feature } from '../config/features.js';

/** Bodyboard / Surf scoring version (generic scorer + profiles below), stored with observations. */
export const SPORTS_ENGINE_VERSION = '1.3.0'; // 1.3.0: re-based rider presets (4–6 ft recreational surf), observed-closeout cap, predicted closeout index (not scored)

export const SPORTS = [
  { key: 'skim', name: 'Skim', long: 'Skimboarding' },
  { key: 'body', name: 'Body', long: 'Bodyboarding' },
  { key: 'surf', name: 'Surf', long: 'Surfing' },
];

// Tide and weight choices per sport (rider-independent); size, period and wind tolerance come from
// the rider preset (config/riders.js).
const GENERIC = {
  body: { tide: { idealPhase: [0.2, 0.8], preferRising: null }, words: 'surf', weights: { tide: 0.2, wind: 0.3, waves: 0.5 } },
  surf: { tide: { idealPhase: [0.25, 0.75], preferRising: null }, words: 'surf', weights: { tide: 0.15, wind: 0.3, waves: 0.55 } },
};

/** The profile a spot uses for a sport (null when the spot isn't rated). `rider` picks a preset
 *  from config/riders.js (default until rider preferences exist in the app). */
export function sportProfile(spot, sport, rider = 'default') {
  const p = spot.profile;
  if (!p || (!p.tide && !p.wind && !p.waves)) return null;
  if (sport === 'skim') return p;
  const g = GENERIC[sport], r = riderPreset(sport, rider);
  return {
    shoreFacingDeg: p.shoreFacingDeg,
    // No tidal-current penalty: NOAA has no current-prediction station at Indian River Inlet and a
    // rising/falling rate is not a current measurement (2026-11-28 audit; intentional change).
    tide: { ...g.tide, maxRateFtHr: null },
    wind: { maxGoodMph: r.maxGoodMph, shelteredFrom: p.wind?.shelteredFrom ?? null },
    waves: { sizeKnots: r.sizeKnots, periodS: r.periodS, words: g.words },
    rider: r.label,
    weights: g.weights,
  };
}

const brief = r => (r && r.score != null ? { score: r.score, label: r.label, tone: r.tone, reasons: r.reasons } : null);
const CONTRACT_SPORT = { skim: 'skim', body: 'bodyboard', surf: 'surf' };

/** Best sport for a sample — the existing indicator, kept until the deterministic recommendation
 *  engine (engine/recommend-next.js) is validated: the highest rating if it is at least FAIR (4.0);
 *  ties (within 0.2) go to skim, then bodyboard. null = "No standout conditions". */
export function bestSport(ratings, min = 4) {
  let best = null;
  for (const s of SPORTS) {
    const r = ratings[s.key];
    if (r && r.score != null && r.score >= min && (!best || r.score > best.score + 0.2)) best = { sport: s.key, name: s.long, score: r.score, label: labelFor(r.score).label };
  }
  return best;
}

/**
 * All three ratings for one sample. `skim` is the already computed Pirate Score result (so it is
 * never computed twice). → { skim, body, surf, best } with each { score, label, tone, reasons } | null.
 */
// Closeouts for surf / bodyboard, two different things kept apart:
//  observed  — a calibration observation of closeouts (camera / on the beach): applied to the score
//              as a cap, scaled by the observation's weight (like the Skim Engine). Caps are hypotheses.
//  predicted — a geometric risk INDEX from inputs we actually have (swell direction vs the shore
//              normal, estimated breaking height): straight-in, larger swell closes out more often on
//              Delaware's shore-parallel bars. Bar shape is unknown, so it never changes the score; it
//              is reported and lowers riding confidence (engine/confidence.js).
export const CLOSEOUT_CALIBRATION = { observedCap: { surf: 3.5, body: 4.5 }, straightInDeg: 15, sizeFromFt: 3, sizeFullFt: 7 };
export function predictedCloseoutRisk(spot, waves, c = CLOSEOUT_CALIBRATION) {
  const facing = spot?.profile?.shoreFacingDeg, dir = waves?.geometry?.fromDeg ?? waves?.fromDeg, ft = waves?.ft;
  if (!Number.isFinite(facing) || !Number.isFinite(dir) || !Number.isFinite(ft)) return null;
  const a = Math.abs(((dir - facing) % 360 + 540) % 360 - 180);
  const angle = Math.max(0, 1 - a / c.straightInDeg), size = Math.min(1, Math.max(0, (ft - c.sizeFromFt) / (c.sizeFullFt - c.sizeFromFt)));
  return { index: Math.round(angle * size * 100) / 100, angleDeg: Math.round(a), basis: 'swell angle and estimated breaking height (bar shape unknown)' };
}

export function rateSports(spot, sample, skim) {
  const out = { skim: brief(skim) };
  const obs = sample.observation, ow = obs ? Math.min(1, Math.max(0, obs.weight ?? 1)) : 0;
  const risk = predictedCloseoutRisk(spot, sample.waves);
  for (const k of ['body', 'surf']) {
    const prof = sportProfile(spot, k); out[k] = prof ? brief(scoreSample(prof, sample)) : null;
    if (!out[k]) continue;
    const r = out[k];
    if (feature('observedCloseoutCap') && obs?.closeouts && ow > 0) {
      const cap = CLOSEOUT_CALIBRATION.observedCap[k];
      if (r.score > cap) { r.score = Math.round((r.score - ow * (r.score - cap)) * 10) / 10; const L = labelFor(r.score); r.label = L.label; r.tone = L.tone; }
      r.reasons = [...(r.reasons || []), { sign: '-', text: 'Closeouts observed', weight: 1 }];
    }
    r.closeout = { observed: obs ? !!obs.closeouts : null, predictedRisk: risk?.index ?? null, basis: risk?.basis ?? null };
  }
  out.best = bestSport(out);
  // standardized forecasts (confidence is added by conditions.js once computed)
  for (const k of ['skim', 'body', 'surf']) if (out[k]) out[k].forecast = makeForecast({ sport: CONTRACT_SPORT[k], spotId: spot.id, t: sample.t, score: out[k].score,
    favorable: (out[k].reasons || []).filter(x => x.sign === '+').map(x => x.text), limiting: (out[k].reasons || []).filter(x => x.sign === '-').map(x => x.text) });
  return out;
}
