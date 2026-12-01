// archive/analysis/pv_archive.py (DuckDB) on a synthetic 10-day archive written in the exact bundle format,
// with known answers planted: a missing hour, a partial run, duplicated measurements, a correction, a 10 %
// forecast bias, a twin hour for similarity, journal sessions. Skipped when Python + duckdb are absent.
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeBundle, FORECAST_COLUMNS } from '../api/_archive/core.js';

// fileURLToPath, not .pathname: a URL path is percent-encoded ("Pirate%20View"), which breaks in folders with spaces
const PY = fileURLToPath(new URL('../archive/analysis/pv_archive.py', import.meta.url));
const hasDuck = spawnSync('python3', ['-c', 'import duckdb'], { stdio: 'ignore' }).status === 0;
const H = 3600e3, iso = t => new Date(t).toISOString();
const run = (...args) => JSON.parse(execFileSync('python3', [PY, '--json', ...args], { encoding: 'utf8', maxBuffer: 64e6 }));

function world(t) {   // smooth daily cycle → every day at the same hour looks the same (twins)
  const d = (t / H % 24) / 24 * 2 * Math.PI;
  const hs = 0.6 + 0.3 * Math.sin(d), wind = 10 + 6 * Math.cos(d), tide = 0.5 + 0.5 * Math.sin(d * 2);
  return { hs, tp: 8 + 2 * Math.cos(d), dir: 120, wind, windFrom: 270, tide, rising: Math.cos(d * 2) > 0, daylight: (t / H % 24) >= 12 && (t / H % 24) < 22 };
}
function hourRow(t, lead) {
  const w = world(t), skim = Math.round((2 + 6 * (w.hs - 0.3)) * 10) / 10;
  const v = { t: iso(t), skim, skimLabel: skim >= 6.5 ? 'GOOD' : 'FAIR', body: skim - 1, surf: skim - 2, best: 'skim', conf: 'medium', confValue: 0.6, approachHsM: w.hs, approachKind: 'swell',
    hsFt: w.hs * 3.28084, modelFt: w.hs * 3.28084 * 1.3, hybridFt: w.hs * 3.28084 * 1.1, correctedFt: w.hs * 3.28084 * 1.1, surfFt: 1 + lead * 0, tp: w.tp, te: w.tp * 0.85, dirFrom: w.dir,
    waveMode: 'hybrid', tideNorm: w.tide, tideRising: w.rising, windMph: w.wind, windFrom: w.windFrom, windSource: lead < 1 ? 'obs' : 'nws', daylight: w.daylight };
  return FORECAST_COLUMNS.map(c => v[c] ?? null);
}
function makeArchive() {
  const dir = mkdtempSync(join(tmpdir(), 'pv-arch-'));
  const end = Math.floor(Date.now() / H) * H - H, start = end - 239 * H;
  const skip = start + 100 * H, partial = start + 50 * H, excluded = start + 60 * H;
  for (let t = start; t <= end; t += H) {
    if (t === skip) continue;
    const id = iso(t).slice(0, 13), now = t + 7 * 60e3, w = world(t);
    const versions = { archive: 'archive-3', skim: '2.3.0', sports: '1.3.0', waves: '2.1.0', config: 'x' };
    const tables = {
      collections: [{ id, started_at: iso(now), finished_at: iso(now + 20e3), status: t === partial ? 'partial' : 'ok', steps: t === partial ? { nwps: { ok: false, error: 'no NWPS run found on NOMADS' }, coops: { ok: true, rows: 10 } } : { coops: { ok: true, rows: 10 } }, app_version: versions }],
      // this hour's two buoy records + the previous hour's again (cursor loss) → must de-duplicate
      buoy_bulk: [t - 34 * 60e3, t - 4 * 60e3, t - H - 34 * 60e3].map(x => ({ station: '44084', t: iso(x), retrieved_at: iso(now), row: { WVHT: String(world(x).hs.toFixed(2)), DPD: '9', MWD: '120' }, line: 'raw' })),
      coops_obs: ['8557380', '8570283'].map(st => ({ station: st, product: 'wind', t: iso(t), retrieved_at: iso(now), value: { t: iso(t).slice(0, 16).replace('T', ' '), s: String((w.wind / 1.15078 + 1).toFixed(2)), d: '270', g: '20' } })),
      forecasts: ['bethany', 'dewey'].map(spot => {
        const rows = [hourRow(now, 0)]; for (let k = 1; k <= 24; k++) rows.push(hourRow(t + k * H, k));
        rows[0][0] = iso(now);
        return { spot_id: spot, issued_at: iso(t), computed_at: iso(now), retrieved_at: iso(now), versions, inputs: {}, hours: JSON.stringify({ columns: FORECAST_COLUMNS, rows }), sha256: 'x' };
      }),
    };
    const p = join(dir, 'v1', 'hourly', id.slice(0, 4), id.slice(5, 7), id.slice(8, 10)); mkdirSync(p, { recursive: true });
    writeFileSync(join(p, `${id}.ndjson.gz`), encodeBundle({ hour: id, archive: 'archive-3', collectedAt: iso(now), status: tables.collections[0].status }, tables).body);
  }
  mkdirSync(join(dir, 'v1', 'corrections'), { recursive: true });
  writeFileSync(join(dir, 'v1', 'corrections', 'c1.json'), JSON.stringify({ action: 'exclude-bundle', hour: iso(excluded).slice(0, 13), reason: 'test: collector bug', by: 'jeff', at: iso(Date.now()) }));
  const jt = end - 30 * H;   // a journal session; its forecast "now" row is known
  mkdirSync(join(dir, 'v1', 'journal', '2026', '12'), { recursive: true });
  writeFileSync(join(dir, 'v1', 'journal', '2026', '12', 's1.json'), JSON.stringify({ kind: 'session', record: { id: 's1', kind: 'session', spotId: 'bethany', start: iso(jt + 20 * 60e3), end: iso(jt + 80 * 60e3), sport: 'skim', rating: 7, biggestFt: 2 } }));
  writeFileSync(join(dir, 'v1', 'journal', '2026', '12', 's0.json'), JSON.stringify({ kind: 'session', record: { id: 's0', kind: 'session', spotId: 'bethany', start: iso(jt), sport: 'skim', rating: 1 } }));
  writeFileSync(join(dir, 'v1', 'journal', '2026', '12', 's0b.json'), JSON.stringify({ kind: 'session', record: { id: 's0b', kind: 'session', spotId: 'bethany', start: iso(jt), sport: 'skim', rating: 2, supersedes: 's0' } }));
  return { dir, start, end, skip, partial, excluded, jt };
}

test('DuckDB analysis: build de-duplicates and applies corrections; health finds the gap; verify, similar, seasonal and journal give the planted answers', { skip: !hasDuck && 'python3 + duckdb not installed' }, () => {
  const A = makeArchive();
  const b = run('build', A.dir).build.rows;
  assert.equal(b.collections, 238, '240 hours − 1 missing − 1 excluded by correction');
  assert.equal(b.forecasts, 476);
  assert.ok(b.buoy_bulk <= 2 * 240 + 1 && b.buoy_bulk >= 2 * 238, 'duplicates removed (each record once)');
  assert.equal(b.forecast_hours, 476 * 25);
  assert.equal(b.journal, 2, 'superseded entry dropped');

  const h = run('health', A.dir);
  assert.deepEqual(h.missing.map(x => x.missing_hour).sort(), [iso(A.excluded).slice(0, 13), iso(A.skip).slice(0, 13)].sort(), 'the skipped hour and the excluded one are reported missing');
  assert.ok(h.missedVsRecovered.every(x => x.forecast_snapshot === 'missed — not recoverable'), 'missed forecast snapshots are never presented as recovered');
  const skipRow = h.missedVsRecovered.find(x => x.hour === iso(A.skip).slice(0, 13));
  assert.ok(skipRow.buoy_records_recovered >= 1, 'buoy records from the missed hour arrived with the next run');
  assert.ok(h.recovered.find(x => x.tbl === 'buoy_bulk'));
  assert.equal(h.failedSteps[0].step, 'nwps');
  assert.ok(h.growth.projectedGBPerYear > 0 && h.summary.level === 'ok');

  const v = run('verify', A.dir);
  const w0 = v.waves.find(r => r.lead.trim().startsWith('0-'));
  assert.ok(Math.abs(w0.hybrid_bias - 1.1) < 0.03, `hybrid bias planted at ×1.10, got ${w0.hybrid_bias}`);
  assert.ok(Math.abs(w0.model_x - 1.3) < 0.04);
  const wind = v.wind.find(r => r.lead.trim().startsWith('1-'));
  assert.ok(Math.abs(wind.speed_bias_mph + 1.15) < 0.05, 'forecast 1 kt (1.15 mph) below the station, planted');

  const target = iso(A.end - 2 * H).slice(0, 13);
  const s = run('similar', A.dir, '--spot', 'bethany', '--at', target, '--k', '5');
  assert.equal(s.similar.length, 5);
  assert.ok(s.similar[0].distance < 0.05, 'a same-hour twin from an earlier day is nearest');
  assert.equal(new Date(s.similar[0].t).getUTCHours(), new Date(s.target[0].t).getUTCHours());
  assert.ok(s.similar.every(x => Math.abs(Date.parse(x.t) - Date.parse(s.target[0].t)) > 48 * H), 'the target\'s own days are excluded');

  const se = run('seasonal', A.dir);
  assert.ok(se.skim.length >= 1 && se.skim.every(r => r.share_good >= 0 && r.share_good <= 1 && r.daylight_hours > 0));

  const j = run('journal', A.dir);
  assert.equal(j.entries.length, 2);
  const s1 = j.entries.find(e => e.rating === 7);
  assert.ok(s1.forecast != null, 'the session is matched to what the app showed at that time');
  assert.equal(j.heightFactorEvidence.n, 1);
  assert.match(j.heightFactorEvidence.note, /provisional/);
});

const hasMoto = spawnSync('python3', ['-c', 'import duckdb, boto3, moto'], { stdio: 'ignore' }).status === 0;
test('backups: incremental checksum-verified sync, damage detection and repair, second copy, restore and compare (mock S3)', { skip: !hasMoto && 'python3 + duckdb + boto3 + moto not installed' }, () => {
  const r = spawnSync('python3', [fileURLToPath(new URL('./archive_backup_test.py', import.meta.url))], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /backup tests: ok/);
});
