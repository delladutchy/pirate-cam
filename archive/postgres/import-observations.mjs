// Upload calibration observations exported from the hidden ?calibrate panel ("Export JSON") into the
// archive's immutable `observations` table. Run on your own computer; keys come from the environment:
//   SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node archive/import-observations.mjs pirate-view-observations-2026-12-05.json
// Re-running is safe (existing ids are ignored, never overwritten). A correction is a NEW record.
// Observations never change production scoring weights by themselves: they are evidence for a
// deliberate, reviewed recalibration (see the calibration priorities doc).
import { readFileSync } from 'node:fs';
import { supabase, sha256 } from '../../api/_archive/core.js';
import { validateObservation } from '../../js/engine/observations.js';
import { isMain } from '../tools/is-main.mjs';

export async function importObservations(records, db, now = new Date()) {
  const ok = [], rejected = [];
  for (const o of records) { const e = validateObservation(o); if (e.length || !o.id) rejected.push({ id: o.id ?? null, errors: e.length ? e : ['id'] }); else ok.push(o); }
  const rows = ok.map(o => ({ id: String(o.id), spot_id: o.spotId, observed_at: new Date(o.t).toISOString(), received_at: now.toISOString(), record: o, sha256: sha256(o) }));
  await db.insert('observations', rows);
  return { submitted: records.length, inserted: rows.length, rejected };
}

if (isMain(import.meta.url)) {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_KEY: key } = process.env;
  if (!url || !key || !process.argv[2]) { console.error('usage: SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node archive/import-observations.mjs <export.json>'); process.exit(1); }
  const data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  console.log(JSON.stringify(await importObservations(Array.isArray(data) ? data : data.observations || [], supabase({ url, key })), null, 1));
}
