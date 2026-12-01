// NOAA CO-OPS tidal datums (feet, epoch 1983–2001), verified 2026-11-28 via the CO-OPS metadata API
// (mdapi …/stations/{id}/datums.json). Only the MHHW − MLLW range is needed: Pirate View's tide
// predictions are already referenced to MLLW. Rehoboth Beach (8557863) is a subordinate station with
// NO published datums — its range is estimated from NOAA's own predictions (engine/environment.js).
export const DATUMS = {
  '8558690': { name: 'Indian River Inlet', mllw: 2.96, mhhw: 5.90 },
  '8570280': { name: 'Ocean City (Fishing Pier)', mllw: 4.22, mhhw: 8.11 },
  '8557380': { name: 'Lewes', mllw: 2.78, mhhw: 7.43 },
  '8570283': { name: 'Ocean City Inlet', mllw: 8.06, mhhw: 10.52 },
};
/** MHHW above MLLW (ft) for a station, or null when NOAA publishes no datums. */
export const mhhwAboveMllw = id => (DATUMS[id] ? +(DATUMS[id].mhhw - DATUMS[id].mllw).toFixed(2) : null);

/** NOAA subordinate stations (no datums of their own): official prediction offsets from the CO-OPS
 *  metadata API (…/stations/{id}/tidepredoffsets.json, verified 2026-11-28). Heights are RATIOS
 *  ('R') of the reference station's: high waters × highRatio, low waters × lowRatio (MLLW-based). */
export const SUBORDINATE = {
  '8557863': { name: 'Rehoboth Beach', ref: '8570280', highRatio: 1.13, lowRatio: 1.33 },
};
/** MHHW above MLLW (ft) and how it was obtained: published datums, or — for a subordinate station —
 *  the reference station's MHHW − MLLW × NOAA's high-water ratio (an estimate; stable, unlike an
 *  average of a few days of predictions, which drifts with spring / neap tides). */
export function tideRangeFor(id) {
  const pub = mhhwAboveMllw(id);
  if (pub != null) return { mhhw: pub, estimated: false, method: 'datums' };
  const s = SUBORDINATE[id], ref = s && mhhwAboveMllw(s.ref);
  if (ref != null) return { mhhw: +(ref * s.highRatio).toFixed(2), estimated: true, method: `NOAA subordinate ratio ${s.highRatio} × ${s.ref} range` };
  return null;
}

/** Water-level stations with real-time observations used for the regional anomaly (observed −
 *  predicted). Lewes for the Delaware ocean beaches (nearest observed station; inside the bay mouth,
 *  so a regional indicator only), Ocean City Inlet for Ocean City. */
export const ANOMALY_STATION = { dewey: '8557380', bethany: '8557380', southside: '8557380', northside: '8557380', conquest: '8557380', 'oc-downtown': '8570283', 'oc-midtown': '8570283' };
