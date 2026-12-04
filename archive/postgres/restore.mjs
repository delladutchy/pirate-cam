// Restore an export (archive/export.mjs → <dir>/<table>.ndjson.gz) into a Postgres database that already
// has archive/schema.sql applied — a new Supabase project, or a local Postgres for a restore drill:
//   (cd /tmp && npm i pg) && DATABASE_URL=postgres://… NODE_PATH=/tmp/node_modules node archive/restore.mjs ./archive-export
// Inserts with ON CONFLICT DO NOTHING (safe to re-run), then checks row counts and every stored sha256.
// The connection string is read from the environment only; never write it into a file.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { TABLES } from './export.mjs';
import { sha256 } from '../../api/_archive/core.js';
import { isMain } from '../tools/is-main.mjs';

const HASHED = { nwps_runs: r => JSON.parse(r.data), buoy_spectra: r => JSON.parse(r.bands), nws_grid: r => JSON.parse(r.data) };
const enc = v => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);

export async function restore({ client, dir, tables = Object.keys(TABLES) }) {
  const report = {};
  for (const table of tables) {
    const f = `${dir}/${table}.ndjson.gz`; if (!existsSync(f)) { report[table] = { skipped: 'no file' }; continue; }
    const rows = gunzipSync(readFileSync(f)).toString().split('\n').filter(Boolean).map(l => JSON.parse(l));
    let inserted = 0, bad = 0;
    for (const r of rows) {
      if (HASHED[table] && r.sha256 && sha256(HASHED[table](r)) !== r.sha256) bad++;
      const k = Object.keys(r);
      const q = await client.query(`insert into ${table} (${k.map(x => `"${x}"`).join(',')}) values (${k.map((_, i) => '$' + (i + 1)).join(',')}) on conflict do nothing`, k.map(x => enc(r[x])));
      inserted += q.rowCount;
    }
    const { rows: [{ n }] } = await client.query(`select count(*)::int n from ${table}`);
    report[table] = { exported: rows.length, inserted, inDatabase: n, hashMismatches: bad, complete: n >= rows.length };
  }
  return report;
}

if (isMain(import.meta.url)) {
  if (!process.env.DATABASE_URL) { console.error('set DATABASE_URL (target database with schema.sql applied)'); process.exit(1); }
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL }); await client.connect();
  try { console.log(JSON.stringify(await restore({ client, dir: process.argv[2] || './archive-export' }), null, 1)); } finally { await client.end(); }
}
