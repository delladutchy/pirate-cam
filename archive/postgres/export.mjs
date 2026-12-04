// Export the archive to compressed NDJSON (backup / analysis). Free tier has no automatic backups:
// run monthly (or before any plan change):
//   SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node archive/export.mjs ./archive-export
// Pages each table in primary-key order through PostgREST; re-checks every stored sha256.
// Also possible: pg_dump with the project's connection string (Settings → Database).
import { createWriteStream, mkdirSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { sha256 } from '../../api/_archive/core.js';
import { isMain } from '../tools/is-main.mjs';

export const TABLES = { collections: 'id', nwps_runs: 'run', buoy_spectra: 'station,t', buoy_bulk: 'station,t', buoy_raw: 'station,file,t', inputs: 'issued_at,url', collection_cursors: 'id', coops_obs: 'station,product,t', forecasts: 'spot_id,issued_at', observations: 'id', nws_grid: 'grid_id,slot', tide_predictions: 'station,day', reforecasts: 'spot_id,issued_at,versions_hash', admin_audit: 'id' };
const HASHED = { nwps_runs: r => JSON.parse(r.data), buoy_spectra: r => JSON.parse(r.bands), nws_grid: r => JSON.parse(r.data) };

export async function* pages(url, key, table, order, size = 1000, fetchImpl = fetch) {
  for (let from = 0; ; from += size) {
    const r = await fetchImpl(`${url}/rest/v1/${table}?select=*&order=${order}`, { headers: { apikey: key, Authorization: `Bearer ${key}`, Range: `${from}-${from + size - 1}`, 'Range-Unit': 'items' } });
    if (!r.ok && r.status !== 206) throw new Error(`${table} ${r.status}`);
    const rows = await r.json(); if (!rows.length) return;
    yield rows; if (rows.length < size) return;
  }
}

export async function exportAll({ url, key, dir, fetchImpl = fetch }) {
  mkdirSync(dir, { recursive: true }); const summary = {};
  for (const [table, order] of Object.entries(TABLES)) {
    const gz = createGzip(), file = createWriteStream(`${dir}/${table}.ndjson.gz`); gz.pipe(file);
    let n = 0, bad = 0;
    for await (const rows of pages(url, key, table, order, 1000, fetchImpl)) for (const r of rows) { n++; if (HASHED[table] && r.sha256 && sha256(HASHED[table](r)) !== r.sha256) bad++; gz.write(JSON.stringify(r) + '\n'); }
    gz.end(); await new Promise(res => file.on('finish', res));
    summary[table] = { rows: n, hashMismatches: bad };
  }
  return summary;
}

if (isMain(import.meta.url)) {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_KEY: key } = process.env;
  if (!url || !key) { console.error('set SUPABASE_URL and SUPABASE_SERVICE_KEY'); process.exit(1); }
  console.log(JSON.stringify(await exportAll({ url, key, dir: process.argv[2] || './archive-export' }), null, 1));
}
