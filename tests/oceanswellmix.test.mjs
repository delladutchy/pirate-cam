// Ocean Metrics 0.3 (display only): swell mix and the offshore wave-power series.
import test from 'node:test'; import assert from 'node:assert/strict';
import { swellMix, oceanSeries } from '../js/engine/oceanmetrics.js';
import { wavePowerKW } from '../js/engine/physics.js';

test('swellMix = main system share of the energy (Hs²), worded by documented thresholds', () => {
  const W = h => ({ componentsSource: 'obs', components: h.map((hsM, i) => ({ hsM, color: i })) });
  assert.equal(swellMix(W([1.0, 0.3])).word, 'one main swell');            // 1 / 1.09 = 92 %
  assert.equal(swellMix(W([1.0, 0.8])).word, 'mixed');                     // 61 %
  assert.equal(swellMix(W([1.0, 0.9, 0.8])).word, 'many systems');             // 41 %
  assert.equal(swellMix(W([1.0, 0.8])).mainShare, 0.61);
  assert.equal(swellMix(null), null); assert.equal(swellMix(W([])), null);
});

test('offshore power: deep-water sum over the GFS-Wave fields with Te = 0.9·Tp; wind-sea share by energy', () => {
  const t = new Date('2026-12-02T05:00:00Z');
  const parts = [{ hsM: 0.6, periodS: 9, fromDeg: 110, local: false }, { hsM: 0.3, periodS: 4, fromDeg: 50, local: true }];
  const cond = { now: new Date(+t - 3600e3), spot: { profile: {} }, timeline: [{ t: new Date(+t - 3600e3) }, { t, waves: null }], swellFields: { at: () => parts } };
  const o = oceanSeries(cond).offshore;
  assert.equal(o.length, 1);
  const want = wavePowerKW(0.6, 8.1, null) + wavePowerKW(0.3, 3.6, null);
  assert.ok(Math.abs(o[0].powerKW - want) < 1e-3);
  assert.equal(o[0].windSeaShare, Math.round(0.09 / 0.45 * 1000) / 1000);
});
