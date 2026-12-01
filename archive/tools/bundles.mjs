// Read archived hourly bundles (a local copy of the R2 bucket, made by `pv_archive.py sync`).
// Layout: <dir>/v1/hourly/YYYY/MM/DD/YYYY-MM-DDTHH.ndjson.gz — line 1 header, then {"table", "row"} lines.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export function readBundle(path) {
  const lines = gunzipSync(readFileSync(path)).toString().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const header = lines[0]?.table === '_header' ? lines[0].row : null;
  const tables = {};
  for (const { table, row } of lines.slice(header ? 1 : 0)) (tables[table] ||= []).push(row);
  return { header, tables };
}
/** All hourly bundle paths under dir, oldest first. */
export function listBundles(dir) {
  const root = join(dir, 'v1', 'hourly'), out = [];
  if (!existsSync(root)) return out;
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.ndjson.gz')) out.push(p); } };
  walk(root);
  return out.sort();
}
export const bundlePath = (dir, hour) => join(dir, 'v1', 'hourly', hour.slice(0, 4), hour.slice(5, 7), hour.slice(8, 10), `${hour}.ndjson.gz`);

/**
 * The exact responses the app consumed for `hour`: url → { status, type, body }. Bodies stored as
 * "same as last time" are resolved from earlier bundles by sha256 (and verified).
 */
export function inputsFor(dir, hour) {
  const target = readBundle(bundlePath(dir, hour));
  const rows = target.tables.inputs || [];
  const need = new Map(rows.filter(r => r.same).map(r => [r.sha256, null]));
  const all = listBundles(dir), at = all.indexOf(bundlePath(dir, hour));
  for (let i = at - 1; i >= 0 && [...need.values()].some(v => v == null); i--) {
    for (const r of readBundle(all[i]).tables.inputs || []) if (r.body != null && need.has(r.sha256) && need.get(r.sha256) == null) need.set(r.sha256, r.body);
  }
  const out = new Map(), missing = [];
  for (const r of rows) {
    const body = r.same ? need.get(r.sha256) : r.body;
    if (body == null) { missing.push(r.url); continue; }
    if (createHash('sha256').update(body).digest('hex') !== r.sha256) throw new Error(`input body does not match its sha256: ${r.url}`);
    out.set(r.url, { status: r.status, type: r.type, body });
  }
  return { header: target.header, inputs: out, missing, forecasts: target.tables.forecasts || [] };
}
