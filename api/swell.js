// GET /api/swell → the swells arriving off Delmarva, separated: NOAA GFS-Wave point bulletin for
// NDBC station 44009 (Delaware Bay, 38.46 N 74.70 W — the model's output point nearest the Pirate
// View beaches; there is no bulletin for 44084). One small text file per model run (4 a day).
//
// Each hour lists up to six separate wave fields (wind sea and swells), each with significant
// height, peak period and mean direction. Pirate View uses them only to tell which part of the
// nearshore wave energy is actually aimed at each beach (js/engine/surf.js); the wave height
// itself still comes from NWPS. Directions in the bulletin are the direction the waves travel
// TOWARD (checked against observations: on 2026-11-28 19Z the bulletin's 9.5 s field at 278° was
// the ESE swell seen at buoy 44084 and on Surfline's report; its locally generated 4.6 s field at
// 102° was the wind sea from the WNW wind). They are converted here to the usual "coming from".
//
// Caching (Vercel CDN): the newest run changes every ~6 h → 30 min CDN cache, stale for 3 h.
// Self-contained on purpose (no imports): Vercel deploys this file as one function as-is.

export const STATION = '44009';
export const NOMADS_GFS = 'https://nomads.ncep.noaa.gov/pub/data/nccf/com/gfs/prod';
export const MAX_FH = 168;                 // the app forecasts 7 days
const CYCLES = ['18', '12', '06', '00'];

export const bullUrl = (day, cyc) => `${NOMADS_GFS}/gfs.${day}/${cyc}/wave/station/bulls.t${cyc}z/gfswave.${STATION}.bull`;
const runTime = run => Date.UTC(+run.slice(0, 4), +run.slice(4, 6) - 1, +run.slice(6, 8), +run.slice(8, 10));

/**
 * Parse a GFS-Wave point bulletin (.bull) → { station, run, runTime, step: 1, maxFh,
 * hours: [ [fh, [[hsM, tpS, fromDeg, local(0|1)], ...]], ... ] }.
 * Rows give only day-of-month and hour; months/years roll over from the cycle date.
 */
export function parseBulletin(text, maxFh = MAX_FH) {
  // NOAA writes the cycle hour unpadded for 00Z and 06Z ("Cycle    : 20261203  0 UTC"); requiring two digits
  // rejected every 00Z / 06Z bulletin, so the app fell back to the previous day's 12Z / 18Z run (2026-12-03 audit).
  const cyc = /Cycle\s*:\s*(\d{8})\s+(\d{1,2})\s*UTC/.exec(text);
  if (!cyc) throw new Error('no cycle');
  const run = cyc[1] + cyc[2].padStart(2, '0'), t0 = runTime(run);
  let y = +run.slice(0, 4), m = +run.slice(4, 6) - 1, lastDay = +run.slice(6, 8);
  const hours = [];
  for (const line of text.split('\n')) {
    const row = /^\s*\|\s*(\d{1,2})\s+(\d{1,2})\s*\|([^|]*)\|(.*)$/.exec(line);
    if (!row) continue;
    const d = +row[1], h = +row[2];
    if (d < lastDay) { m++; if (m > 11) { m = 0; y++; } }
    lastDay = d;
    const fh = Math.round((Date.UTC(y, m, d, h) - t0) / 3600e3);
    if (fh < 0) continue;
    if (fh > maxFh) break;
    const parts = [];
    for (const cell of row[4].split('|')) {
      const c = /^\s*(\*)?\s*(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+)\s*$/.exec(cell);
      if (!c) continue;
      const toward = +c[4];
      parts.push([+c[2], +c[3], (toward + 180) % 360, c[1] ? 1 : 0]);
    }
    hours.push([fh, parts]);
  }
  if (!hours.length) throw new Error('no rows');
  return { station: STATION, run, runTime: new Date(t0).toISOString(), step: 1, maxFh: hours[hours.length - 1][0], hours };
}

/** Newest bulletin that is posted (today, then yesterday, UTC). `f` is fetch (injectable). */
export async function latestBulletin(now = Date.now(), f = fetch) {
  for (let back = 0; back < 2; back++) {
    const day = new Date(now - back * 86400e3).toISOString().slice(0, 10).replace(/-/g, '');
    for (const c of CYCLES) {
      if (runTime(day + c) > now) continue;
      try {
        const r = await f(bullUrl(day, c));
        if (!r.ok) continue;
        const text = await r.text();
        if (text.includes('Cycle')) return parseBulletin(text);
      } catch { /* not posted yet / unreachable */ }
    }
  }
  return null;
}

export default async function handler(req, res) {
  try {
    const data = await latestBulletin();
    if (!data) throw new Error('no bulletin');
    res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=10800');
    return res.status(200).json({ ...data, checked: new Date().toISOString() });
  } catch {
    res.setHeader('Cache-Control', 'public, s-maxage=60');
    return res.status(502).json({ error: 'swell forecast unavailable' });
  }
}
