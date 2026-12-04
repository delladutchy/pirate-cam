// Replay calibration observations through the scoring engines — the code in THIS checkout, with any
// feature-flag set — next to what was predicted at the time and what was observed. To replay against
// an older engine, check out that release's git tag (e.g. pirate-view-2026-11-30) and run this again:
// every record carries its full inputs, so any engine version can be re-run on the same moments.
//   node archive/replay.mjs observations.json [skimSingleEnergy,skimReachMode=robust]
import { readFileSync } from 'node:fs';
import { rescoreObservation } from '../../js/engine/rescore.js';
import { parseFeatureParam } from '../../js/config/features.js';
import { isMain } from './is-main.mjs';

export function replay(records, features = null) {
  const rows = records.map(o => {
    const r = rescoreObservation(o, features ? { features } : {});
    const obs = o.observed || {};
    return { id: o.id, spotId: o.spotId, t: o.t, recordedWith: o.engine || null, predictedThen: o.predicted || null, replayed: r && { skim: r.skim, bodyboard: r.bodyboard, surf: r.surf, engine: r.engine }, observed: { skim: obs.rating ?? null, surf: obs.ratingSurf ?? null, bodyboard: obs.ratingBody ?? null } };
  });
  const err = k => { const e = rows.filter(r => r.replayed && r.observed[k] != null && r.replayed[k] != null).map(r => Math.abs(r.replayed[k] - r.observed[k])); return e.length ? { n: e.length, meanAbsError: Math.round(e.reduce((a, x) => a + x, 0) / e.length * 100) / 100 } : { n: 0 }; };
  return { rows, summary: { skim: err('skim'), surf: err('surf'), bodyboard: err('bodyboard') } };
}

if (isMain(import.meta.url)) {
  const data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const out = replay(Array.isArray(data) ? data : data.observations || [], process.argv[3] ? parseFeatureParam(process.argv[3]) : null);
  console.log(JSON.stringify(out.summary, null, 1));
}
