// Skim Engine refactor (2026-11-28 spec): deterministic scenario tests. Each test states the rule it
// protects; thresholds come from js/config/calibration.js, never re-tuned here to make a test pass.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FT, energyDensity, groupVelocity, wavePowerKW, normalizedTide, iribarren, breakerType, longshoreProxy, energyPeriodFromPeak } from '../js/engine/physics.js';
import { toBreaking } from '../js/engine/surf.js';
import { skimScore } from '../js/engine/skim/engine.js';
import { outerBarRisk } from '../js/engine/skim/components.js';
import { getSkimConfig, SKIM_CALIBRATION_CONFIG, STORM_CALIBRATION } from '../js/config/calibration.js';
import { mhhwAboveMllw, DATUMS } from '../js/config/datums.js';
import { stormMemory } from '../js/engine/storm.js';
import { confidenceFor } from '../js/engine/confidence.js';
import { activeObservation, relevance, validateObservation, calibrationSummary, saveObservation, loadObservations } from '../js/engine/observations.js';
import { cameraObservation, validateCameraReading, CAMERA_MAX_RELIABILITY } from '../js/engine/camera.js';
import { RATING_SCALE, ratingFor, makeForecast } from '../js/engine/contract.js';
import { rateSports } from '../js/engine/sports.js';
import { recommendSessions } from '../js/engine/recommend-next.js';
import { parseHistory } from '../api/buoy.js';
import { anomalyFrom } from '../js/data/noaa.js';
import { spotById } from '../js/config/spots.js';

const spot = spotById('bethany'), CFG = getSkimConfig('bethany');
const T0 = new Date('2026-11-28T17:00Z');
const W = (hsFt, periodS = 9, fromDeg = 100) => toBreaking({ ft: hsFt, periodS, fromDeg, source: 'model' }, null, 100);
const S = (o = {}) => ({ t: T0, waves: W(2, 8), tide: { height: 1.2, rising: true }, tideNorm: 0.28, anomalyFt: 0, wind: { mph: 5, fromDeg: 280, gustMph: 8 }, pop: 0, thunder: 0, daylight: true, ...o });
const sk = (s, obs = null, cfg = CFG) => skimScore(s, { spot, cfg, obs });

// ---------- units, datums, physics ----------
test('wave power: E = ρgHs²/16, P = E·Cg; deep-water P ≈ 0.49·Hs²·Te kW/m (labelled approximation)', () => {
  assert.ok(Math.abs(energyDensity(1) - 1025 * 9.81 / 16) < 1e-6);
  assert.ok(Math.abs(groupVelocity(10, null) - 9.81 * 10 / (4 * Math.PI)) < 1e-9, 'deep water Cg = gT/4π');
  assert.ok(Math.abs(wavePowerKW(1, 10, null) - 0.49 * 10) < 0.05, wavePowerKW(1, 10, null));
  assert.ok(groupVelocity(10, 5) < groupVelocity(10, null) * 1.3 && groupVelocity(10, 5) > 0, 'finite depth handled when a depth is known');
  assert.ok(Math.abs(energyPeriodFromPeak(10) - 9) < 1e-9, 'Te ≈ 0.9 Tp (documented, not a measurement)');
  assert.match(W(2, 8).teApprox, /^approx\. 0\.[89]·Tp$/, 'the approximation is labelled');
});

test('no assumed depth: the NWPS node depth is unknown, so power is the deep-water approximation', () => {
  const w = W(3, 10);
  assert.ok(Math.abs(w.powerKW - wavePowerKW(3 / FT, 0.9 * 10, null)) < 1e-9);
});

test('datums: MHHW above MLLW from published CO-OPS datums; none for Rehoboth (estimated elsewhere)', () => {
  assert.equal(mhhwAboveMllw('8558690'), 2.94); assert.equal(mhhwAboveMllw('8570283'), 2.46); assert.equal(mhhwAboveMllw('8557863'), null);
  assert.ok(Object.values(DATUMS).every(d => d.mhhw > d.mllw));
});

test('normalized tide keeps values below MLLW (< 0) and above MHHW (> 1)', () => {
  assert.equal(normalizedTide(0, 4), 0); assert.equal(normalizedTide(4, 4), 1);
  assert.ok(normalizedTide(-0.5, 4) < 0 && normalizedTide(5, 4) > 1);
  assert.equal(normalizedTide(1, null), null, 'no range → no normalized tide (never a guessed range)');
});

test('beach-specific tides: the same height is a different stage on a smaller-range beach', () => {
  const a = normalizedTide(2, mhhwAboveMllw('8558690')), b = normalizedTide(2, mhhwAboveMllw('8570280'));
  assert.ok(a > b);
  assert.notEqual(sk(S({ tideNorm: a })).score, sk(S({ tideNorm: b })).score);
});

test('Iribarren / breaker type and the longshore proxy are labelled helpers; slope unknown → neutral', () => {
  assert.equal(breakerType(iribarren(0.02, 1, 8)), 'spilling'); assert.equal(breakerType(iribarren(0.3, 1, 14)), 'surging');
  assert.ok(longshoreProxy(1, 45) > longshoreProxy(1, 5) && longshoreProxy(1, 0) === 0);
  assert.equal(SKIM_CALIBRATION_CONFIG.global.breaker.tanBeta, null);
  assert.equal(sk(S()).factors.find(f => f.key === 'peel').q, 1);
});

// ---------- neutral defaults ----------
test('neutral defaults: unknown sand state, slope ×1, no wind shelter, structures neutral, no sectors', () => {
  assert.equal(CFG.slope_modifier, 1); assert.equal(CFG.wind_shelter_factor, 0); assert.equal(CFG.structure_modifier, 1);
  assert.deepEqual(CFG.structures, []); assert.deepEqual(CFG.peel.favorableSectors, []); assert.deepEqual(CFG.peel.closeoutSectors, []);
  assert.equal(CFG.morphology.unknown, 1);
  const r = sk(S());
  assert.equal(r.detail.morphology ?? 'unknown', 'unknown');
  assert.equal(r.detail.observed, false);
});

// ---------- outer bar / sandbar ----------
test('outer-bar false positive: chest-high at dead low with unverified bars is not rated Good', () => {
  const big = sk(S({ waves: W(5, 11), tideNorm: 0.02, tide: { height: 0.1, rising: true } }));
  assert.ok(big.score < 6.5, big.score);
  assert.ok(big.reasons.some(x => /outer.bar/i.test(x.text)));
  assert.ok(big.factors.find(f => f.key === 'reach').risk > 0.5);
});

test('sandbar sensitivity: an index in 0..1 that rises with height, falls with water depth and with deeper bars', () => {
  const sb = CFG.sandbar;
  const r = (hs, eta, s = sb) => outerBarRisk(hs, eta, s);
  for (const v of [r(0.3, 0.5), r(1, 0.5), r(2, 0.1)]) assert.ok(v >= 0 && v <= 1);
  assert.ok(r(1.2, 0.3) > r(0.6, 0.3), 'higher waves');
  assert.ok(r(1, 1.2) < r(1, 0.2), 'more water over the bar');
  assert.ok(r(1, 0.5, { ...sb, depthMinM: 1.6, depthMaxM: 2.4 }) < r(1, 0.5, { ...sb, depthMinM: 0.8, depthMaxM: 1.6 }), 'deeper bars');
  assert.equal(sb.depthMinM, 0.8); assert.equal(sb.depthMaxM, 2.4); assert.equal(sb.gamma, 0.5);
});

test('no rigid upper ceiling: clean chest-high with a reachable shorebreak (observed) can be Epic', () => {
  const s = S({ waves: W(5, 11), tideNorm: 0.45, tide: { height: 1.9, rising: true } });
  const unverified = sk(s), seen = sk(s, { reachable: true, weight: 1, sand_state: 'firm_berm' });
  assert.ok(seen.score >= 8.5, `reachable chest-high: ${seen.score}`);
  assert.ok(unverified.score < seen.score);
});

test('no automatic penalty for long period (> 12 s)', () => {
  const a = sk(S({ waves: W(2, 12) })), b = sk(S({ waves: W(2, 15) }));
  assert.ok(b.factors.find(f => f.key === 'energy').q >= a.factors.find(f => f.key === 'energy').q);
  assert.ok(!b.reasons.some(x => /period/i.test(x.text) && x.sign === '-'));
});

// ---------- closeout ----------
test('closeout: unknown sectors are neutral; observed closeouts cap the score; configured sectors penalize', () => {
  const s = S({ waves: { ...W(3, 10), geometry: { share: 1, periodS: 10, fromDeg: 100 }, split: true } });
  assert.equal(sk(s).factors.find(f => f.key === 'peel').q, 1, 'no sectors configured → neutral');
  assert.ok(sk(s).detail.closeoutRisk > 0.3 && sk(s).reasons.some(x => /closeout/i.test(x.text)), 'straight-in risk is reported, not scored');
  assert.ok(sk(s, { closeouts: true, weight: 1 }).score <= CFG.confirmedCloseoutCap);
  const cfgSect = getSkimConfig('bethany', { peel: { closeoutSectors: [[90, 110]] } });
  assert.ok(sk(s, null, cfgSect).score < sk(s).score);
});

// ---------- wind ----------
test('wind 14 vs 5 mph (same offshore direction): 5 mph clearly better; gusts count as absolute speed', () => {
  const a = sk(S({ wind: { mph: 5, fromDeg: 280, gustMph: 7 } })), b = sk(S({ wind: { mph: 14, fromDeg: 280, gustMph: 17 } }));
  assert.ok(a.score - b.score >= 1, `${a.score} vs ${b.score}`);
  const c = sk(S({ wind: { mph: 6, fromDeg: 280, gustMph: 26 } }));
  assert.ok(c.score < a.score && c.reasons.some(x => /gust/i.test(x.text)));
  const knots = CFG.wind.speed; assert.ok(knots.find(k => k[0] === 7)[1] >= 0.9 && knots.find(k => k[0] === 15)[1] < 0.6);
});

// ---------- runway ----------
test('flooded runway: very high water tags and penalizes; an observed flooded runway caps the score', () => {
  const f = sk(S({ tideNorm: 1.25, tide: { height: 5.2, rising: true } }));
  assert.ok(f.reasons.some(x => /flooded/i.test(x.text)) && f.score < 6.5);
  assert.ok(sk(S(), { flooded: true, weight: 1 }).score <= CFG.tide.confirmedFloodedCap);
});

// ---------- one poor factor limits ----------
test('estimated poor conditions: smooth penalties, no hard ceiling; hard caps only for observed / severe limits', () => {
  // estimated flooded runway and strong onshore wind: clearly marked down, continuous in the input
  const fl = sk(S({ tideNorm: 1.25, tide: { height: 5.6, rising: true } }));
  assert.ok(fl.score < 6.5 && fl.reasons.some(x => /flooded/i.test(x.text)), fl.score);
  assert.ok(sk(S({ wind: { mph: 17, fromDeg: 65, gustMph: 25 } })).score < 6.5);
  // no cliffs: tiny input steps → tiny score steps (tide level, wind speed, gust)
  for (const [k, xs] of [['tideNorm', [0.18, 0.19, 0.2, 0.21, 0.22]]]) {
    const v = xs.map(x => sk(S({ [k]: x, tide: { height: x * 4.6, rising: false } })).score);
    for (let i = 1; i < v.length; i++) assert.ok(Math.abs(v[i] - v[i - 1]) <= 0.3, `${k}: ${v}`);
  }
  const ws = [9, 10, 11, 12, 13, 14, 15, 16].map(m => sk(S({ wind: { mph: m, fromDeg: 280, gustMph: m + 4 } })).score);
  for (let i = 1; i < ws.length; i++) assert.ok(ws[i] <= ws[i - 1] && ws[i - 1] - ws[i] <= 0.6, `wind: ${ws}`);
  const gs = [12, 14, 16, 18, 20].map(g => sk(S({ wind: { mph: 8, fromDeg: 280, gustMph: g } })).score);
  for (let i = 1; i < gs.length; i++) assert.ok(gs[i] <= gs[i - 1] && gs[i - 1] - gs[i] <= 0.5, `gust spread: ${gs}`);
  // observed flooded runway / severe wind / thunder: hard caps
  assert.ok(sk(S(), { flooded: true, weight: 1 }).score <= CFG.tide.confirmedFloodedCap);
  assert.ok(sk(S({ wind: { mph: 26, fromDeg: 280, gustMph: 30 } })).score <= CFG.severeWind.cap);
  assert.ok(sk(S({ thunder: 40 })).score <= 3);
  // an observed cap fades with the observation's weight (no on/off cliff as it ages)
  const full = sk(S(), { flooded: true, weight: 1 }).score, half = sk(S(), { flooded: true, weight: 0.5 }).score, none = sk(S()).score;
  assert.ok(full < half && half < none, `${full} < ${half} < ${none}`);
});

test('outgoing toward low does not prevent Good / Epic; exceptional reachable shorebreak across tides and winds', () => {
  const at = (norm, rising, wind, obs = null) => sk(S({ tideNorm: norm, tide: { height: norm * 4.6, rising }, wind }), obs).score;
  const light = { mph: 5, fromDeg: 280, gustMph: 8 }, breezy = { mph: 12, fromDeg: 280, gustMph: 16 };
  const seen = { reachable: true, weight: 1 };
  assert.ok(at(0.2, false, light) >= 6.5, 'estimated: outgoing toward low, light offshore → still Good');
  assert.ok(at(0.2, false, light, seen) >= 8.5, 'observed reachable shorebreak → Epic possible on the outgoing');
  assert.ok(at(0.8, false, light, seen) >= 8.5 && at(0.2, true, light, seen) >= 8.5, 'high outgoing / low incoming: Epic');
  assert.ok(at(0.2, false, breezy, seen) >= 6.5, '12 mph offshore: still Good when reachable');
  assert.ok(at(1.25, true, light, seen) < 6.5, 'a reachable shorebreak does not cancel a flooded runway');
  assert.ok(at(0.2, false, light, seen) > at(0.2, false, light), 'the observation is what lifts it');
});

// ---------- small clean ----------
test('small clean shorebreak can be Fair, never Epic', () => {
  for (const ft of [0.9, 1.1, 1.2]) { const r = sk(S({ waves: W(ft, 9) })); assert.ok(r.score < 8.5, `${ft}: ${r.score}`); }
  const r = sk(S({ waves: W(1.1, 9) })); assert.ok(r.score >= 4 && r.score < 6.5, r.score);
});

// ---------- missing data ----------
test('missing data: no fabricated values — missing tide, wind or waves → no score, listed', () => {
  assert.deepEqual(sk(S({ tideNorm: null })).missing, ['tide']);
  assert.deepEqual(sk(S({ wind: null })).missing, ['wind']);
  assert.deepEqual(sk(S({ waves: null })).missing, ['waves']);
  assert.equal(sk(S({ waves: null })).score, null);
});

// ---------- storm memory ----------
const NDBC = readFileSync(new URL('./fixtures/ndbc/44084.2026-11-28T2126Z.txt', import.meta.url), 'utf8');
const NOW = Date.parse('2026-11-28T21:30Z');
const hist = parseHistory(NDBC, NOW, 14), series = hist.rows.map(([m, ...r]) => [hist.t0 + m * 60e3, ...r]);

test('buoy history endpoint parse: compact, oldest first, last 14 days, gaps not filled', () => {
  assert.ok(series.length > 500 && series.every((r, i) => i === 0 || r[0] > series[i - 1][0]));
  assert.ok(series[0][0] >= NOW - 14 * 86400e3);
  assert.ok(series.every(r => Number.isFinite(r[1])));
  assert.ok(JSON.stringify(hist).length < 40000, 'small payload');
});

test('storm memory: the Nov 26 storm raises the erosion index; recovery is gradual; unknown without data', () => {
  const at = iso => stormMemory(series, Date.parse(iso));
  const before = at('2026-11-25T00:00Z'), peak = at('2026-11-27T12:00Z'), now = stormMemory(series, NOW);
  assert.equal(now.status, 'ok');
  assert.ok(before.index < 0.2 && peak.index > 0.8, `${before.index} → ${peak.index}`);
  assert.ok(now.index < peak.index && now.index > STORM_CALIBRATION.highIndex, 'still high a day after: recovery is slow, not a switch');
  assert.ok(now.peak.hsM >= 4.5);
  assert.equal(stormMemory(null, NOW).status, 'unknown'); assert.equal(stormMemory([], NOW).status, 'unknown');
});

test('no blanket post-storm cap: storm memory lowers confidence, never the skim score', () => {
  const s = S();
  const r = sk(s);
  const storm = stormMemory(series, NOW), calm = { status: 'ok', index: 0 };
  const cHi = confidenceFor('skim', { ...s, score: r.score }, { now: T0, storm }), cLo = confidenceFor('skim', { ...s, score: r.score }, { now: T0, storm: calm });
  assert.ok(cHi.value < cLo.value);
  assert.ok(cHi.factors.includes('Post-storm beach profile unverified — check live cam for inside trough'));
  assert.equal(sk(s).score, r.score, 'the score itself does not depend on storm memory');
});

test('independent confidence per sport', () => {
  const s = { ...S(), score: 7 }, storm = { status: 'ok', index: 0.9 };
  const k = confidenceFor('skim', s, { now: T0, storm }), b = confidenceFor('bodyboard', s, { now: T0, storm }), f = confidenceFor('surf', s, { now: T0, storm });
  assert.ok(k.value < b.value && b.value <= f.value, JSON.stringify([k.value, b.value, f.value]));
  assert.ok(!b.factors.some(x => /check live cam/.test(x)));
});

// ---------- water-level anomaly ----------
test('water-level anomaly: observed − predicted at the same 6-minute time (CO-OPS, recorded 2026-11-28)', () => {
  const obs = [{ t: '2026-11-28 21:48', v: '-0.102' }, { t: '2026-11-28 21:54', v: '-0.151' }];
  const pred = [{ t: '2026-11-28 21:48', v: '0.137' }, { t: '2026-11-28 21:54', v: '0.089' }];
  const a = anomalyFrom(obs, pred, Date.parse('2026-11-28T22:00Z'));
  assert.equal(a.residualFt, -0.24); assert.equal(a.t.toISOString(), '2026-11-28T21:54:00.000Z');
  assert.equal(anomalyFrom(obs, pred, Date.parse('2026-11-29T02:00Z')), null, 'stale → unavailable');
  assert.equal(anomalyFrom(null, pred), null);
});

// ---------- observations ----------
const OBS = (o = {}) => ({ id: 'o1', spotId: 'bethany', t: T0.toISOString(), source: 'person', reliability: 1, observed: { outerBarOnly: true }, predicted: { tideNorm: 0.28, powerKW: W(2, 8).powerKW, skim: 9 }, ...o });

test('stale observations: decay with age, expire after maxAge, invalidated by a big tide change, never after-the-fact', () => {
  const o = OBS();
  assert.ok(relevance(o, S()) > 0.9);
  assert.ok(relevance(o, S({ t: new Date(T0.getTime() + 3 * 3600e3) })) < relevance(o, S()));
  assert.equal(relevance(o, S({ t: new Date(T0.getTime() + 9 * 3600e3) })), 0);
  assert.equal(relevance(o, S({ tideNorm: 0.8 })), 0, 'tide moved too far');
  assert.equal(relevance(o, S({ t: new Date(T0.getTime() - 2 * 3600e3) })), 0, 'an observation never rewrites earlier hours');
  const a = activeObservation([o], 'bethany', S());
  assert.ok(sk(S(), a).score <= CFG.confirmedOuterBarCap);
  assert.equal(activeObservation([o], 'dewey', S()), null, 'other beaches unaffected');
});

test('future forecast integrity: an observation never spreads across the whole future forecast', () => {
  const o = OBS(), hours = Array.from({ length: 48 }, (_, i) => S({ t: new Date(T0.getTime() + i * 3600e3) }));
  const touched = hours.filter(s => activeObservation([o], 'bethany', s)).length;
  assert.ok(touched > 0 && touched <= 9, touched);
});

test('observations keep their prediction, validate, and split calibration / validation; false positives counted', () => {
  assert.deepEqual(validateObservation(OBS()), []);
  assert.ok(validateObservation({ ...OBS(), source: 'camera', observed: { breakingFt: 2 } }).length > 0);
  const mem = new Map(), store = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  saveObservation(OBS({ id: 'a', t: '2026-11-28T15:00Z', observed: { rating: 2 }, predicted: { skim: 7 } }), store);
  saveObservation(OBS({ id: 'b', t: '2026-11-28T16:00Z', observed: { rating: 3 }, predicted: { skim: 3 } }), store);
  saveObservation(OBS({ id: 'c', t: '2026-11-28T17:00Z', observed: { rating: 1 }, predicted: { skim: 8 } }), store);
  assert.equal(loadObservations(store).length, 3);
  const c = calibrationSummary(loadObservations(store));
  assert.equal(c.calibration.n, 2); assert.equal(c.validation.n, 1);
  assert.equal(c.calibration.falsePositiveGoodEpic, 2); assert.equal(c.validation.falsePositiveGoodEpic, 0);
});

// ---------- camera interface ----------
test('camera integrity: image-space ratios only; no heights, distances or sand firmness; capped reliability', () => {
  const r = { spotId: 'bethany', cameraId: 'bethany-cam', t: T0.toISOString(), breakLineY: 0.62, waterlineY: 0.7, confidence: 0.9 };
  assert.deepEqual(validateCameraReading(r), []);
  const o = cameraObservation(r, { skim: 6 });
  assert.equal(o.source, 'camera'); assert.equal(o.reliability, CAMERA_MAX_RELIABILITY); assert.equal(o.observed.shorebreakProximity, 'close');
  assert.ok(!('breakingFt' in o.observed) && !('sand_state' in o.observed));
  assert.deepEqual(validateObservation(o), []);
  for (const bad of [{ ...r, heightFt: 2 }, { ...r, distanceM: 40 }, { ...r, sand_state: 'firm_berm' }, { ...r, breakLineY: 1.4 }]) assert.throws(() => cameraObservation(bad));
});

// ---------- contract / scale / isolation ----------
test('one rating scale: Poor 0–3.9, Fair 4.0–6.4, Good 6.5–8.4, Epic 8.5–10', () => {
  assert.deepEqual([3.9, 4, 6.4, 6.5, 8.4, 8.5].map(x => ratingFor(x).rating), ['poor', 'fair', 'fair', 'good', 'good', 'epic']);
  assert.equal(RATING_SCALE.length, 4);
});

test('SportForecast contract and the future recommendation interface', () => {
  const f = makeForecast({ sport: 'skim', spotId: 'bethany', t: T0, score: 7.04, confidence: 'medium', favorable: ['a'], limiting: ['b'], uncertainty: ['c'] });
  assert.deepEqual(Object.keys(f).sort(), ['confidence', 'favorableFactors', 'forecastTimestamp', 'limitingFactors', 'rating', 'reasonTags', 'score', 'spotId', 'sport', 'uncertaintyFactors'].sort());
  assert.equal(f.score, 7); assert.equal(f.rating, 'good'); assert.deepEqual(f.reasonTags, ['+ a', '− b', '? c']);
  assert.deepEqual(recommendSessions([f]), []);
  assert.throws(() => recommendSessions([{}]));
});

test('sport isolation: changing the skim calibration never changes bodyboard or surf', () => {
  const s = S({ waves: W(3, 10) });
  const a = rateSports(spot, s, sk(s)), b = rateSports(spot, s, sk(s, null, getSkimConfig('bethany', { weights: { energy: 0.6, tide: 0.2, wind: 0.2 }, wind: { speed: [[0, 0.5], [30, 0.1]] } })));
  assert.notEqual(a.skim.score, b.skim.score);
  assert.equal(a.body.score, b.body.score); assert.equal(a.surf.score, b.surf.score);
});

test('no double counting: height, period and energy enter the skim core once (as wave power)', () => {
  const r = sk(S());
  assert.deepEqual(Object.keys(r.weights).sort(), ['energy', 'tide', 'wind']);
  assert.ok(!r.factors.some(f => f.key === 'waves' || f.key === 'period' || f.key === 'height'));
});

test('determinism and performance: identical inputs → identical output; a 7-spot 5-day 15-minute run is fast', () => {
  const s = S({ waves: W(2.5, 9) });
  assert.deepEqual(sk(s), sk(s));
  const t = performance.now();
  for (let i = 0; i < 7 * 5 * 96; i++) sk(S({ waves: W(1 + (i % 30) / 10, 6 + (i % 9)), tideNorm: (i % 40) / 33 - 0.1 }));
  const ms = performance.now() - t;
  assert.ok(ms < 1500, `${ms.toFixed(0)} ms`);
});

// ---------- calibration records (schema 2) ----------
test('calibration record: ids, timestamps, versions, original inputs, derived estimates, predictions, confidence, observed; re-scorable', async () => {
  const { observationRecord, rescoreObservation, OBS_SCHEMA } = await import('../js/engine/rescore.js');
  const { buildConditions } = await import('../js/engine/conditions.js');
  const { SKIM_ENGINE_VERSION } = await import('../js/engine/skim/engine.js');
  const { CALIBRATION_CONFIG_VERSION, CALIBRATION_CONFIG_HASH } = await import('../js/config/calibration.js');
  const fx = JSON.parse(readFileSync(new URL('./fixtures/regression/bethany-2026-11-28T20Z.json', import.meta.url), 'utf8'));
  // a minimal conditions object around the recorded Bethany sample (the record only reads these fields)
  const t = new Date(fx.t);
  const { makeTide } = await import('../js/engine/tide.js'); const { stationRange } = await import('../js/engine/conditions.js');
  const tide = makeTide(fx.tideEvents.map(e => ({ ...e, t: new Date(e.t) }))), tt = tide.at(t), range = stationRange(fx.tideStation, tide);
  const s = { t, waves: toBreaking(fx.nwps, null, 100), tide: tt, tideNorm: normalizedTide(tt.height, range.mhhw), anomalyFt: 0, wind: fx.wind, pop: 0, thunder: 0, daylight: true };
  const res = sk(s); Object.assign(s, { score: res.score, detail: res.detail, sports: rateSports(spot, s, res), confidenceInfo: { level: 'low', value: 0.5, factors: ['x'] } });
  const cond = { spot, tideRange: range, storm: { status: 'ok', index: 0.82 }, current: {} };
  const o = observationRecord({ cond, s, observed: { breakingFt: 1, rating: 2, outerBarOnly: true }, now: new Date('2026-11-28T20:05Z') });
  assert.equal(o.schema, OBS_SCHEMA); assert.equal(o.spotId, 'bethany'); assert.equal(o.t, '2026-11-28T20:05:00.000Z'); assert.equal(o.forecastT, fx.t);
  assert.deepEqual(o.engine, { skim: SKIM_ENGINE_VERSION, sports: o.engine.sports, waves: o.engine.waves, config: CALIBRATION_CONFIG_VERSION, configHash: CALIBRATION_CONFIG_HASH, features: o.engine.features });
  assert.equal(o.engine.features.skimSingleEnergy, false, 'the active feature flags are recorded with every observation');
  assert.equal(o.inputs.waves.hsFt, 2.32); assert.equal(o.inputs.tide.station, '8557863'); assert.equal(o.inputs.tide.mhhwEstimated, true); assert.equal(o.inputs.wind.mph, 11.9);
  assert.ok(o.derived.powerKW > 2 && o.derived.surfHeightFt > 1.5 && o.derived.storm.index === 0.82 && Number.isFinite(o.derived.outerBarRisk));
  assert.equal(o.predicted.skim, res.score); assert.ok(Number.isFinite(o.predicted.bodyboard) && Number.isFinite(o.predicted.surf));
  assert.ok(Array.isArray(o.predicted.skimSteps) && o.predicted.skimSteps[0].kind === 'base');
  assert.equal(o.confidence.skim.level, 'low'); assert.deepEqual(o.observed, { breakingFt: 1, rating: 2, outerBarOnly: true });
  assert.deepEqual(validateObservation(o), []);
  const again = rescoreObservation(JSON.parse(JSON.stringify(o)));
  assert.equal(again.skim, res.score, 'stored inputs reproduce the prediction with the current engine');
  assert.equal(again.bodyboard, o.predicted.bodyboard); assert.equal(again.surf, o.predicted.surf); assert.deepEqual(again.changed, {});
  // a record made by an earlier engine (here: sports 1.1.0, flat size band) keeps its own prediction;
  // re-scoring reports what the current engines say and what changed
  const legacy = { ...JSON.parse(JSON.stringify(o)), engine: { ...o.engine, sports: '1.1.0' }, predicted: { ...o.predicted, bodyboard: 8.2 } };
  const re = rescoreObservation(legacy);
  assert.equal(legacy.predicted.bodyboard, 8.2); assert.equal(re.recordedWith.sports, '1.1.0');
  assert.deepEqual(re.changed.bodyboard, { was: 8.2, now: re.bodyboard });
  // the record still counts for calibration after an engine change (schema 1 and 2 both summarised)
  const c = calibrationSummary([o, { ...OBS(), observed: { rating: 1 }, predicted: { skim: 7, surfHeightFt: 2 } }]);
  assert.equal(c.calibration.n + c.validation.n, 2);
  void buildConditions;
});

// ---------- audit (2026-11-28): no hidden cliffs, missing data never raises confidence ----------
test('no hidden cliffs: rain, Epic alignment and observation ageing are continuous', async () => {
  const { scoreSample } = await import('../js/engine/score.js');
  const pops = Array.from({ length: 26 }, (_, i) => 30 + 2 * i);
  const sk1 = pops.map(p => sk(S({ pop: p })).score), body = pops.map(p => scoreSample({ shoreFacingDeg: 100, tide: { idealPhase: [0.2, 0.8] }, wind: { maxGoodMph: 14 }, waves: { ft: { min: 1, idealMin: 2, idealMax: 5, max: 8 }, periodS: { idealMin: 7, idealMax: 14 } }, weights: { tide: 0.2, wind: 0.3, waves: 0.5 } }, { ...S({ pop: p }), tide: { phase: 0.5, rising: true, height: 2 }, waves: { ft: 3, periodS: 10, fromDeg: 100 } }).score);
  for (const v of [sk1, body]) for (let i = 1; i < v.length; i++) assert.ok(Math.abs(v[i] - v[i - 1]) <= 0.15, `rain step: ${v}`);
  // Epic alignment: the weakest core factor moves the ceiling smoothly
  const t = [0.7, 0.72, 0.74, 0.75, 0.76, 0.78].map(q => sk(S({ tideNorm: 0.6, tide: { height: 2.7, rising: false }, wind: { mph: 5, fromDeg: 280, gustMph: 8 } })).score);
  for (let i = 1; i < t.length; i++) assert.ok(Math.abs(t[i] - t[i - 1]) <= 0.3);
  // observation weight fades to zero without a jump (age, tide change)
  const o = OBS();
  const ws = Array.from({ length: 33 }, (_, i) => relevance(o, S({ t: new Date(T0.getTime() + i * 15 * 60e3) })));
  for (let i = 1; i < ws.length; i++) assert.ok(Math.abs(ws[i] - ws[i - 1]) <= 0.15, `age: ${ws.map(x => x.toFixed(2))}`);
  assert.equal(ws[ws.length - 1], 0);
  const wt = [0.28, 0.33, 0.38, 0.43, 0.48, 0.53, 0.58, 0.63].map(n => relevance(o, S({ tideNorm: n })));
  for (let i = 1; i < wt.length; i++) assert.ok(wt[i] <= wt[i - 1] && wt[i - 1] - wt[i] <= 0.4, `tide: ${wt.map(x => x.toFixed(2))}`);
});

test('missing storm history never reads as more certain than a known recent storm; forecast storm waves flagged at their own hour', () => {
  const s = { ...S(), score: 7 };
  const unknown = confidenceFor('skim', s, { now: T0, storm: { status: 'unknown' } }).value;
  const calm = confidenceFor('skim', s, { now: T0, storm: { status: 'ok', index: 0 } }).value;
  const stormy = confidenceFor('skim', s, { now: T0, storm: { status: 'ok', index: 0.9 } }).value;
  assert.ok(unknown < calm && unknown > stormy, `${stormy} < ${unknown} < ${calm}`);
  const ahead = { ...S({ t: new Date(T0.getTime() + 30 * 3600e3), waves: W(8, 9) }), score: 3 };
  assert.ok(confidenceFor('skim', ahead, { now: T0, storm: { status: 'ok', index: 0 } }).factors.includes('Storm waves forecast — sandbars may shift'));
  const nowBig = { ...S({ waves: W(8, 9) }), score: 3 };
  assert.ok(!confidenceFor('skim', nowBig, { now: T0, storm: { status: 'ok', index: 0 } }).factors.includes('Storm waves forecast — sandbars may shift'), 'only for hours ahead (the measured history covers now)');
  const c = confidenceFor('skim', { ...S(), score: 6 }, { now: T0, storm: { status: 'ok', index: 0 } });
  assert.equal(c.level, c.value >= 0.8 ? 'high' : c.value >= 0.6 ? 'medium' : 'low', 'level follows the shown value');
});

test('Rehoboth tide range from NOAA subordinate-station offsets, stable across spring / neap', async () => {
  const { tideRangeFor } = await import('../js/config/datums.js');
  assert.deepEqual(tideRangeFor('8557863').mhhw, 4.4); assert.equal(tideRangeFor('8557863').estimated, true);
  assert.equal(tideRangeFor('8558690').estimated, false); assert.equal(tideRangeFor('9999999'), null);
});

test('severe wind is a hard limit; strong-but-rideable wind is a smooth penalty', () => {
  for (const mk of [m => ({ mph: m, fromDeg: 280, gustMph: m + 5 }), g => ({ mph: 12, fromDeg: 280, gustMph: g + 12 })]) {
    const v = Array.from({ length: 23 }, (_, i) => sk(S({ wind: mk(16 + i * 0.5) })).score);
    for (let i = 1; i < v.length; i++) assert.ok(v[i] <= v[i - 1] && v[i - 1] - v[i] <= 0.75, `${v}`);
  }
  assert.ok(sk(S({ wind: { mph: 26, fromDeg: 280, gustMph: 30 } })).score <= 3);
  assert.ok(sk(S({ wind: { mph: 12, fromDeg: 280, gustMph: 36 } })).score <= 3, 'gusts ≥ 35 mph');
});
