// The separated swells off Delmarva (NOAA GFS-Wave point bulletin, via /api/swell): one shared
// download for every spot. Used only to work out how much of the nearshore wave energy is aimed
// at each beach (engine/surf.js). Null when unavailable — the app then says so and falls back to
// the undivided nearshore height (never a guess).
import { getJSON } from './http.js';

const HOUR = 3600e3;

/** Wrap the endpoint JSON. at(t) → [{ hsM, periodS, fromDeg, local }] for the nearest model hour
 *  (within 1.5 h), or null outside the run. */
export function wrapSwell(json) {
  if (!json || !Array.isArray(json.hours) || !json.hours.length) return null;
  const t0 = Date.parse(json.runTime);
  const byFh = new Map(json.hours.map(([fh, parts]) => [fh, parts]));
  return {
    run: json.run, runTime: new Date(t0), station: json.station,
    end: new Date(t0 + json.maxFh * HOUR),
    at(t) {
      const x = (t.getTime() - t0) / HOUR;
      if (!(x >= -1.5) || x > json.maxFh + 1.5) return null;
      const fh = Math.max(0, Math.min(json.maxFh, Math.round(x)));
      const p = byFh.get(fh);
      return p ? p.map(([hsM, periodS, fromDeg, local]) => ({ hsM, periodS, fromDeg, local: !!local })) : null;
    },
  };
}

export async function swellForecast() {
  const json = await getJSON('/api/swell', { ttlMs: HOUR, swrMs: 6 * HOUR }); // browser: cached copy at once, refreshed in the background
  return wrapSwell(json);
}
