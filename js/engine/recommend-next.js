// Future deterministic recommendation engine — INTERFACE ONLY (not used by the app yet). The live
// "Best for …" indicator stays engine/sports.js bestSport until this is implemented and validated
// against recorded observations (engine/observations.js calibrationSummary).
//
// Input:  SportForecast[] (engine/contract.js makeForecast) for any spots / sports / times, plus
//         RiderPrefs { sports: ['skim'|'bodyboard'|'surf'], spots?: [id], minRating?: 'fair'|'good'|'epic',
//         daylightOnly?: true, maxDriveMin?: number }.
// Output: Recommendation[] { spotId, sport, start, end, peakScore, rating, confidence, why: [tag] },
//         best first; an empty list means "No standout conditions".
// Rules it must keep: never rank a low-confidence forecast above a comparable higher-confidence one
// without saying so; never invent a window outside the forecast's timestamps; deterministic.
export const RECOMMENDATION_INTERFACE_VERSION = 0;

/** Placeholder: validates the inputs and returns no recommendations (interface only). */
export function recommendSessions(forecasts, prefs = {}) {
  if (!Array.isArray(forecasts)) throw new TypeError('forecasts must be an array of SportForecast');
  for (const f of forecasts) if (!f || typeof f.sport !== 'string' || typeof f.spotId !== 'string' || !('score' in f)) throw new TypeError('not a SportForecast');
  void prefs;
  return [];
}
