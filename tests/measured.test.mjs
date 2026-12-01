// Measured sea state (NDBC 44084 directional spectra) and the near-term model correction.
// Real records: tests/fixtures/ndbc/44084.{data_spec,swdir,swdir2,swr1,swr2}.2026-11-29T0103Z.txt
// (last 30 hourly spectra); NWPS Bethany-node runs 00/06/12Z from NOMADS (tests/fixtures/nwps/).
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spectraFromFiles, partitionSpectrum, bandStats, parseSpecFile } from '../api/buoy.js';
import { classifyPartitions, seaState } from '../js/engine/spectrum.js';
import { buildCorrection, applyCorrection } from '../js/engine/correction.js';
import { wrapRun } from '../js/data/nwps.js';
import { CORRECTION_CALIBRATION } from '../js/config/calibration.js';

const fx = k => readFileSync(new URL(`./fixtures/ndbc/44084.${k}.2026-11-29T0103Z.txt`, import.meta.url), 'utf8');
const texts = Object.fromEntries(['data_spec', 'swdir', 'swdir2', 'swr1', 'swr2'].map(k => [k, fx(k)]));
const specs = spectraFromFiles(texts, 30);
const records = specs.map(s => ({ t: new Date(s.t).toISOString(), ...partitionSpectrum(s.bands) }));
const RUNS = JSON.parse(readFileSync(new URL('./fixtures/nwps/bethany-node-runs-2026112800-12.json', import.meta.url), 'utf8'));
const run12 = wrapRun({ run: '2026112812', runTime: RUNS['2026112812'].refTime, maxFh: 30, points: { bethany: RUNS['2026112812'] } }, { now: Date.parse('2026-11-28T17:00Z') });
const NODE = { id: 'bethany', lat: 38.536, lon: -75.0423 };
const W = { mph: 12, fromDeg: 270, source: 'fcst' }, windAt = () => W;

test('spectra: 64 bands, hourly, newest first; NDBC separation frequency 9.999 = missing', () => {
  assert.equal(specs.length, 30); assert.equal(specs[0].bands.length, 64);
  assert.ok(specs.every((s, i) => i === 0 || s.t < specs[i - 1].t));
  assert.equal(specs[0].sepFreq, null, '9.999 is not a frequency');
  assert.equal(new Date(specs[0].t).toISOString(), '2026-11-29T00:00:00.000Z');
  const S = parseSpecFile(texts.data_spec, true); assert.equal(S.size, 30);
});

test('partitioning conserves energy and keeps each system\'s height, periods, direction and share', () => {
  for (const r of records) {
    const sumE = r.partitions.reduce((a, p) => a + (p.hm0 / 4) ** 2, 0);
    assert.ok(Math.abs(4 * Math.sqrt(sumE) - r.total.hm0) < 0.03, `${r.t}: ${4 * Math.sqrt(sumE)} vs ${r.total.hm0}`);
    assert.ok(Math.abs(r.partitions.reduce((a, p) => a + p.energyShare, 0) - 1) < 0.01);
    for (const p of r.partitions) assert.ok(p.hm0 >= 0.05 && p.tp > 0 && p.te > 0 && p.dir >= 0 && p.dir < 360 && p.spread >= 0);
  }
  // 2026-11-28 20:00Z: Hm0 0.50 m, peak 10.5 s from ~100° (also read by hand from the raw spectrum)
  const r20 = records.find(r => r.t === '2026-11-28T20:00:00.000Z');
  assert.ok(Math.abs(r20.total.hm0 - 0.5) < 0.02 && Math.abs(r20.total.tp - 10.5) < 0.6, JSON.stringify(r20.total));
});

test('band statistics: Hm0 = 4√m0, energy period Te = m-1/m0, mean direction is the energy-weighted first moment', () => {
  const bands = [{ f: 0.1, df: 0.01, e: 1, a1: 90, r1: 1 }, { f: 0.2, df: 0.01, e: 1, a1: 180, r1: 1 }];
  const s = bandStats(bands);
  assert.ok(Math.abs(s.hm0 - 4 * Math.sqrt(0.02)) < 1e-9);
  assert.ok(Math.abs(s.te - (0.01 / 0.1 + 0.01 / 0.2) / 0.02) < 1e-9);
  assert.ok(Math.abs(s.dir - 135) < 1e-6, s.dir);
});

test('wind sea vs swell by wave age; no wind → unknown, never guessed', () => {
  const parts = [{ hm0: 0.3, tp: 5.5, dir: 270, energyShare: 0.3 }, { hm0: 0.5, tp: 10, dir: 100, energyShare: 0.7 }];
  const onshoreWind = classifyPartitions(parts, { mph: 20, fromDeg: 270 });
  assert.deepEqual(onshoreWind.map(p => p.kind), ['wind-sea', 'swell']);
  assert.deepEqual(classifyPartitions(parts, { mph: 20, fromDeg: 90 }).map(p => p.kind), ['swell', 'swell'], 'waves running against the wind are not its sea');
  assert.deepEqual(classifyPartitions(parts, null).map(p => p.kind), ['unknown', 'unknown']);
  // below minSwellPeriodS (5 s) a system is local sea whatever the wind (or without wind)
  const short = [{ hm0: 0.38, tp: 3, dir: 16, energyShare: 0.3 }];
  assert.deepEqual(classifyPartitions(short, { mph: 5, fromDeg: 200 }).map(p => p.kind), ['wind-sea']);
  assert.deepEqual(classifyPartitions(short, null).map(p => p.kind), ['wind-sea']);
  const st = seaState({ t: '2026-11-28T20:00Z', total: { hm0: 0.58 }, partitions: parts }, { mph: 20, fromDeg: 270 }, 100);
  assert.ok(Math.abs(st.windSeaHm0 - 0.3) < 1e-9 && Math.abs(st.swellHm0 - 0.5) < 1e-9 && st.onshoreSwellHm0 === st.swellHm0 && st.classified);
});

test('correction: measured vs model at the node beside the buoy; shrunk, capped, never for earlier hours', () => {
  const now = Date.parse('2026-11-28T16:30Z');
  const c = buildCorrection({ records, nwps: run12, nodes: [NODE], windAt, now, facing: 100 });
  assert.equal(c.status, 'ok'); assert.equal(c.node.id, 'bethany'); assert.ok(c.node.d < 0.3);
  assert.ok(c.pairs.length >= 2 && c.pairs.every(p => p.t >= new Date('2026-11-28T12:00Z') && p.t.getTime() <= now), 'only hours the run covers, up to now');
  assert.ok(c.total.log < 0 && Math.abs(c.total.log) <= Math.log(CORRECTION_CALIBRATION.maxFactor) + 1e-12, 'model above the buoy today → a downward factor, limited');
  assert.ok(Math.abs(c.total.log) < Math.abs(c.total.raw), 'shrunk toward no correction');
  const f = h => c.factorsFor(NODE, new Date(now + h * 3600e3));
  assert.equal(f(-2).weight, 0, 'never applied to earlier hours');
  assert.ok(f(0).weight > f(3).weight && f(3).weight > f(12).weight && f(25).weight === 0, 'fades with lead time; nothing past 24 h');
  const far = { id: 'x', lat: 38.69, lon: -75.065 };
  assert.ok(c.factorsFor(far, new Date(now)).weight < 0.4 * f(0).weight, 'Dewey-distance nodes get much less');
  const w = run12.at('bethany', new Date(now));
  const a = applyCorrection(w, f(0));
  assert.ok(a.ft < w.ft && a.modelFt === w.ft && a.correction.weight > 0, 'originals kept');
  assert.ok(!(a.swellFt > a.ft), 'swell never above total');
});

test('correction refuses: stale buoy, too few pairs, no node near the buoy, disagreeing pairs', () => {
  const now = Date.parse('2026-11-28T16:30Z');
  const stale = buildCorrection({ records, nwps: run12, nodes: [NODE], windAt, now: Date.parse('2026-11-29T07:00Z'), facing: 100 });
  assert.equal(stale.status, 'none', 'no spectra in the last 6 h');
  const old = buildCorrection({ records, nwps: run12, nodes: [NODE], windAt, now: Date.parse('2026-11-29T05:00Z'), facing: 100 });
  assert.equal(old.factorsFor(NODE, new Date('2026-11-29T05:00Z')).weight, 0, 'last record 5 h old → no weight');
  const fresh3 = buildCorrection({ records: records.filter(r => r.t <= '2026-11-28T13:00:00.000Z'), nwps: run12, nodes: [NODE], windAt, now: Date.parse('2026-11-28T16:10Z'), facing: 100 });
  assert.equal(fresh3.status === 'ok' ? fresh3.factorsFor(NODE, new Date('2026-11-28T16:10Z')).weight : 0, 0, 'last record 3 h old → no weight');
  assert.equal(buildCorrection({ records: records.slice(0, 1), nwps: run12, nodes: [NODE], windAt, now: Date.parse('2026-11-29T00:30Z'), facing: 100 }).status, 'none');
  assert.equal(buildCorrection({ records, nwps: run12, nodes: [{ id: 'dewey', lat: 38.689, lon: -75.0654 }], windAt, now, facing: 100 }).status, 'none', 'model node must be beside the buoy');
  const k = i => [3, 0.33, 1][i % 3], noisy = records.map((r, i) => ({ ...r, total: { ...r.total, hm0: r.total.hm0 * k(i) }, partitions: r.partitions.map(p => ({ ...p, hm0: p.hm0 * k(i) })) }));
  assert.equal(buildCorrection({ records: noisy, nwps: run12, nodes: [NODE], windAt, now, facing: 100 }).status, 'none', 'pairs disagree → no correction');
});

test('hindcast (2026-11-28 00/06/12Z runs, issued 4.5 h after the cycle): corrected total height is closer to the buoy at every lead', () => {
  const err = { raw: [[], [], []], cor: [[], [], []] };
  for (const run of ['2026112800', '2026112806', '2026112812']) {
    const r = RUNS[run], nw = wrapRun({ run, runTime: r.refTime, maxFh: 30, points: { bethany: r } }, { now: 0 });
    const issue = Date.parse(r.refTime) + 4.5 * 3600e3;
    const c = buildCorrection({ records, nwps: nw, nodes: [NODE], windAt, now: issue, facing: 100 });
    for (const rec of records) {
      const t = Date.parse(rec.t), lead = (t - issue) / 3600e3; if (lead <= 0 || lead > 24) continue;
      const m = nw.at('bethany', new Date(t)); if (!m) continue;
      const mc = applyCorrection(m, c.factorsFor(NODE, new Date(t))), k = lead <= 3 ? 0 : lead <= 12 ? 1 : 2;
      err.raw[k].push(Math.abs(Math.log(m.ft / 3.28084 / rec.total.hm0))); err.cor[k].push(Math.abs(Math.log(mc.ft / 3.28084 / rec.total.hm0)));
    }
  }
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  for (let k = 0; k < 3; k++) assert.ok(err.raw[k].length && mean(err.cor[k]) <= mean(err.raw[k]) + 1e-9, `lead bucket ${k}: ${mean(err.raw[k])} → ${mean(err.cor[k])}`);
});

// ---- final validation pass: confidence split, shorebreak access, period composition ----
import { confidenceFor } from '../js/engine/confidence.js';
import { seaState as seaState2 } from '../js/engine/spectrum.js';

test('environment and riding confidence are separate; unverified access limits a Good skim rating', () => {
  const now = Date.parse('2026-11-28T20:00Z');
  const s = { t: new Date(now + 3600e3), score: 7.2, range: [6.8, 7.6], waves: { approachKind: 'swell', split: true, approachHsM: 0.5, powerKW: 1.1, periodS: 10 } };
  const fresh = confidenceFor('skim', s, { now, storm: { status: 'ok', index: 0.1 }, obs: null, buoyGap: 0.05 });
  assert.equal(fresh.environment.level, 'high', 'good measurements → high data confidence');
  assert.equal(fresh.access, 'unverified');
  assert.ok(fresh.riding.value <= 0.79 && fresh.riding.level === 'medium');
  assert.ok(fresh.riding.factors.some(f => /access unverified/.test(f)));
  assert.equal(fresh.level, 'medium');
  const post = confidenceFor('skim', s, { now, storm: { status: 'ok', index: 0.8 }, obs: null, buoyGap: 0.05 });
  assert.equal(post.riding.level, 'low', 'after an erosive storm a Good rating with no beach observation is low confidence');
  assert.equal(post.environment.level, 'high');
  const seen = confidenceFor('skim', s, { now, storm: { status: 'ok', index: 0.1 }, obs: { reachable: true, sand_state: 'normal', weight: 1 }, buoyGap: 0.05 });
  assert.equal(seen.access, 'reachable-observed');
  assert.equal(seen.riding.level, 'high');
  // the score itself is never changed by confidence
  assert.equal(s.score, 7.2);
  // a Fair rating is not flagged for access (no favourable claim to qualify)
  const fair = confidenceFor('skim', { ...s, score: 5.0 }, { now, storm: { status: 'ok', index: 0.1 }, obs: null, buoyGap: 0.05 });
  assert.ok(!fair.riding.factors.some(f => /access unverified/.test(f)));
});

test('onshore non-wind-sea energy is split at 8 s and conserves energy', async () => {
  const { readFileSync } = await import('fs');
  const { spectraFromFiles, partitionSpectrum } = await import('../api/buoy.js');
  const dir = new URL('./fixtures/ndbc/spectra-2026-11-25_29/', import.meta.url);
  const texts = Object.fromEntries(['data_spec', 'swdir', 'swdir2', 'swr1', 'swr2'].map(k => [k, readFileSync(new URL('44084.' + k, dir), 'utf8')]));
  const rec = spectraFromFiles(texts, 400).find(r => new Date(r.t).toISOString() === '2026-11-28T20:00:00.000Z');
  const p = partitionSpectrum(rec.bands);
  assert.ok(p.partitions.every(x => x.longShare >= 0 && x.longShare <= 1));
  const st = seaState2({ ...rec, ...p }, { mph: 13.8, fromDeg: 267, source: 'obs' }, 100);
  const sum = Math.hypot(st.onshoreLongHm0, st.onshoreShortHm0);
  assert.ok(Math.abs(sum - st.onshoreSwellHm0) < 0.01, 'long² + short² = onshore²');
  // Nov 28 20Z: offshore WNW wind → nothing forced by the wind; the 3.7–4 s systems are local sea by
  // period; the beach-bound remainder is not all long-period groundswell either
  assert.ok(st.partitions.filter(p => p.kind === 'wind-sea').every(p => p.tp < 5), 'only short-period systems are local sea');
  assert.ok(st.onshoreShortHm0 > 0.15 && st.onshoreLongHm0 > 0.3, `long ${st.onshoreLongHm0} short ${st.onshoreShortHm0}`);
});

test('NDBC files are read by byte range; a cut last line is dropped; results match the full files', async () => {
  const { readFileSync } = await import('fs');
  const { fetchHead, default: handler, spectraFromFiles } = await import('../api/buoy.js');
  const dir = new URL('./fixtures/ndbc/', import.meta.url);
  const full = Object.fromEntries(['data_spec', 'swdir', 'swdir2', 'swr1', 'swr2'].map(k => [k, readFileSync(new URL(`44084.${k}.2026-11-29T0103Z.txt`, dir), 'utf8')]));
  const seen = [];
  const fake = async (url, opt) => {
    const ext = url.split('44084.')[1], body = full[ext]; seen.push(opt.headers.Range);
    const m = /bytes=0-(\d+)/.exec(opt.headers.Range || '');
    const cut = m ? body.slice(0, +m[1] + 1) : body;
    return { ok: true, status: m && cut.length < body.length ? 206 : 200, text: async () => cut };
  };
  const t = await fetchHead('https://x/44084.data_spec', 5000, 1000, fake);
  assert.ok(t.endsWith('\n') && t.length <= 5000, 'partial line dropped');
  assert.ok(t.split('\n').filter(l => l && !l.startsWith('#')).every(l => (l.match(/\(/g) || []).length === 64 || (l.match(/\(/g) || []).length > 40));
  // handler with ranged reads == parsing the whole files
  const orig = globalThis.fetch; globalThis.fetch = fake;
  try {
    let out; const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { out = b; return this; } };
    await handler({ query: { station: '44084', spectra: '12' } }, res);
    assert.equal(res.code, 200);
    assert.ok(seen.every(r => /^bytes=0-\d+$/.test(r)), 'every spectra request is ranged');
    const ref = spectraFromFiles(full, 12);
    assert.equal(out.records.length, ref.length);
    assert.deepEqual(out.records.map(r => r.t), ref.map(r => new Date(r.t).toISOString()));
  } finally { globalThis.fetch = orig; }
  // failures stay failures
  await assert.rejects(fetchHead('https://x/y', 100, 1000, async () => ({ ok: false, status: 503, text: async () => '' })));
  await assert.rejects(fetchHead('https://x/y', 100, 20, (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted'))))));
});

test('energy period: measured when a fresh spectrum exists, else a labelled regime-dependent approximation', async () => {
  const { toBreaking } = await import('../js/engine/surf.js');
  const base = { ft: 2 * 3.28084, periodS: 10, fromDeg: 110, source: 'model' };
  const swellDom = toBreaking({ ...base, swellFt: 1.6 * 3.28084 }, null, 100);          // share 0.64
  assert.equal(swellDom.teApprox, 'approx. 0.8·Tp'); assert.ok(Math.abs(swellDom.te - 8) < 1e-9);
  const seaDom = toBreaking({ ...base, swellFt: 0.5 * 3.28084 }, null, 100);             // share 0.06
  assert.equal(seaDom.teApprox, 'approx. 0.9·Tp');
  const meas = toBreaking({ ...base, swellFt: 1.6 * 3.28084, teMeasured: { log: Math.log(0.75), weight: 1 } }, null, 100);
  assert.equal(meas.teApprox, 'measured (buoy spectrum)'); assert.ok(Math.abs(meas.te - 7.5) < 1e-9);
  const half = toBreaking({ ...base, swellFt: 1.6 * 3.28084, teMeasured: { log: Math.log(0.75), weight: 0.5 } }, null, 100);
  assert.ok(half.te > 7.5 && half.te < 8 && /blend/.test(half.teApprox), 'continuous between measured and approximated');
  assert.ok(meas.powerKW < swellDom.powerKW, 'power follows Te');
});

test('experimental single energy curve: energy counted once, threshold kept, no cliff; production unchanged', async () => {
  const { skimScore } = await import('../js/engine/skim/engine.js');
  const { getSkimConfig } = await import('../js/config/calibration.js');
  const { spotById } = await import('../js/config/spots.js');
  const { toBreaking } = await import('../js/engine/surf.js');
  const sp = spotById('bethany');
  const run = (sw, model, T = 10) => skimScore({ t: new Date('2026-11-28T20:00Z'), waves: toBreaking({ ft: sw * 1.05 * 3.28084, swellFt: sw * 3.28084, periodS: T, fromDeg: 115, source: 'model' }, null, 100),
    tide: { height: 1.9, rising: true }, tideNorm: 0.45, anomalyFt: 0, wind: { mph: 12, fromDeg: 280, gustMph: 17 }, pop: 0, thunder: 0 }, { spot: sp, cfg: getSkimConfig('bethany', { energyModel: model }) });
  const { feature } = await import('../js/config/features.js');
  assert.equal(feature('skimSingleEnergy'), false, 'production default: experimental curve off'); assert.equal(getSkimConfig('bethany').energyModel, null, 'the flag decides');
  const s = run(0.4, 'single');
  assert.ok(!s.detail.steps.some(x => /small-wave ceiling/.test(x.step)) && s.detail.energyModel === 'single');
  let prev = null, maxJump = 0;
  for (let sw = 0.05; sw <= 2.5; sw *= 1.05) { const v = run(sw, 'single').score; if (prev == null) { prev = v; continue; } maxJump = Math.max(maxJump, v - prev); assert.ok(v >= prev - 0.05 || sw > 0.8, `monotone in the small-wave range at ${sw.toFixed(2)} m`); prev = v; }
  assert.ok(maxJump < 0.6, `no cliff: largest step per +5 % height ${maxJump}`);
  assert.ok(run(0.08, 'single').score < 2, 'flat stays Poor');
  const j = m => run(0.4, m).score - run(0.3, m).score;
  assert.ok(j('single') < j('core+cap') * 0.6, `0.3→0.4 m: single ${j('single')} vs current ${j('core+cap')}`);
  assert.ok(j('single') > 0.4, 'genuine sensitivity kept');
});

test('experimental access: an interval/class (no probability), wider after a storm, outside the score', async () => {
  const { accessExperimental } = await import('../js/engine/access.js');
  const small = accessExperimental({ approachHsM: 0.3, etaM: 0.8, storm: { status: 'ok', index: 0.1 } });
  assert.equal(small.class, 'reachable-likely'); assert.equal(small.p, null); assert.equal(small.status, 'experimental-uncalibrated');
  const big = accessExperimental({ approachHsM: 2.0, etaM: 0.3, storm: { status: 'ok', index: 0.1 } });
  assert.equal(big.class, 'outer-bar-likely');
  const mid = accessExperimental({ approachHsM: 0.9, etaM: 0.6, storm: { status: 'ok', index: 0.1 } });
  const midPost = accessExperimental({ approachHsM: 0.9, etaM: 0.6, storm: { status: 'ok', index: 0.9 } });
  assert.equal(mid.class, 'uncertain');
  assert.ok(midPost.barDepthRangeM[1] > mid.barDepthRangeM[1] && midPost.postStorm);
});
