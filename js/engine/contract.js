// Standardized sport-engine output (one shape for Skim, Surf and Bodyboard). Deterministic: the
// same inputs always give the same object. The future recommendation engine consumes only this.
//
// SportForecast = {
//   sport: 'skim' | 'surf' | 'bodyboard', spotId, forecastTimestamp (ISO),
//   score: number | null (0.0–10.0), rating: 'poor' | 'fair' | 'good' | 'epic' | 'not_rated',
//   confidence: 'high' | 'medium' | 'low' | null,          (overall = environment × riding)
//   environmentConfidence, ridingConfidence: same levels    (added after scoring, engine/conditions.js)
//   shorebreakAccess (skim): 'reachable-observed' | 'outer-bar-observed' | 'unverified'
//   inputs: { estBreakingFaceFt (an ESTIMATE, heightIsEstimate: true), approachKind, waveMode,
//             skim: reachTier, outerBarIndex, energyModel · surf / bodyboard: closeout { observed, predictedRisk } }
//   — the standardized per-sport output the deterministic recommendation engine will consume.
//   favorableFactors: string[], limitingFactors: string[], uncertaintyFactors: string[], reasonTags: string[],
// }

/** One rating scale for every sport: Poor 0–3.9 · Fair 4.0–6.4 · Good 6.5–8.4 · Epic 8.5–10. */
export const RATING_SCALE = [
  { min: 8.5, rating: 'epic', label: 'EPIC', tone: 'firing' },
  { min: 6.5, rating: 'good', label: 'GOOD', tone: 'good' },
  { min: 4.0, rating: 'fair', label: 'FAIR', tone: 'ok' },
  { min: -1, rating: 'poor', label: 'POOR', tone: 'poor' },
];
export const ratingFor = score => (score == null ? { rating: 'not_rated', label: 'NOT RATED', tone: 'none' } : RATING_SCALE.find(r => score >= r.min));

export function makeForecast({ sport, spotId, t, score, confidence = null, favorable = [], limiting = [], uncertainty = [] }) {
  const r = ratingFor(score);
  return {
    sport, spotId, forecastTimestamp: t instanceof Date ? t.toISOString() : t,
    score: score == null ? null : Math.round(score * 10) / 10, rating: r.rating, confidence,
    favorableFactors: [...favorable], limitingFactors: [...limiting], uncertaintyFactors: [...uncertainty],
    reasonTags: [...favorable.map(x => '+ ' + x), ...limiting.map(x => '− ' + x), ...uncertainty.map(x => '? ' + x)],
  };
}
