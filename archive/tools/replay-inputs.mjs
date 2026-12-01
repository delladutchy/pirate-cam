// Historical replay: re-run an archived hour through the engines in THIS checkout, from the exact
// inputs the app consumed at the time, and compare with what was issued.
//   node archive/tools/replay-inputs.mjs <archive dir> 2026-11-30T22 [feature flags, e.g. skimSingleEnergy]
// Same engine versions + same flags → identical output (checked by tests). To replay with an older
// engine, check out its release tag (git checkout pirate-view-2026-11-30) and run the same command.
// Limit: server-side processing done by /api/* at the time (e.g. NWPS GRIB sampling, buoy
// partitioning) is replayed as recorded; to re-derive those, use the raw tables (nwps_runs, buoy_raw).
import { inputsFor } from './bundles.mjs';
import { appForecasts, forecastHours, canonical } from '../../api/_archive/core.js';
import { setFeatureOverrides, parseFeatureParam } from '../../js/config/features.js';

export async function replayHour(dir, hour, { features = null, spotIds = null } = {}) {
  const { header, inputs, missing, forecasts } = inputsFor(dir, hour);
  const now = Date.parse(header.collectedAt);
  const notRecorded = [];
  const fetchOverride = async url => {
    const r = inputs.get(url);
    if (!r) { notRecorded.push(url); return new Response('{"error":"not recorded"}', { status: 404, headers: { 'content-type': 'application/json' } }); }
    return new Response([204, 304].includes(r.status) ? null : r.body, { status: r.status, headers: { 'content-type': r.type || 'application/json' } });
  };
  if (features) setFeatureOverrides(features);
  globalThis.localStorage ??= undefined;
  let built;
  try { built = await appForecasts('https://replay.invalid', now, { fetchOverride, spotIds }); }
  finally { if (features) setFeatureOverrides({}); }
  const spots = built.map(({ spotId, cond }) => {
    const replayed = forecastHours(cond, now);
    const issued = forecasts.find(f => f.spot_id === spotId);
    const was = issued ? JSON.parse(issued.hours) : null;
    const identical = !!was && canonical(was) === canonical(replayed);
    const col = (h, name) => h.rows.map(r => r[h.columns.indexOf(name)]);
    const diff = name => { if (!was) return null; const a = col(was, name), b = col(replayed, name); const d = a.map((x, i) => (Number.isFinite(x) && Number.isFinite(b[i]) ? Math.abs(x - b[i]) : null)).filter(x => x != null); return d.length ? Math.round(d.reduce((s, x) => s + x, 0) / d.length * 1000) / 1000 : null; };
    return { spotId, identical, issuedVersions: issued?.versions ?? null, meanAbsChange: { skim: diff('skim'), body: diff('body'), surf: diff('surf') }, replayed };
  });
  return { hour, now: header.collectedAt, missingBodies: missing, notRecorded: [...new Set(notRecorded)], spots };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, hour, ff] = process.argv.slice(2);
  if (!dir || !hour) { console.error('usage: node archive/tools/replay-inputs.mjs <archive dir> <YYYY-MM-DDTHH> [flags]'); process.exit(1); }
  const out = await replayHour(dir, hour, { features: ff ? parseFeatureParam(ff) : null });
  console.log(JSON.stringify({ hour: out.hour, now: out.now, missingBodies: out.missingBodies, notRecorded: out.notRecorded, spots: out.spots.map(({ replayed, ...s }) => s) }, null, 1));
}
