// Leakage-free hindcast of the near-term correction (16 archived NWPS runs, 99 hourly buoy spectra,
// observed Lewes wind, 2026-11-25 → 11-29 incl. the Nov 26 nor'easter). See tests/lib/hindcast.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadArchive, hindcast, summarize } from './lib/hindcast.mjs';

const A = loadArchive();

test('archive is complete enough to evaluate', () => {
  assert.equal(A.runs.length, 16);
  assert.ok(A.records.length >= 95);
  assert.ok(A.runs.every(r => r.posted > Date.parse(r.json.runTime) + 3.5 * 3600e3), 'issue time is the posting time, hours after the cycle');
});

test('no input newer than the issue time is ever used', () => {
  for (const latencyMin of [20, 90]) {
    const { audit } = hindcast(A, { latencyMin });
    assert.ok(audit.length > 80);
    for (const a of audit) {
      assert.ok(a.runPosted <= a.T, 'model run posted after issue');
      if (a.newestRecord != null) assert.ok(a.newestRecord + latencyMin * 60e3 <= a.T, 'buoy record not yet available');
      if (a.newestPair != null) assert.ok(a.newestPair <= a.T - latencyMin * 60e3, 'pair from an unavailable record');
    }
  }
});

test('poisoning everything after the issue time changes no forecast', () => {
  const T = Date.parse('2026-11-26T09:00:00Z'), latencyMin = 20;
  const base = hindcast(A, { latencyMin, from: T, to: T + 30 * 3600e3 }).rows.filter(r => r.T === T);
  const cut = T - latencyMin * 60e3;
  const poisoned = {
    runs: A.runs.map(r => (r.posted > T ? { ...r, json: { ...r.json, points: { bethany: { ...r.json.points.bethany, hs: r.json.points.bethany.hs.map(x => x * 5), hsw: r.json.points.bethany.hsw.map(x => x * 5) } } } } : r)),
    wind: A.wind.map(w => (w.tm > cut ? { ...w, mph: 60, fromDeg: (w.fromDeg + 180) % 360 } : w)),
    records: A.records.map(r => (r.tm > cut ? { ...r, partitions: r.partitions.map(p => ({ ...p, hm0: p.hm0 * 3 })), total: { ...r.total, hm0: r.total.hm0 * 3 } } : r)),
  };
  const after = hindcast(poisoned, { latencyMin, from: T, to: T + 30 * 3600e3 }).rows.filter(r => r.T === T);
  assert.ok(base.length >= 20);
  assert.deepEqual(after.map(r => [r.lead, r.facT, r.facS, r.modelFt]), base.map(r => [r.lead, r.facT, r.facS, r.modelFt]));
});

test('hybrid (production mode) never degrades the raw or corrected model; keeps baselines', () => {
  const rows = hindcast(A, { latencyMin: 20, offsetMin: 30, minLeadH: 0.25 }).rows;
  for (const flt of [() => true, r => r.T >= Date.parse('2026-11-27T00:00Z')]) {          // all, and the later holdout days
    const s = summarize(rows, undefined, flt);
    for (const b of s) {
      if (!b.rawT) continue;
      assert.ok(b.corT.mae <= b.rawT.mae * 1.01, `hybrid vs raw, total ${b.lead}`);
      assert.ok(b.corT.mae <= b.cbT.mae * 1.01, `hybrid vs corrected, total ${b.lead}`);
      if (b.rawS && b.corS) assert.ok(b.corS.mae <= b.rawS.mae * 1.02, `hybrid vs raw, approach ${b.lead}`);
    }
    assert.ok(s[0].corT.mae < s[0].cbT.mae * 0.97, 'expected a clear gain over the corrected forecast at 0–1 h');
    assert.ok(s[4].corT.mae < s[4].perT.mae, 'must not degrade into pure persistence at 12–24 h');
  }
});

test('calibration helper refuses training data that reaches past the test origin', async () => {
  const { assertNoLeak, rollingOrigin } = await import('./lib/calibrate.mjs');
  const o = Date.parse('2026-11-27T00:00Z');
  assert.throws(() => assertNoLeak([{ T: o - 3600e3, tm: o + 3600e3 }], o), /leak/, 'a forecast issued before but verified after the origin is a leak');
  const rows = hindcast(A, { offsetMin: 30, minLeadH: 0.25 }).rows;
  const { picks, out } = rollingOrigin(rows, { grid: [{ k: 1 }, { k: 0.9 }], predict: c => r => r.modelFt / 3.28084 * c.k, err: (r, f) => Math.abs(Math.log(f / r.truthT)), origins: ['2026-11-26', '2026-11-27', '2026-11-28'].map(d => Date.parse(d + 'T00:00Z')) });
  assert.equal(picks.length, 3); assert.ok(out.length > 500);
  assert.ok(picks.every(p => p.trainRows > 0));
});
