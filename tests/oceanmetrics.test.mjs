// Ocean Metrics view model (engine/oceanmetrics.js): provenance (live vs forecast), physics, honesty
// about missing and observation-only values, and no effect on any rating.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConditions } from '../js/engine/conditions.js';
import { spotById } from '../js/config/spots.js';
import { oceanMetrics, aimFor } from '../js/engine/oceanmetrics.js';
import { RHO, G, groupVelocity } from '../js/engine/physics.js';
import { fakeNwps } from './helpers/model.mjs';

const H = 3600e3, MIN = 60e3, FT = 3.28084;
const NOW = new Date('2026-11-24T15:07Z');
const tides = () => { const ev = []; let t = Date.parse('2026-11-22T03:00Z'), hi = true; while (t < Date.parse('2026-12-03T00:00Z')) { ev.push({ t: new Date(t), v: hi ? 4.2 : 0.2, type: hi ? 'H' : 'L' }); t += 6.2 * H; hi = !hi; } return ev; };
const spectrum = (ageMin = 40) => ({ t: new Date(+NOW - ageMin * MIN).toISOString(), total: { hm0: 0.9, tp: 10, te: 8.1 },
  partitions: [{ hm0: 0.7, tp: 10, te: 9.2, dir: 120, spread: 28, energyShare: 0.6, longShare: 0.9 }, { hm0: 0.45, tp: 4.5, te: 4.1, dir: 280, spread: 45, energyShare: 0.25, longShare: 0 },
    { hm0: 0.3, tp: 7, te: 6.5, dir: 60, spread: 35, energyShare: 0.11, longShare: 0.2 }, { hm0: 0.05, tp: 16, te: 15, dir: 100, spread: 20, energyShare: 0.003, longShare: 1 }] });
const swell = { at: () => [{ hsM: 0.6, periodS: 11, fromDeg: 115, local: false }, { hsM: 0.35, periodS: 5, fromDeg: 270, local: true }, { hsM: 0.04, periodS: 14, fromDeg: 90, local: false }] };
function cond(spotId = 'bethany', { spectra = [spectrum()], swellData = swell, water = 52, pressure = true, wl = true } = {}) {
  const at = () => ({ windMph: 9, gustMph: 13, windFromDeg: 280, pop: 0, thunder: 0, tempF: 55, waveFt: 2 });
  const base = fakeNwps(() => 3, { periodS: 9, fromDeg: 110 });
  const nwps = { ...base, at: (id, t) => { const w = base.at(id, t); return w ? { ...w, swellFt: 2.6 } : null; } };
  const p = []; for (let k = 70; k >= 0; k--) { const t = +NOW - 8 * MIN - k * 6 * MIN; p.push([t, 1012 - 1.2 * (t - +NOW) / H]); }
  const live = { t: new Date(+NOW - 10 * MIN), residualFt: 0.8, medianFt: 0.8 };
  const spot = spotById(spotId);
  return buildConditions(spot, { tideEvents: tides(), grid: { at }, nwps: spot.sources?.nwps ? nwps : null, swell: swellData, spectra, obsWind: { mph: 8, fromDeg: 285, gustMph: 12, t: new Date(+NOW - 10 * MIN) },
    buoy: water != null ? { waterTempF: water, waterObservedAt: new Date(+NOW - 30 * MIN), waveHeightFt: 3, observedAt: new Date(+NOW - 30 * MIN) } : null,
    waterLevel: wl ? { '8557380': live, '8570283': live } : null, waterAnomaly: wl ? live : null, pressure: pressure ? p : null, status: {} }, NOW);
}
const later = (c, h) => c.timeline.find(x => Math.abs(x.t - NOW - h * H) < 8 * MIN);

test('physics: energy density (J/m²) and deep-water wave power (kW/m) are different quantities, both from Hs and Te', () => {
  const c = cond(), m = oceanMetrics(c, c.timeline[0], { isNow: true }), W = m.waves;
  assert.equal(W.energyJm2, Math.round(RHO * G * 0.9 * 0.9 / 16));                                  // ≈ 509 J/m²
  // at the buoy the depth is known (10.6 m): linear theory at that depth, summed over the measured systems
  const ss = c.seaState, expect = ss.partitions.reduce((a, p) => a + RHO * G * p.hm0 ** 2 / 16 * groupVelocity(p.te, 10.6) / 1000, 0);
  assert.ok(Math.abs(W.powerKW - expect) < 0.01, `${W.powerKW} vs ${expect}`);
  assert.match(W.powerBasis, /10.6 m depth, summed over the measured wave systems/); assert.equal(W.deepWater, false);
  const f = oceanMetrics(c, later(c, 30), { isNow: false }).waves;
  assert.match(f.powerBasis, /deep-water approximation/); assert.equal(f.deepWater, true);
});

test('now with a fresh buoy spectrum: waves are MEASURED (Hs, Tp, Te, systems ranked, wind sea classified) and labelled live', () => {
  const c = cond(), W = oceanMetrics(c, c.timeline[0], { isNow: true }).waves;
  assert.equal(W.source, 'obs'); assert.match(W.where, /44084/); assert.equal(W.hsM, 0.9); assert.equal(W.tpS, 10); assert.equal(W.teS, 8.1); assert.match(W.teBasis, /measured/);
  assert.deepEqual(W.components.map(x => x.rank), ['Primary', 'Secondary', 'Tertiary'], 'the trace system (< 0.1 m, < 5 %) is not listed');
  assert.equal(W.components[0].kind, 'swell'); assert.equal(W.components[0].aim, 'straight in', '120° vs a beach facing 100°'); assert.equal(W.components[0].spreadDeg, 28);
  assert.equal(W.components[1].kind, 'wind sea', '4.5 s system: local wind sea');
  assert.equal(W.components[1].aim, 'away from beach', 'from 280° at a beach facing 100° (offshore wind sea)');
  assert.ok(W.windSea.hsM > 0.4 && W.windSea.share > 0.2 && W.windSea.share < 0.4);
});

test('forecast time: waves are MODELED (NWPS at the node + GFS-Wave components), nothing measured is carried forward', () => {
  const c = cond(), s = later(c, 30), m = oceanMetrics(c, s, { isNow: false });
  assert.equal(m.mode, 'forecast'); assert.equal(m.waves.source, 'model'); assert.match(m.waves.where, /NWPS/);
  assert.ok(Math.abs(m.waves.hsM - 3 / FT) < 0.01, 'Hs = the NWPS total at the node (not the breaking height)');
  assert.match(m.waves.teBasis, /approx|blend/); assert.ok(m.waves.swellPowerKW > 0, "the skim rating's swell power is shown for reference");
  assert.ok(Math.abs(m.waves.windSea.hsM - Math.sqrt((3 / FT) ** 2 - (2.6 / FT) ** 2)) < 0.01, 'wind sea = √(total² − swell²) at the node');
  assert.deepEqual(m.waves.components.map(x => [x.rank, x.kind]), [['Primary', 'swell'], ['Secondary', 'wind sea']]);
  assert.match(m.waves.componentsWhere, /GFS-Wave.*44009/);
  assert.deepEqual(m.sst, { liveOnly: true }); assert.deepEqual(m.pressure, { liveOnly: true });
  assert.equal(m.waterLevel.source, 'model'); assert.equal(m.waterLevel.inScore, false);
  assert.ok(Math.abs(m.waterLevel.ft - s.anomalyV2Ft) < 0.01);
  assert.equal(m.surface.source, 'model');
});

test('now without a fresh buoy spectrum: the model is shown and labelled as the model (never as a measurement)', () => {
  const c = cond('bethany', { spectra: [spectrum(5 * 60)] }), W = oceanMetrics(c, c.timeline[0], { isNow: true }).waves;
  assert.equal(W.source, 'model'); assert.match(W.where, /NWPS/);
});

test('observations now: sea temperature, pressure tendency, two-gauge water level; missing ones are reported as missing', () => {
  const c = cond(), m = oceanMetrics(c, c.timeline[0], { isNow: true });
  assert.equal(m.sst.f, 52); assert.equal(m.sst.source, 'obs');
  assert.equal(m.pressure.source, 'obs'); assert.ok(m.pressure.d3 < -3); assert.equal(m.pressure.trend, 'falling-rapidly');
  assert.equal(m.waterLevel.source, 'obs'); assert.ok(Math.abs(m.waterLevel.ft - 0.8) < 0.01);
  const none = cond('bethany', { water: null, pressure: false, wl: false, spectra: null, swellData: null }), n = oceanMetrics(none, none.timeline[0], { isNow: true });
  assert.equal(n.sst, null); assert.equal(n.pressure, null); assert.equal(n.waterLevel, null);
  assert.deepEqual(n.waves.components, [], 'no offshore fields → no invented components');
});

test('a beach without an NWPS point gets only what its source has (one height), and says so', () => {
  const c = cond('oc-downtown', { spectra: null }), s = later(c, 10);
  const m = oceanMetrics(c, s, { isNow: false });
  assert.ok(m.waves === null || m.waves.limited === true);
  if (m.waves) { assert.equal(m.waves.powerKW, null); assert.equal(m.waves.energyJm2, null); assert.deepEqual(m.waves.components, []); }
});

test('swell aim relative to each beach', () => {
  assert.equal(aimFor(100, 100), 'straight in'); assert.equal(aimFor(160, 100), 'angled'); assert.equal(aimFor(200, 100), 'glancing'); assert.equal(aimFor(280, 100), 'away from beach'); assert.equal(aimFor(null, 100), null);
});

test('no rating changes: scores with and without the new seaState fields are identical (the panel is display only)', async () => {
  const a = cond(), b = cond();
  oceanMetrics(a, a.timeline[0], { isNow: true }); oceanMetrics(a, later(a, 30), { isNow: false });
  const key = x => [x.score, x.sports?.body?.score, x.sports?.surf?.score, x.confidence];
  assert.deepEqual(a.timeline.map(key), b.timeline.map(key));
});

import { buoyCheck } from '../js/engine/oceanmetrics.js';
test('buoy vs forecast in plain words: agreement and disagreement come from the correction engine’s newest pair', () => {
  const cond = p => ({ correction: { status: 'ok', pairs: [{ t: '2026-12-02T01:00:00Z', ...p }] } });
  const ok = buoyCheck(cond({ buoyTotal: 0.7, modelTotal: 0.75, buoySwell: 0.5, modelSwell: 0.45 }));
  assert.equal(ok.agree, true);
  const off = buoyCheck(cond({ buoyTotal: 0.49, modelTotal: 0.46, buoySwell: 0.38, modelSwell: 0.08 }));
  assert.equal(off.agree, false); assert.equal(off.heightOff, false); assert.equal(off.swellOff, true); assert.equal(off.swellWord, 'less');
  const hi = buoyCheck(cond({ buoyTotal: 0.5, modelTotal: 0.7, buoySwell: 0.3, modelSwell: 0.42 }));
  assert.equal(hi.heightOff, true); assert.equal(hi.heightPct, 40);
  assert.equal(buoyCheck({ correction: { status: 'stale', pairs: [] } }), null, 'no pair → nothing claimed');
});

test('Conquest: no validated orientation → no aim, no shore-directed values, said explicitly', () => {
  const c = cond('conquest'), m = oceanMetrics(c, c.timeline[0], { isNow: true });
  assert.ok(m.waves.components.every(x => x.aim === null));
  assert.match(m.advanced.shore.none, /validated beach orientation/);
});
