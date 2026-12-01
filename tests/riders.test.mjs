// Bodyboard / Surf preference curves (config/riders.js) and the shorebreak estimate's provenance tags.
import test from 'node:test'; import assert from 'node:assert/strict';
import { RIDER_PRESETS, riderPreset } from '../js/config/riders.js';
import { sportProfile } from '../js/engine/sports.js';
import { scoreSample, wavesFactor } from '../js/engine/score.js';
import { shorebreakEstimate } from '../js/engine/shorebreak.js';
import { MORPHOLOGY } from '../js/config/morphology.js';
import { spotById } from '../js/config/spots.js';

test('presets: peaked (not flat) size preferences; unknown rider → default; skim untouched', () => {
  for (const [sport, presets] of Object.entries(RIDER_PRESETS)) for (const [name, p] of Object.entries(presets)) {
    const k = p.sizeKnots; assert.ok(k.every((x, i) => i === 0 || x[0] > k[i - 1][0]), `${sport}/${name} sorted`);
    assert.ok(k[0][1] === 0 && k[k.length - 1][1] < 1 && Math.max(...k.map(x => x[1])) === 1, `${sport}/${name} rises to 1 and falls again`);
  }
  assert.equal(riderPreset('surf', 'nope'), RIDER_PRESETS.surf.default);
  const b = spotById('bethany');
  assert.equal(sportProfile(b, 'surf').rider, RIDER_PRESETS.surf.default.label);
  assert.equal(sportProfile(b, 'surf', 'longboard').rider, RIDER_PRESETS.surf.longboard.label);
  assert.equal(sportProfile(b, 'skim'), b.profile, 'skim keeps its own engine and profile');
});

test('default surf: thigh-waist is no longer Epic; head-high is; a longboarder prefers smaller waves', () => {
  const b = spotById('bethany');
  const s = ft => ({ tide: { phase: 0.5, rising: true, height: 2 }, wind: { mph: 4, fromDeg: 280, gustMph: 6 }, waves: { ft, periodS: 11, fromDeg: 100 }, pop: 0, thunder: 0, daylight: true });
  const surf = (ft, rider) => scoreSample(sportProfile(b, 'surf', rider), s(ft)).score;
  assert.ok(surf(2.6) < 6.5, `thigh–waist ${surf(2.6)}`); assert.ok(surf(6.5) >= 8.5);
  assert.ok(surf(3, 'longboard') > surf(3) && surf(9, 'longboard') < surf(9));
});

test('size, period and angle curves are continuous (no step anywhere)', () => {
  for (const sport of ['body', 'surf']) {
    const prof = sportProfile(spotById('bethany'), sport).waves;
    const q = (ft, T, dir) => wavesFactor(prof, 100, { ft, periodS: T, fromDeg: dir }).q;
    for (let ft = 0.5; ft < 15; ft += 0.1) assert.ok(Math.abs(q(ft + 0.1, 10, 100) - q(ft, 10, 100)) <= 0.08, `${sport} size ${ft}`);
    for (let T = 3; T < 20; T += 0.25) assert.ok(Math.abs(q(5, T + 0.25, 100) - q(5, T, 100)) <= 0.04, `${sport} period ${T}`);
    for (let a = 0; a < 180; a += 2) assert.ok(Math.abs(q(5, 10, 100 + a + 2) - q(5, 10, 100 + a)) <= 0.02, `${sport} angle ${a}`);
  }
});

test('shorebreak estimate: every value says whether it is measured, modeled, assumed, observed or unknown', () => {
  const e = shorebreakEstimate('bethany', { ft: 2, periodS: 9, approachHsM: 0.5 }, 1.0, null, null);
  assert.equal(e.breakerHeightM.tag, 'modeled'); assert.equal(e.breakingDepthM.tag, 'modeled');
  assert.equal(e.surfZoneWidthM.tag, 'assumed'); assert.ok(e.surfZoneWidthM.range[0] < e.surfZoneWidthM.range[1]);
  assert.equal(e.foreshoreSlope.tag, 'unknown'); assert.equal(e.barCrestDepthM.tag, 'unknown'); assert.equal(e.barCrestDepthM.value, null);
  assert.equal(e.accessible.tag, 'unknown'); assert.equal(e.usableForScoring, false);
  assert.equal(e.measuredSwellM.tag, 'unknown');
  const seen = shorebreakEstimate('bethany', { ft: 2, periodS: 9, approachHsM: 0.5 }, 1.0, { onshoreSwellHm0: 0.5 }, { reachable: true, slope: 'steep' });
  assert.equal(seen.measuredSwellM.tag, 'measured'); assert.equal(seen.accessible.tag, 'observed'); assert.equal(seen.foreshoreSlope.tag, 'observed'); assert.equal(seen.breakerType.tag, 'modeled');
  assert.ok(Object.values(MORPHOLOGY).every(m => m.usableForScoring === false && m.survey.date < '2026-11-26'), 'no survey after the latest storm is used');
});

test('closeouts: observed caps surf/body (weighted); predicted risk is reported, never scored', async () => {
  const { rateSports, predictedCloseoutRisk } = await import('../js/engine/sports.js');
  const b = spotById('bethany');
  const s = (extra = {}) => ({ t: new Date('2026-11-28T15:00Z'), tide: { phase: 0.5, rising: true, height: 2 }, wind: { mph: 4, fromDeg: 280, gustMph: 6 }, waves: { ft: 6, periodS: 12, fromDeg: 100 }, pop: 0, thunder: 0, daylight: true, ...extra });
  const free = rateSports(b, s(), { score: 2 });
  assert.ok(free.surf.closeout.predictedRisk > 0.5 && free.surf.closeout.observed === null);
  const angled = rateSports(b, s({ waves: { ft: 6, periodS: 12, fromDeg: 140 } }), { score: 2 });
  assert.equal(angled.surf.closeout.predictedRisk, 0);
  assert.equal(free.surf.score, angled.surf.score, 'the predicted index does not change the score');
  const seen = rateSports(b, s({ observation: { closeouts: true, weight: 1 } }), { score: 2 });
  assert.ok(seen.surf.score <= 3.5 && seen.surf.reasons.some(r => r.text === 'Closeouts observed'));
  const half = rateSports(b, s({ observation: { closeouts: true, weight: 0.5 } }), { score: 2 });
  assert.ok(half.surf.score > seen.surf.score && half.surf.score < free.surf.score, 'scaled by observation weight');
  assert.equal(predictedCloseoutRisk(b, { ft: 2, fromDeg: 100 }).index, 0, 'small waves: no closeout index');
});
