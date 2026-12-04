// Historical replay: re-run an archived hour through the engines in THIS checkout, from the exact
// inputs the app consumed at the time, and compare with what was issued.
//   node archive/tools/replay-inputs.mjs <archive dir> 2026-11-30T22 [feature flags, e.g. skimSingleEnergy]
// Same engine versions + same flags → identical output (checked by tests). By default an hour is replayed
// AS ISSUED: with the flag set recorded in its forecasts (flags added later take their `historical` value,
// js/config/features.js issuedFeatures), so old scores stay reproducible after a flag changes default.
// 'current' replays the same raw inputs with today's defaults (the corrected engine); explicit flags
// (e.g. skimSingleEnergy) are applied on top of the issued set. To replay with an older engine VERSION,
// check out its release tag (git checkout pirate-view-2026-11-30) and run the same command.
// Limit: server-side processing done by /api/* at the time (e.g. NWPS GRIB sampling, buoy
// partitioning) is replayed as recorded; to re-derive those, use the raw tables (nwps_runs, buoy_raw).
import { inputsFor } from './bundles.mjs';
import { appForecasts, forecastHours, canonical } from '../../api/_archive/core.js';
import { setFeatureOverrides, parseFeatureParam, issuedFeatures } from '../../js/config/features.js';
import { isMain } from './is-main.mjs';

export async function replayHour(dir, hour, { features = null, spotIds = null, mode = 'as-issued' } = {}) {
  const { header, inputs, missing, forecasts } = inputsFor(dir, hour);
  // as issued: the recorded flag set (all spots of one hour are issued together, with one set)
  const recorded = forecasts.find(f => f.versions?.features)?.versions.features;
  const base = mode === 'as-issued' && recorded ? issuedFeatures(recorded) : null;
  if (base || features) features = { ...(base || {}), ...(features || {}) };   // explicit flags on top of the base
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

if (isMain(import.meta.url)) {
  const [dir, hour, ff] = process.argv.slice(2);
  if (!dir || !hour) { console.error('usage: node archive/tools/replay-inputs.mjs <archive dir> <YYYY-MM-DDTHH> [current | flags]'); process.exit(1); }
  const mode = ff === 'current' ? 'current' : 'as-issued';
  const out = await replayHour(dir, hour, { features: ff && ff !== 'current' ? parseFeatureParam(ff) : null, mode });
  console.log(JSON.stringify({ hour: out.hour, now: out.now, mode, missingBodies: out.missingBodies, notRecorded: out.notRecorded, spots: out.spots.map(({ replayed, ...s }) => s) }, null, 1));
}
