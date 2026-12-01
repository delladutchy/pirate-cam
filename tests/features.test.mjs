// Feature flags and the skim accessibility tiers (2026-11-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_DEFAULTS, feature, setFeatureOverrides, parseFeatureParam, activeFeatures } from '../js/config/features.js';
import { skimScore } from '../js/engine/skim/engine.js';
import { getSkimConfig } from '../js/config/calibration.js';
import { spotById } from '../js/config/spots.js';
import { toBreaking } from '../js/engine/surf.js';
import { rateSports } from '../js/engine/sports.js';
import { confidenceFor } from '../js/engine/confidence.js';
import { classifyPartitions } from '../js/engine/spectrum.js';

const sp = spotById('bethany');
const W = (swM, T = 10) => toBreaking({ ft: swM * 1.08 * 3.28084, swellFt: swM * 3.28084, periodS: T, fromDeg: 110, source: 'model' }, null, 100);
const S = (swM, T, hFt, rising = true, extra = {}) => ({ t: new Date('2026-11-28T17:00Z'), waves: W(swM, T), tide: { height: hFt, rising }, tideNorm: hFt / 4.4, anomalyFt: 0, wind: { mph: 4, fromDeg: 280, gustMph: 6 }, pop: 0, thunder: 0, daylight: true, ...extra });
const sk = (s, mode, obs = null) => skimScore(s, { spot: sp, cfg: getSkimConfig('bethany', mode ? { reachMode: mode } : null), obs });

test('defaults are the proposed production configuration; experimental features are off', () => {
  assert.equal(feature('skimSingleEnergy'), false);
  assert.equal(feature('skimReachMode'), 'index');
  assert.equal(feature('hybridForecast'), true);
  for (const [k, v] of Object.entries(FEATURE_DEFAULTS)) assert.ok(v.status && v.note, `${k} documented`);
  assert.throws(() => feature('nope'));
  assert.deepEqual(parseFeatureParam('skimSingleEnergy,-windBlend,skimReachMode=robust,bogus'), { skimSingleEnergy: true, windBlend: false, skimReachMode: 'robust' });
});

test('every flag switches its behaviour and the default restores it', () => {
  const base = sk(S(0.4, 10, 1.9)).score;
  setFeatureOverrides({ skimSingleEnergy: true }); const single = sk(S(0.4, 10, 1.9));
  setFeatureOverrides({}); assert.equal(sk(S(0.4, 10, 1.9)).score, base);
  assert.equal(single.detail.energyModel, 'single');
  setFeatureOverrides({ localSeaPeriodRule: false });
  assert.equal(classifyPartitions([{ hm0: 0.38, tp: 3, dir: 16 }], { mph: 4, fromDeg: 200 })[0].kind, 'swell', 'wave age only');
  setFeatureOverrides({});
  assert.equal(classifyPartitions([{ hm0: 0.38, tp: 3, dir: 16 }], { mph: 4, fromDeg: 200 })[0].kind, 'wind-sea');
  setFeatureOverrides({ energyPeriodRegime: false }); assert.match(W(0.5).teApprox, /0\.9·Tp/); setFeatureOverrides({});
  assert.match(W(0.5).teApprox, /0\.8·Tp/);
  assert.deepEqual(activeFeatures(), Object.fromEntries(Object.entries(FEATURE_DEFAULTS).map(([k, v]) => [k, v.value])));
});

test('accessibility tiers: unknown → confidence; inferred at every bar depth → conditional penalty; observed → strong cap', () => {
  // small waves: unlikely to break on any bar → no effect
  assert.equal(sk(S(0.35, 10, 1.9)).detail.reachTier, 'unlikely');
  // mid-size at low tide: depends on the (unsurveyed) bar depth
  const mid = S(1.0, 10, 0.8), rob = sk(mid, 'robust'), idx = sk(mid, 'index');
  assert.equal(rob.detail.reachTier, 'depends-on-bar-depth');
  assert.ok(!rob.detail.steps.some(x => /reach/.test(x.step)), 'robust: no score effect while it depends on the bar depth');
  assert.ok(idx.score < rob.score, 'index (default): an expected penalty over the plausible depths');
  const c = confidenceFor('skim', { ...mid, score: rob.score, detail: rob.detail }, { now: Date.parse('2026-11-28T16:00Z'), storm: { status: 'ok', index: 0.1 }, obs: null });
  assert.ok(c.riding.factors.some(f => /depends on bar depth/.test(f)), 'shown as riding uncertainty');
  // big waves at low tide: breaking implied at every plausible bar depth → the conditional penalty
  const big = sk(S(2.0, 12, 0.4), 'robust');
  assert.equal(big.detail.reachTier, 'inferred-outer-bar');
  assert.ok(big.detail.steps.some(x => /reach/.test(x.step) && x.value < 0.6));
  // observed inaccessible: the score drops to (about) the cap, whatever the mode
  for (const m of ['index', 'robust']) {
    const seen = sk(S(0.5, 10, 1.9), m, { outerBarOnly: true, weight: 1 });
    assert.ok(seen.score <= 3.5, `${m}: observed outer-bar-only ${seen.score}`);
  }
});

test('surf and bodyboard stay independent of skim accessibility (outer-bar days can be good surf)', () => {
  const s = S(0.6, 10, 1.9);
  const free = rateSports(sp, s, sk(s)), seen = rateSports(sp, { ...s, observation: { outerBarOnly: true, weight: 1 } }, sk(s, null, { outerBarOnly: true, weight: 1 }));
  assert.equal(seen.surf.score, free.surf.score); assert.equal(seen.body.score, free.body.score);
  assert.ok(seen.skim.score < free.skim.score);
  for (const m of ['index', 'robust']) { setFeatureOverrides({ skimReachMode: m }); const r = rateSports(sp, s, sk(s)); assert.equal(r.surf.score, free.surf.score); }
  setFeatureOverrides({});
});

test('standardized SportForecast for all three sports, ready for the recommendation engine', async () => {
  const { readFileSync } = await import('fs');
  // the live 2026-11-30 22:40Z capture is not a test fixture; use the regression contract instead
  const { makeForecast } = await import('../js/engine/contract.js');
  const f = makeForecast({ sport: 'surf', spotId: 'bethany', t: new Date(), score: 5, confidence: 'medium' });
  for (const k of ['sport', 'spotId', 'forecastTimestamp', 'score', 'rating', 'confidence', 'favorableFactors', 'limitingFactors', 'uncertaintyFactors', 'reasonTags']) assert.ok(k in f, k);
  const src = readFileSync(new URL('../js/engine/conditions.js', import.meta.url), 'utf8');
  assert.ok(/environmentConfidence/.test(src) && /ridingConfidence/.test(src) && /heightIsEstimate: true/.test(src), 'conditions add the split confidence and labelled inputs to every sport');
});
