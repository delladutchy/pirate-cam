// 2026-12-04 release stop: `node archive/tools/replay-inputs.mjs …` printed NOTHING and exited 0 when the
// checkout path had a space ("~/Desktop/Pirate View/pirate-cam"): the main-module guard compared the
// percent-encoded import.meta.url with the raw argv path. These tests run the real CLIs from a copy whose
// path contains a space, and through a symlink, and fail if any CLI silently does nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, cpSync, copyFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIS = ['archive/tools/replay-inputs.mjs', 'archive/tools/evaluate.mjs', 'archive/tools/journal.mjs', 'archive/tools/replay-observations.mjs',
  'archive/tools/validate-stability.mjs', 'archive/postgres/export.mjs', 'archive/postgres/import-observations.mjs', 'archive/postgres/restore.mjs'];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SUPABASE_|DATABASE_URL)/.test(k)));
const run = (repo, cli, args = [], cwd = repo) => spawnSync(process.execPath, [join(repo, cli), ...args], { cwd, env, encoding: 'utf8', timeout: 60000 });

// a copy of the app at ".../Pirate View/pirate-cam", plus a symlink to it at ".../link with space"
const base = mkdtempSync(join(tmpdir(), 'pv-cli-')), spaced = join(base, 'Pirate View', 'pirate-cam');
mkdirSync(spaced, { recursive: true });
for (const d of ['api', 'js', 'archive']) cpSync(join(ROOT, d), join(spaced, d), { recursive: true });
copyFileSync(join(ROOT, 'package.json'), join(spaced, 'package.json'));
const linked = join(base, 'link with space');
symlinkSync(spaced, linked, 'dir');
// archived fixture hours, in a directory whose path has a space too
const arch = join(base, 'archive check'), d = join(arch, 'v1', 'hourly', '2026', '11', '30');
mkdirSync(d, { recursive: true });
for (const h of ['22', '23']) copyFileSync(new URL(`./fixtures/archive/2026-11-30T${h}.ndjson.gz`, import.meta.url), join(d, `2026-11-30T${h}.ndjson.gz`));

test('every archive CLI runs when its path contains a space or a symlink (no silent exit 0)', () => {
  for (const repo of [spaced, linked]) for (const cli of CLIS) {
    const r = run(repo, cli);   // no arguments / no credentials → each CLI must say so and fail
    assert.notEqual(r.status, 0, `${cli} via ${repo}: exited 0 without arguments — its CLI did not run`);
    assert.ok(r.stderr.trim().length > 0, `${cli} via ${repo}: printed nothing`);
  }
});

test('replay-inputs CLI from a spaced path prints the replay (as issued and current) — the release-gate command', () => {
  for (const repo of [spaced, linked]) {
    const issued = run(repo, 'archive/tools/replay-inputs.mjs', [arch, '2026-11-30T23']);
    assert.equal(issued.status, 0, issued.stderr);
    const a = JSON.parse(issued.stdout);
    assert.equal(a.mode, 'as-issued'); assert.equal(a.hour, '2026-11-30T23'); assert.equal(a.spots.length, 5);
    const cur = run(repo, 'archive/tools/replay-inputs.mjs', [arch, '2026-11-30T23', 'current'], base);   // other cwd too
    assert.equal(cur.status, 0, cur.stderr);
    const c = JSON.parse(cur.stdout);
    assert.equal(c.mode, 'current'); assert.equal(c.spots.length, 5);
  }
});
