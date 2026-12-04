// Session journal → archive. Two kinds of entry, both immutable once uploaded:
//   • observation — the hidden ?calibrate panel's "Export JSON" records (validated by the app's own schema)
//   • session     — a riding session you log: { kind:'session', spotId, start, end, sport, rating 0–10,
//                   shorebreakFt?, biggestFt?, where?, outerBar?, shape?, slope?, crowd?, notes? }
// Usage (on your Mac, from the repo):
//   node archive/tools/journal.mjs prepare pirate-view-observations-2026-12-05.json ./journal-out
//   sh ./journal-out/upload.sh          # wrangler, signed in as you; existing keys are refused (bucket lock)
// Keys are content-addressed (v1/journal/YYYY/MM/<id>-<sha12>.json), so re-uploading the same entry is
// a no-op and a correction is simply a NEW entry with `supersedes: <old id>`. Entries are evidence for a
// reviewed recalibration only — they never change production weights by themselves.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { validateObservation } from '../../js/engine/observations.js';
import { canonical } from '../../api/_archive/core.js';
import { isMain } from './is-main.mjs';

const SPOTS = new Set(['dewey', 'bethany', 'southside', 'northside', 'conquest', 'oc-downtown', 'oc-midtown']);
const SPORTS = new Set(['skim', 'body', 'surf']);
const num = (x, lo, hi) => x == null || (Number.isFinite(x) && x >= lo && x <= hi);

export function validateSession(s) {
  const e = [];
  if (s.kind !== 'session') e.push('kind');
  if (!SPOTS.has(s.spotId)) e.push('spotId');
  const a = Date.parse(s.start), b = Date.parse(s.end ?? s.start);
  if (!Number.isFinite(a)) e.push('start');
  if (!Number.isFinite(b) || b < a || b - a > 12 * 3600e3) e.push('end');
  if (!SPORTS.has(s.sport)) e.push('sport');
  if (!num(s.rating, 0, 10) || s.rating == null) e.push('rating');
  if (!num(s.shorebreakFt, 0, 30)) e.push('shorebreakFt');
  if (!num(s.biggestFt, 0, 40)) e.push('biggestFt');
  if (s.notes != null && (typeof s.notes !== 'string' || s.notes.length > 2000)) e.push('notes');
  return e;
}

export function prepare(records, now = new Date()) {
  const ok = [], rejected = [];
  for (const r of records) {
    const isSession = r && r.kind === 'session';
    const errors = isSession ? validateSession(r) : validateObservation(r);
    const id = String(r?.id ?? '');
    if (errors.length || !id || !/^[A-Za-z0-9._-]{1,80}$/.test(id)) { rejected.push({ id: id || null, errors: errors.length ? errors : ['id'] }); continue; }
    const entry = { kind: isSession ? 'session' : 'observation', received_at: now.toISOString(), record: r };
    const sha = createHash('sha256').update(canonical(r)).digest('hex');
    const t = new Date(isSession ? r.start : r.t);
    const key = `v1/journal/${t.toISOString().slice(0, 4)}/${t.toISOString().slice(5, 7)}/${id}-${sha.slice(0, 12)}.json`;
    ok.push({ key, sha256: sha, entry });
  }
  return { ok, rejected };
}

if (isMain(import.meta.url)) {
  const [cmd, file, out = './journal-out', bucket = 'pirate-view-archive'] = process.argv.slice(2);
  if (cmd !== 'prepare' || !file) { console.error('usage: node archive/tools/journal.mjs prepare <export.json> [outdir] [bucket]'); process.exit(1); }
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const { ok, rejected } = prepare(Array.isArray(data) ? data : data.observations || data.entries || []);
  const cmds = ['#!/bin/sh', 'set -e', 'cd "$(dirname "$0")"'];
  for (const x of ok) {
    const p = join(out, x.key); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(x.entry));
    cmds.push(`npx wrangler r2 object put "${bucket}/${x.key}" --file "${x.key}" --content-type application/json --remote || echo "not uploaded (already archived, or the error above): ${x.key}"`);
  }
  writeFileSync(join(out, 'upload.sh'), cmds.join('\n') + '\n');
  console.log(JSON.stringify({ prepared: ok.length, rejected, upload: join(out, 'upload.sh') }, null, 1));
}
