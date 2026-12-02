// Ocean Metrics analysis engines: directional spectrum reconstruction (MEM), long-period share,
// wave grouping (Kimura / Battjes & van Vledder), swell-system tracking and energy trend.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memDistribution, directionalSpectrum, longPeriodShare, i0e, kimuraRuns, groupCorrelation, waveGrouping } from '../js/engine/dirspec.js';
import { trackSystems, systemsAt, colorMeasured, linkCost } from '../js/engine/swelltrack.js';
import { energyTrend, sstTrend, steepness } from '../js/engine/oceanmetrics.js';

const D2R = Math.PI / 180, H = 3600e3;
// moments of a known direction distribution (cos^2s spreading about mean θ0) → the NDBC band fields
function bandFor(theta0, s, f = 0.1, e = 1) {
  let a1 = 0, b1 = 0, a2 = 0, b2 = 0, n = 0;
  for (let d = 0; d < 360; d += 0.5) { const w = Math.cos((((d - theta0) % 360 + 540) % 360 - 180) * D2R / 2) ** (2 * s); n += w; a1 += w * Math.cos(d * D2R); b1 += w * Math.sin(d * D2R); a2 += w * Math.cos(2 * d * D2R); b2 += w * Math.sin(2 * d * D2R); }
  a1 /= n; b1 /= n; a2 /= n; b2 /= n;
  return { f, df: 0.01, e, a1: (Math.atan2(b1, a1) / D2R + 360) % 360, r1: Math.hypot(a1, b1), a2: ((Math.atan2(b2, a2) / D2R / 2) + 360) % 180, r2: Math.hypot(a2, b2) };
}

test('direction reconstruction: one swell stays ONE peak at the measured direction; two swells stay two; moments reproduced', () => {
  const dirs = []; for (let d = 0; d < 360; d += 1) dirs.push(d);
  // distinct peaks: local maxima separated by a dip of at least 10 % (a flat top is one peak)
  const peaks = D => { const m = dirs.filter((_, k) => D[k] > D[(k + 359) % 360] && D[k] >= D[(k + 1) % 360] && D[k] > 0.05 * Math.max(...D));
    return m.filter((d, i) => { const e = m[(i + 1) % m.length]; if (m.length < 2) return true; let lo = Infinity; for (let k = d; k !== e; k = (k + 1) % 360) lo = Math.min(lo, D[k]); return lo < 0.9 * Math.min(D[d], D[e]); }); };
  for (const s of [1, 2, 4, 8, 16, 32]) assert.equal(peaks(memDistribution(bandFor(30, s), dirs)).length, 1, `cos2s s=${s}: no spurious second peak`);
  // two equal swells 100° apart at one frequency: the moments require two peaks
  const mix = (() => { let a1 = 0, b1 = 0, a2 = 0, b2 = 0, n = 0; for (let d = 0; d < 360; d += 0.5) { const w = [60, 160].reduce((a, c) => a + Math.cos((((d - c) % 360 + 540) % 360 - 180) * D2R / 2) ** 40, 0); n += w; a1 += w * Math.cos(d * D2R); b1 += w * Math.sin(d * D2R); a2 += w * Math.cos(2 * d * D2R); b2 += w * Math.sin(2 * d * D2R); } a1 /= n; b1 /= n; a2 /= n; b2 /= n; return { f: 0.1, df: 0.01, e: 1, a1: (Math.atan2(b1, a1) / D2R + 360) % 360, r1: Math.hypot(a1, b1), a2: ((Math.atan2(b2, a2) / D2R / 2) + 360) % 180, r2: Math.hypot(a2, b2) }; })();
  assert.equal(peaks(memDistribution(mix, dirs)).length, 2);
  const b8 = bandFor(200, 8), D8 = memDistribution(b8, dirs);
  const c1 = dirs.reduce((a, d, k) => a + D8[k] * Math.cos((d - b8.a1) * D2R), 0) * D2R;
  assert.ok(Math.abs(c1 - b8.r1) < 0.005, 'first moment reproduced');
  for (const th of [10, 120, 275]) {
    const D = memDistribution(bandFor(th, 8), dirs);
    const k = D.indexOf(Math.max(...D));
    assert.ok(Math.abs(((dirs[k] - th + 540) % 360) - 180) <= 2, `peak ${dirs[k]} vs ${th}`);
    const integral = D.reduce((a, v) => a + v, 0) * D2R;
    assert.ok(Math.abs(integral - 1) < 1e-6);
  }
  assert.equal(memDistribution({ f: 0.1, df: 0.01, e: 1, a1: NaN, r1: NaN }, dirs), null, 'missing moments → no invented directions');
});

test('directional spectrum: energy per frequency is conserved (only the direction split is reconstructed) and labelled', () => {
  const bands = [bandFor(120, 10, 0.1, 2), bandFor(30, 3, 0.2, 0.5)];
  const ds = directionalSpectrum(bands, { dirStep: 5 });
  assert.equal(ds.reconstructed, true); assert.match(ds.method, /maximum-entropy/);
  ds.S.forEach((row, i) => assert.ok(Math.abs(row.reduce((a, v) => a + v, 0) * 5 - bands[i].e) < 1e-6 * bands[i].e + 1e-9));
  assert.ok(Math.abs(ds.periods[0] - 10) < 1e-9);
});

test('long-period share uses the configurable threshold on every band', () => {
  const bands = [{ f: 0.08, df: 0.01, e: 3 }, { f: 0.11, df: 0.01, e: 1 }, { f: 0.2, df: 0.01, e: 1 }];   // 12.5 s, 9.1 s, 5 s
  assert.ok(Math.abs(longPeriodShare(bands, 8) - 0.8) < 1e-9);
  assert.ok(Math.abs(longPeriodShare(bands, 10) - 0.6) < 1e-9);
  assert.equal(longPeriodShare([], 8), null);
});

test('wave grouping: Bessel I0, independent waves (κ = 0) give the Rayleigh run lengths, narrow spectra give longer sets', () => {
  assert.ok(Math.abs(i0e(1) - 0.4657596) < 1e-5); assert.ok(Math.abs(i0e(5) - 0.1835408) < 1e-4);
  const k0 = kimuraRuns(0), p = Math.exp(-2);
  assert.ok(Math.abs(k0.p22 - p) < 0.003, `p22 ${k0.p22}`);
  assert.ok(Math.abs(k0.wavesPerSet - 1 / (1 - p)) < 0.01);
  assert.ok(Math.abs(k0.setIntervalWaves - (1 / (1 - p) + 1 / p)) < 0.1);
  const k5 = kimuraRuns(0.5), k8 = kimuraRuns(0.8);
  assert.ok(k8.wavesPerSet > k5.wavesPerSet && k5.wavesPerSet > k0.wavesPerSet, 'more correlated heights → more waves per set');
  // a narrow swell spectrum is more grouped than a broad wind sea
  const narrow = [0.095, 0.1, 0.105].map(f => ({ f, df: 0.005, e: f === 0.1 ? 4 : 1 }));
  const broad = []; for (let f = 0.1; f < 0.4; f += 0.01) broad.push({ f, df: 0.01, e: 1 });
  assert.ok(groupCorrelation(narrow).kappa > groupCorrelation(broad).kappa + 0.3);
  const g = waveGrouping(narrow);
  assert.ok(g.wavesPerSet > 1.5 && g.setIntervalS > g.setIntervalWaves * 5); assert.match(g.basis, /statistical/);
});

test('swell tracking: systems follow direction + period, not rank; crossing sizes keep identities; a new direction is a new system', () => {
  const t0 = Date.parse('2026-12-01T12:00Z');
  const hours = [];
  for (let k = 0; k < 10; k++) {
    const A = { hsM: 1.2 - 0.1 * k, periodS: 10 - 0.05 * k, fromDeg: 120, local: false };   // easing groundswell
    const B = { hsM: 0.3 + 0.1 * k, periodS: 7 + 0.05 * k, fromDeg: 60, local: false };     // building NE swell
    const parts = [A, B].sort((x, y) => y.hsM - x.hsM);                                        // the bulletin lists by size
    if (k >= 6) parts.push({ hsM: 0.4, periodS: 5, fromDeg: 270, local: true });               // offshore wind sea appears
    hours.push({ t: new Date(t0 + k * H), parts });
  }
  const sys = trackSystems(hours);
  assert.equal(sys.length, 3);
  const a = sys.find(s => s.points[0].fromDeg === 120), b = sys.find(s => s.points[0].fromDeg === 60), c = sys.find(s => s.local);
  assert.equal(a.points.length, 10); assert.equal(b.points.length, 10); assert.equal(c.points.length, 4);
  assert.ok(a.points.every(p => p.fromDeg === 120), 'A never jumps to B when B becomes the bigger field');
  assert.equal(a.color, 0, 'most energetic system → first color'); assert.equal(b.color, 1); assert.equal(c.color, -1, 'local wind sea → neutral');
  // colors are reused only by swells that never overlap in time
  const seq = []; for (let k = 0; k < 40; k++) seq.push({ t: new Date(t0 + k * H), parts: [{ hsM: 1, periodS: 10, fromDeg: 120 }, ...(k >= 20 ? [{ hsM: 0.5, periodS: 14, fromDeg: 60 }] : [])].concat(k < 10 ? [{ hsM: 0.4, periodS: 6, fromDeg: 200 }] : []) });
  const cs = trackSystems(seq);
  assert.equal(cs.length, 3);
  const by = d => cs.find(s => s.points[0].fromDeg === d);
  assert.equal(by(120).color, 0); assert.equal(by(200).color, 1, 'overlaps the first'); assert.equal(by(60).color, 1, 'starts 10 h after the 200° swell ended: may reuse its color');
  // gaps and jumps
  const gap = trackSystems([{ t: new Date(t0), parts: [{ hsM: 1, periodS: 10, fromDeg: 120 }] }, { t: new Date(t0 + 2 * H), parts: [{ hsM: 1, periodS: 10, fromDeg: 125 }] }, { t: new Date(t0 + 7 * H), parts: [{ hsM: 1, periodS: 10, fromDeg: 125 }] }]);
  assert.equal(gap.length, 2, '2 h gap continues, 5 h gap starts a new system');
  assert.equal(linkCost({ periodS: 10, fromDeg: 120 }, { periodS: 10, fromDeg: 200 }), Infinity);
  assert.equal(linkCost({ periodS: 10, fromDeg: 120 }, { periodS: 14, fromDeg: 120 }), Infinity);
  assert.equal(systemsAt(sys, new Date(t0 + 7 * H)).length, 3);
});

test('measured systems take the color of the plainly matching model system; others get free colors; values are never replaced', () => {
  const model = [{ hsM: 0.6, periodS: 11, fromDeg: 115, color: 0, local: false }, { hsM: 0.3, periodS: 7, fromDeg: 60, color: 1, local: false }];
  const meas = [{ hsM: 0.7, tpS: 10, fromDeg: 121, kind: 'swell' }, { hsM: 0.2, tpS: 13, fromDeg: 170, kind: 'swell' }, { hsM: 0.4, tpS: 4.5, fromDeg: 280, kind: 'wind sea' }];
  const c = colorMeasured(meas, model);
  assert.deepEqual(c.map(x => x.color), [0, 2, -1]);
  assert.equal(c[0].hsM, 0.7); assert.equal(c[0].matched, true); assert.equal(c[1].matched, false);
});

test('energy trend, steepness words and the 24 h sea temperature change', () => {
  const t0 = Date.parse('2026-12-01T12:00Z'), pts = [0, 1, 2, 3, 4, 5, 6].map(k => ({ t: new Date(t0 + k * H), powerKW: 1 + 0.2 * k }));
  assert.equal(energyTrend(pts, t0).word, 'building');
  assert.equal(energyTrend(pts.map(p => ({ ...p, powerKW: 3 - 0.3 * ((p.t - t0) / H) })), t0).word, 'easing');
  assert.equal(energyTrend(pts.map(p => ({ ...p, powerKW: 2 })), t0).word, 'steady');
  assert.equal(energyTrend(pts, t0 + 5 * H), null, 'no data 3 h ahead → no trend claimed');
  assert.equal(steepness(1, 12).word, 'gentle'); assert.equal(steepness(0.8, 4).word, 'steep');
  const rows = []; for (let k = 0; k <= 26; k++) rows.push([t0 - (26 - k) * H, 12 - 0.05 * (26 - k)]);
  const tr = sstTrend(rows, t0 + 10 * 60e3);
  assert.equal(tr.hours, 24); assert.ok(Math.abs(tr.dF - 1.2 * 9 / 5) < 0.05);
  assert.equal(sstTrend(rows, t0 + 5 * H), null, 'stale buoy temperature → no trend');
});

// ---- real NDBC 44084 data (fixtures recorded 2026-11-28/29) ----
import { readFileSync } from 'node:fs';
import { spectraFromFiles, SPEC_FILES, detailRecord, parseWtmp } from '../api/buoy.js';
const fx = k => readFileSync(new URL(`./fixtures/ndbc/44084.${k}.2026-11-29T0103Z.txt`, import.meta.url), 'utf8');

test('real buoy spectrum: detail payload, energy conserved by the reconstruction, dominant system where the partition says, sane grouping', () => {
  const recs = spectraFromFiles(Object.fromEntries(SPEC_FILES.map(k => [k, fx(k)])), 3);
  const d = detailRecord(recs[0]);
  assert.ok(d.bands.length >= 40 && d.partitions.length >= 1);
  const ds = directionalSpectrum(d.bands, { dirStep: 5 });
  const m0 = d.bands.reduce((a, b) => a + b.e * b.df, 0), m0d = ds.S.reduce((a, row, i) => a + (row ? row.reduce((x, v) => x + v, 0) * 5 * d.bands[i].df : 0), 0);
  assert.ok(Math.abs(m0d - m0) / m0 < 0.01, 'energy is the measured energy');
  // the strongest cell sits in the main partition's period range and direction
  let best = { v: -1 }; ds.S.forEach((row, i) => row && row.forEach((v, k) => { if (v > best.v) best = { v, T: ds.periods[i], dir: ds.dirs[k] }; }));
  const P = d.partitions[0];
  assert.ok(best.T >= P.periodRange[0] - 0.5 && best.T <= P.periodRange[1] + 0.5, `peak ${best.T} s in ${P.periodRange}`);
  assert.ok(Math.abs(((best.dir - P.dir) % 360 + 540) % 360 - 180) <= 35, `peak ${best.dir}° vs partition ${P.dir}°`);
  const g = waveGrouping(d.bands);
  assert.ok(g.kappa > 0 && g.kappa < 1 && g.wavesPerSet > 1.1 && g.wavesPerSet < 4 && g.setIntervalWaves > 4 && g.setIntervalWaves < 30, JSON.stringify(g));
});

test('water temperature history parses the NDBC .txt (°C, oldest first, missing values left out)', () => {
  const txt = readFileSync(new URL('./fixtures/ndbc/44084.2026-11-28T2126Z.txt', import.meta.url), 'utf8');
  const rows = parseWtmp(txt, Date.parse('2026-11-28T21:30Z'), 72);
  assert.ok(rows.length > 10); assert.ok(rows.every(([t, c], i) => c > 0 && c < 30 && (!i || t >= rows[i - 1][0])));
});

import { spectralPowerKW, simulateSets } from '../js/engine/dirspec.js';
import { groupVelocity, RHO, G } from '../js/engine/physics.js';
test('wave power at the buoy: spectral sum equals Σ ρg E Cg Δf; it differs from the one-period shortcut in shallow water', () => {
  const bands = [{ f: 0.1, df: 0.01, e: 2 }, { f: 0.2, df: 0.01, e: 1 }];
  const P = spectralPowerKW(bands, 10.6);
  assert.ok(Math.abs(P - RHO * G * (0.02 * groupVelocity(10, 10.6) + 0.01 * groupVelocity(5, 10.6)) / 1000) < 1e-9);
  // deep water: spectral sum = 0.49-type bulk formula with Te = m-1/m0 exactly
  const deep = spectralPowerKW(bands, 1e4), m0 = 0.03, te = (0.02 / 0.1 + 0.01 / 0.2) / m0;
  assert.ok(Math.abs(deep - RHO * G * m0 * G * te / (4 * Math.PI) / 1000) / deep < 1e-3, 'deep water: the bulk Te formula is exact');
});
test('sets by simulation: reproducible, narrow swell gives longer sets and lulls than a broad sea, about 1 wave in 9 exceeds Hs', () => {
  const narrow = []; for (let f = 0.07; f <= 0.13; f += 0.005) narrow.push({ f, df: 0.005, e: Math.exp(-(((f - 0.1) / 0.008) ** 2)) });
  const broad = []; for (let f = 0.08; f < 0.4; f += 0.01) broad.push({ f, df: 0.01, e: 1 });
  const a = simulateSets(narrow, { waves: 6000 }), b = simulateSets(broad, { waves: 6000 });
  assert.deepEqual(simulateSets(narrow, { waves: 6000 }), a, 'same seed → same result');
  assert.ok(a.wavesPerSet > b.wavesPerSet + 0.8, `${a.wavesPerSet} vs ${b.wavesPerSet}`);
  assert.ok(a.setIntervalWaves > b.setIntervalWaves, 'narrow swell: longer lulls');
  assert.ok(Math.abs(a.meanPeriodS - 10) < 0.6, `mean period ${a.meanPeriodS}`);
  assert.ok(b.setIntervalWaves > 6 && b.setIntervalWaves < 16);
});
