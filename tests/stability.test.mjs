// Water-level residual (engine/waterlevel.js), pressure tendency (engine/pressure.js) and session-window
// stability (engine/stability.js), through the app's real engines (buildConditions).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConditions } from '../js/engine/conditions.js';
import { spotById } from '../js/config/spots.js';
import { combineResidual, residualAt, stationNow, km } from '../js/engine/waterlevel.js';
import { pressureTendency, pressureNote } from '../js/engine/pressure.js';
import { stabilityText, windTrend, stabilityAt } from '../js/engine/stability.js';
import { setFeatureOverrides } from '../js/config/features.js';
import { WATER_LEVEL_CALIBRATION as WL } from '../js/config/calibration.js';
import { anomalyFrom } from '../js/data/noaa.js';
import { fakeNwps } from './helpers/model.mjs';

const H = 3600e3, MIN = 60e3, FT = 3.28084;
const NOW = new Date('2026-11-24T15:07Z');            // 10:07 AM in Delaware, daylight
const fmt = d => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(d);
const tides = () => { const ev = []; let t = Date.parse('2026-11-22T03:00Z'), hi = true; while (t < Date.parse('2026-12-03T00:00Z')) { ev.push({ t: new Date(t), v: hi ? 4.2 : 0.2, type: hi ? 'H' : 'L' }); t += 6.2 * H; hi = !hi; } return ev; };
/** wind(hoursFromNow) → { mph, from, gust } ; waves(hoursFromNow) → ft */
function cond(spotId, { wind = () => ({ mph: 6, from: 280 }), waves = () => 2, obsWind = null, waterLevel, pressure = null, now = NOW } = {}) {
  const at = t => { const h = (t - now) / H, w = wind(h); return { windMph: w.mph, gustMph: w.gust ?? w.mph + 3, windFromDeg: w.from, pop: 0, thunder: 0, tempF: 55, waveFt: 2 }; };
  // realistic model output: the NWPS swell/wind-sea split is present (as in production), so near-term
  // environment confidence is high, as the archived forecasts show it is
  const base = fakeNwps(t => waves((t - now) / H), { periodS: 9, fromDeg: 100 });
  const nwps = { ...base, at: (id, t) => { const w = base.at(id, t); return w ? { ...w, swellFt: w.ft * 0.85 } : null; } };
  // as js/data/load.js: the primary gauge's reading is also the original rule's `waterAnomaly`
  const waterAnomaly = waterLevel ? waterLevel[spotId.startsWith('oc') ? '8570283' : '8557380'] ?? null : null;
  return buildConditions(spotById(spotId), { tideEvents: tides(), grid: { at }, nwps, obsWind, status: {}, waterLevel, waterAnomaly, pressure }, now);
}
const live = (lewesM, ocM, ageMin = 10, now = NOW) => ({ '8557380': lewesM == null ? null : { t: new Date(+now - ageMin * MIN), residualFt: lewesM * FT, medianFt: lewesM * FT, n: 5 }, '8570283': ocM == null ? null : { t: new Date(+now - ageMin * MIN), residualFt: ocM * FT, medianFt: ocM * FT, n: 5 } });
const pSeries = (ratePerH, now = NOW, ageMin = 8) => { const out = []; for (let k = 70; k >= 0; k--) { const t = +now - ageMin * MIN - k * 6 * MIN; out.push([t, 1015 + ratePerH * (t - +now) / H]); } return out; };
const st = (c, k) => c.stability.sports[k];
/** run fn with the two-gauge water level IN the score (off by default: shadow) */
const inScore = fn => { setFeatureOverrides({ waterLevelV2: true }); try { return fn(); } finally { setFeatureOverrides({}); } };

// ── water level ───────────────────────────────────────────────────────────────────────────────────
test('water level: two gauges blended by distance; Dewey leans on Lewes, Bethany on Ocean City', () => {
  const d = combineResidual(spotById('dewey'), live(0.1, 0.3), NOW), b = combineResidual(spotById('bethany'), live(0.1, 0.3), NOW);
  const w = (x, id) => x.stations.find(s => s.id === id).w;
  assert.ok(w(d, '8557380') > 0.85 && w(b, '8570283') > 0.5, JSON.stringify([d.stations, b.stations]));
  assert.ok(d.nowM < b.nowM);
  assert.ok(Math.abs(km(WL.stations['8557380'], WL.stations['8570283']) - 50.6) < 1.5, 'gauges ~51 km apart');
});

test('water level (in-score mode): observed 0.25 m BELOW predictions — lower water now (setdown), relaxing toward the usual offset; uncertainty flagged ahead', () => inScore(() => {
  const c = cond('dewey', { waterLevel: live(-0.25, -0.25) });
  assert.equal(c.waterLevel.status, 'live');
  assert.ok(Math.abs(c.timeline[0].anomalyFt - -0.25 * FT) < 0.01, 'now: the observed departure');
  const at36 = c.timeline.find(x => Math.abs(x.t - NOW - WL.halfLifeH * H) < 8 * MIN);
  assert.ok(Math.abs(at36.anomalyFt - (WL.offsetM + (-0.25 - WL.offsetM) / 2) * FT) < 0.03, 'half way back to the offset after one half-life');
  // depth used by the skim engine is lower than with the tables alone
  const flat = cond('dewey', { waterLevel: live(WL.offsetM, WL.offsetM) });
  assert.ok(c.timeline[0].tideNorm < flat.timeline[0].tideNorm);
  const later = c.timeline.find(x => x.t - NOW > 4 * H && x.sports?.skim);
  assert.ok(later.sports.skim.confidenceInfo.factors.some(f => /below its usual level/.test(f)), 'confidence note for later hours');
  assert.ok(!c.timeline[0].sports.skim.confidenceInfo.factors.some(f => /usual level/.test(f)), 'not for now: the observation IS now');
  assert.ok(!(c.timeline[0].sports.surf.confidenceInfo.factors || []).some(f => /water/i.test(f)), 'surf does not use water depth');
}));

test('water level: positive surge — in-score mode keeps most of it a day later; the default (original rule) decays it to zero, with the two-gauge value kept in shadow', () => {
  const c = inScore(() => cond('dewey', { waterLevel: live(0.6, 0.55) }));
  const at24 = c.timeline.find(x => Math.abs(x.t - NOW - 24 * H) < 8 * MIN);
  assert.ok(at24.anomalyFt > 1.0, 'surge still mostly present a day later (relaxing toward the offset, not to zero)');
  const d = cond('dewey', { waterLevel: live(0.6, 0.55) });
  const d24 = d.timeline.find(x => Math.abs(x.t - NOW - 24 * H) < 8 * MIN);
  assert.equal(d.waterLevel.inScore, false);
  assert.ok(Math.abs(d.timeline[0].anomalyFt - 0.6 * FT) < 0.01, 'now: the primary gauge (original rule)');
  assert.ok(Math.abs(d24.anomalyFt - 0.6 * FT * 0.25) < 0.01, 'original rule: half-life 12 h toward zero');
  assert.ok(Math.abs(d24.anomalyV2Ft - at24.anomalyFt) < 1e-9, 'the shadow series is exactly what in-score mode would use');
});

test('separation: by default the skim score is exactly the production rule — the new water-level estimate, pressure and stability change no score', () => {
  const opts = { waterLevel: live(-0.25, -0.2), pressure: pSeries(-1.4), wind: h => (h < 1.5 ? { mph: 5, from: 280 } : { mph: 18, from: 100 }) };
  const now = cond('dewey', opts);
  setFeatureOverrides({ windowStability: false });
  let base; try { base = cond('dewey', { ...opts, pressure: null, waterLevel: { '8557380': opts.waterLevel['8557380'] } }); } finally { setFeatureOverrides({}); }
  const key = x => [x.score, x.sports?.body?.score, x.sports?.surf?.score, x.anomalyFt];
  assert.deepEqual(now.timeline.map(key), base.timeline.map(key));
});

test('water level: missing or stale gauges → typical offset only (in-score mode), lower confidence; one stale gauge → the other carries it', () => {
  const none = inScore(() => cond('dewey', { waterLevel: live(null, null) }));
  assert.equal(none.waterLevel.status, 'offset-only');
  assert.ok(Math.abs(none.timeline[0].anomalyFt - WL.offsetM * FT) < 1e-9);
  const noneDefault = cond('dewey', { waterLevel: live(null, null) });
  assert.equal(noneDefault.timeline[0].anomalyFt, 0, 'default: tide tables only, as in production');
  assert.ok(none.timeline[0].sports.skim.confidenceInfo.factors.some(f => /Live water level unavailable/.test(f)));
  const stale = combineResidual(spotById('dewey'), live(0.4, 0.4, 400), NOW);
  assert.equal(stale.status, 'offset-only', 'over 6 h old is too old');
  // 2.5 h old: still used (holdout: better than the offset alone), already faded by its age, and noted
  const older = combineResidual(spotById('dewey'), live(0.4, 0.4, 150), NOW);
  assert.equal(older.status, 'live'); assert.ok(older.factors.some(f => /reading is 2.5 h old/.test(f.why)));
  assert.ok(Math.abs(residualAt(older, NOW, NOW) / FT - (WL.offsetM + (0.4 - WL.offsetM) * 0.5 ** (2.5 / WL.halfLifeH))) < 1e-6);
  const mixed = { ...live(0.4, null), ...{ '8570283': { t: new Date(+NOW - 400 * MIN), residualFt: 0, medianFt: 0 } } };
  const m = combineResidual(spotById('bethany'), mixed, NOW);
  assert.equal(m.status, 'live'); assert.equal(m.nowM, 0.4); assert.equal(m.stations.find(s => s.id === '8570283').used, false);
  assert.equal(residualAt(null, NOW, NOW), 0);
});

test('water level: gauges that disagree by more than 0.15 m lower skim confidence', () => {
  const c = cond('bethany', { waterLevel: live(0.0, 0.3) });
  assert.ok(c.waterLevel.disagreeM > WL.disagreeM);
  assert.ok(c.timeline[0].sports.skim.confidenceInfo.factors.some(f => /gauges disagree/.test(f)));
});

test('water level: "now" is the median of the newest 30 min, so one spike does not move it', () => {
  const base = Date.parse('2026-11-24T14:00Z');
  const pairs = Array.from({ length: 10 }, (_, k) => ({ t: base + k * 6 * MIN, r: k === 9 ? 2.0 : 0.5 }));
  assert.equal(stationNow(pairs).residualFt, 0.5);
  const obs = pairs.map(p => ({ t: new Date(p.t).toISOString().slice(0, 16).replace('T', ' '), v: String(3 + p.r) })), pred = pairs.map(p => ({ t: new Date(p.t).toISOString().slice(0, 16).replace('T', ' '), v: '3' }));
  const a = anomalyFrom(obs, pred, base + 60 * MIN);
  assert.equal(a.residualFt, 2, 'the original newest-value field is unchanged'); assert.equal(a.medianFt, 0.5);
});

test('no double counting: station pressure never changes the water level or any score', () => {
  const a = cond('dewey', { waterLevel: live(0.2, 0.2) }), b = cond('dewey', { waterLevel: live(0.2, 0.2), pressure: pSeries(-2) });
  assert.deepEqual(a.timeline.map(x => [x.anomalyFt, x.score, x.sports?.body?.score, x.sports?.surf?.score]), b.timeline.map(x => [x.anomalyFt, x.score, x.sports?.body?.score, x.sports?.surf?.score]));
  assert.equal(b.pressure.trend, 'falling-rapidly');
});

// ── pressure ──────────────────────────────────────────────────────────────────────────────────────
test('pressure: 1/3/6 h tendencies, rapid thresholds, stale and missing data', () => {
  const p = pressureTendency(pSeries(-1.2), NOW);
  assert.equal(p.status, 'ok'); assert.ok(Math.abs(p.d3 - -3.6) < 0.15 && Math.abs(p.d1 - -1.2) < 0.15 && Math.abs(p.d6 - -7.2) < 0.2, JSON.stringify(p));
  assert.equal(p.trend, 'falling-rapidly');
  assert.equal(pressureTendency(pSeries(1.1), NOW).trend, 'rising-rapidly');
  assert.equal(pressureTendency(pSeries(0.2), NOW).trend, 'steady');
  assert.equal(pressureTendency(pSeries(-2, NOW, 90), NOW).status, 'stale');
  assert.equal(pressureTendency(pSeries(-2, NOW, 90), NOW).trend, null, 'stale: no trend is claimed');
  assert.equal(pressureTendency(null, NOW).status, 'missing');
  // a single bad reading cannot fake a rapid change (±12 min median)
  const spiky = pSeries(0); spiky[spiky.length - 1] = [spiky.at(-1)[0], 1009];
  assert.equal(pressureTendency(spiky, NOW).trend, 'steady');
});

test('rapid pressure DROP without forecast wind deterioration: noted as supporting evidence, class unchanged (stable), never Uncertain by default', () => {
  const c = cond('dewey', { pressure: pSeries(-1.3) });
  assert.equal(c.stability.pressure.trend, 'falling-rapidly');
  assert.match(c.stability.pressure.note, /no wind change forecast yet/);
  assert.equal(st(c, 'surf').class, 'stable');
  // the experimental switch would flag it; off by default
  assert.equal(pressureNote({ status: 'ok', trend: 'falling-rapidly', d3: -4 }, true), 'Pressure falling quickly (−4.0 hPa in 3 h) — consistent with the forecast wind change');
});

test('rapid pressure RISE without improvement: a weak-signal note, no class change', () => {
  const c = cond('dewey', { pressure: pSeries(1.2) });
  assert.match(c.stability.pressure.note, /weak signal/);
  assert.equal(st(c, 'surf').class, 'stable');
});

// ── stability ─────────────────────────────────────────────────────────────────────────────────────
test('stable conditions: steady wind and waves → Stable (changing pressure alone does not change that)', () => {
  const c = cond('dewey', { pressure: pSeries(-0.6) });
  for (const k of ['skim', 'body', 'surf']) assert.equal(st(c, k).class, 'stable', k);
  assert.equal(stabilityText(st(c, 'skim'), fmt), 'Holding steady for the next few hours');
  assert.equal(stabilityText(st(c, 'surf'), fmt), 'No real window in the next few hours', '2 ft is below a surf window all morning');
});

test('onshore wind ramp: the skim window closes and wind is named as the driver, with a time', () => {
  const c = cond('dewey', { wind: h => (h < 1.5 ? { mph: 5, from: 280 } : { mph: 18, from: 100, gust: 24 }) });
  const s = st(c, 'skim');
  assert.ok(['closing', 'closing-fast'].includes(s.class), JSON.stringify(s));
  assert.equal(s.drivers[0].key, 'wind');
  assert.ok(s.at > NOW && s.at - NOW <= 3 * H);
  assert.match(stabilityText(s, fmt), /^(Window closing( fast)?|Good conditions now, but the session window may be short) — (winds turning onshore|onshore winds increasing) around \d/);
  assert.ok(c.stability.wind.transitions.some(x => x.to === 'onshore'));
  assert.ok(c.stability.wind.maxRampMphPerH >= 4, 'ramp measured');
});

test('offshore wind strengthening to excessive speed: closing, attributed to the wind, words say offshore strengthening', () => {
  const c = cond('dewey', { wind: h => ({ mph: h < 1 ? 6 : Math.min(32, 6 + (h - 1) * 14), from: 280 }) });
  const s = st(c, 'skim');
  assert.ok(['closing', 'closing-fast'].includes(s.class), JSON.stringify(s));
  assert.equal(s.drivers[0].key, 'wind');
  assert.match(stabilityText(s, fmt), /offshore wind strengthening/);
});

test('SW → W on Delaware\'s east-facing beaches turns the wind offshore: never classified as deterioration', () => {
  const c = cond('dewey', { wind: h => ({ mph: 10, from: h < 1.5 ? 225 : 270 }) });
  for (const k of ['skim', 'body', 'surf']) assert.ok(!['closing', 'closing-fast'].includes(st(c, k).class), `${k}: ${JSON.stringify(st(c, k))}`);
  assert.ok(c.stability.wind.transitions.some(x => x.from === 'cross-shore' && x.to === 'offshore'));
  const imp = ['skim', 'body', 'surf'].map(k => st(c, k)).find(s => s.class === 'improving');
  if (imp) assert.match(stabilityText(imp, fmt), /winds becoming offshore/);
});

test('frontal direction change (S → NW): the shift and its time are recorded; attribution follows the engines, not the headline event', () => {
  const c = cond('dewey', { waves: () => 3.5, wind: h => (h < 2 ? { mph: 14, from: 185 } : { mph: 16, from: 315 }) });
  assert.ok(c.stability.wind.shiftDeg >= 120 && c.stability.wind.shiftAt);
  assert.ok(c.stability.wind.transitions.some(x => x.from === 'cross-shore' && x.to === 'offshore'), 'S is cross-shore, NW offshore at Dewey');
  for (const k of ['skim', 'body', 'surf']) {
    const s = st(c, k);
    assert.notEqual(s.class, 'stable', k);
    // a cross → offshore change cannot be what makes a window close: the counterfactual must not blame the wind
    if (['closing', 'closing-fast'].includes(s.class)) assert.ok(!s.drivers.some(d => d.key === 'wind'), `${k}: ${JSON.stringify(s.drivers)}`);
  }
});

test('shifting: a large direction change that leaves the rating alone is "Shifting", not closing (engine-level, ratings held flat)', () => {
  const tl = Array.from({ length: 25 }, (_, i) => ({ t: new Date(+NOW + i * 15 * MIN), skimmable: true, wind: { mph: 9, fromDeg: i < 8 ? 20 : i < 12 ? 190 : 100 }, sports: { surf: { score: 5.5, confidenceInfo: { environment: { level: 'high' } } } } }));
  const r = stabilityAt(tl, 0, () => ({ surf: 5.5 }), { facing: 100, now: NOW });
  assert.equal(r.sports.surf.class, 'shifting');
  assert.equal(stabilityText(r.sports.surf, fmt), 'Wind shifting S around 12:07 PM — little change in the rating');
  // the same change with a falling rating is closing, attributed by the counterfactual
  const tl2 = tl.map((x, i) => ({ ...x, sports: { surf: { ...x.sports.surf, score: i < 12 ? 5.5 : 3.5 } } }));
  const r2 = stabilityAt(tl2, 0, smp => ({ surf: smp.wind.fromDeg === 20 ? 5.5 : 3.5 }), { facing: 100, now: NOW });
  assert.equal(r2.sports.surf.class, 'closing'); assert.deepEqual(r2.sports.surf.drivers.map(d => d.key), ['wind']);
});

test('sports are judged independently: building swell improves surf for the whole horizon, while for skim it improves then becomes too big', () => {
  const c = cond('dewey', { waves: h => (h < 1 ? 1.2 : Math.min(6, 1.2 + (h - 1) * 1.6)) });
  const surf = st(c, 'surf'), skim = st(c, 'skim');
  assert.equal(surf.class, 'improving'); assert.equal(surf.drivers[0].key, 'waves'); assert.equal(surf.reverseAt ?? null, null);
  assert.match(stabilityText(surf, fmt), /^Conditions improving — waves building around \d/);
  assert.equal(skim.class, 'improving'); assert.ok(skim.reverseAt > skim.at, JSON.stringify(skim));
  assert.match(stabilityText(skim, fmt), /, then fading after \d/);
});

test('tide-driven changes are told as the tide (steady wind and swell): skim and bodyboard move with the tide, surf holds', () => {
  const c = cond('dewey', { waves: () => 3.5 });
  assert.equal(st(c, 'surf').class, 'stable');
  for (const k of ['skim', 'body']) { const s = st(c, k); if (s.class !== 'stable') { assert.equal(s.drivers[0].key, 'tide', k); assert.match(stabilityText(s, fmt), /the tide (rising|dropping)/); } }
});

test('two drivers read naturally: "winds becoming offshore as the tide drops"', () => {
  const r = { class: 'improving', at: new Date('2026-11-24T16:00Z'), drivers: [{ key: 'wind', share: 0.6 }, { key: 'tide', share: 0.45 }], driverWords: ['winds becoming offshore', 'the tide dropping'], tideDir: 'drops' };
  assert.equal(stabilityText(r, fmt), 'Conditions improving — winds becoming offshore as the tide drops around 11:00 AM');
  assert.equal(stabilityText({ class: 'closing', shortWindow: true, at: new Date('2026-11-24T16:00Z'), drivers: [{ key: 'wind' }], driverWords: ['onshore winds increasing'] }, fmt), 'Good conditions now, but the session window may be short — onshore winds increasing around 11:00 AM');
});

test('beach differences: the same SSW → SW change turns offshore at Northside (faces 85°) but stays cross-shore at Dewey (100°)', () => {
  const steps = [0.25, 0.5, 1, 2, 3].map(h => ({ t: new Date(+NOW + h * H), wind: { mph: 12, fromDeg: h < 1 ? 190 : 232 } }));
  const s0 = { t: NOW, wind: { mph: 12, fromDeg: 190 } };
  const north = windTrend(s0, steps, spotById('northside').profile.shoreFacingDeg), dewey = windTrend(s0, steps, spotById('dewey').profile.shoreFacingDeg);
  assert.ok(north.transitions.some(x => x.to === 'offshore')); assert.equal(dewey.transitions.length, 0);
});

test('observed wind far from the forecast right now → Uncertain (the forecast\'s timing is in doubt)', () => {
  // the observed wind differs a lot from the forecast but the rating trajectory itself is flat → Uncertain
  const c = cond('dewey', { waves: () => 3.5, obsWind: { mph: 14, fromDeg: 285, gustMph: 17, t: new Date(+NOW - 10 * MIN) } });
  assert.equal(st(c, 'surf').class, 'uncertain', JSON.stringify(st(c, 'surf')));
  assert.match(stabilityText(st(c, 'surf'), fmt), /^Forecast uncertain — observed wind \(14 mph\) differs from the forecast \(6 mph\); check the live cam$/);
  // a strong onshore observation against an offshore forecast: the trajectory (observed wind fading into the
  // forecast) is reported, flagged as uncertain — never presented as a confident improvement
  const d = cond('dewey', { waves: () => 3.5, obsWind: { mph: 22, fromDeg: 100, gustMph: 28, t: new Date(+NOW - 10 * MIN) } });
  const s = st(d, 'surf');
  assert.ok(s.class === 'uncertain' || /\(timing uncertain\)$/.test(stabilityText(s, fmt)), JSON.stringify(s));
});

test('uncertainty is kept apart from deterioration: a forecast closing window stays "closing", flagged "timing uncertain"', () => {
  const c = cond('dewey', { waves: () => 3.5, wind: h => (h < 1.5 ? { mph: 5, from: 280 } : { mph: 18, from: 100, gust: 24 }), obsWind: { mph: 13, fromDeg: 285, gustMph: 16, t: new Date(+NOW - 10 * MIN) } });
  const s = st(c, 'skim');
  assert.ok(['closing', 'closing-fast'].includes(s.class), JSON.stringify(s));
  assert.match(s.uncertainty, /Observed wind/);
  assert.match(stabilityText(s, fmt), /\(timing uncertain\)$/);
});

test('insignificant changes say nothing: a drop that stays within the same rating band is not "closing"', () => {
  // surf ~ Good the whole time with a modest dip: no band change → stable
  const tl = Array.from({ length: 25 }, (_, i) => ({ t: new Date(+NOW + i * 15 * MIN), skimmable: true, wind: { mph: 8, fromDeg: 280 }, sports: { surf: { score: i < 8 ? 8.2 : 7.0, confidenceInfo: { environment: { level: 'high' } } } } }));
  const r = stabilityAt(tl, 0, () => ({ surf: 8.2 }), { facing: 100, now: NOW });
  assert.equal(r.sports.surf.class, 'stable', '8.2 → 7.0 is still Good');
  const tl2 = tl.map((x, i) => ({ ...x, sports: { surf: { ...x.sports.surf, score: i < 8 ? 7.0 : 5.8 } } }));
  assert.equal(stabilityAt(tl2, 0, () => ({ surf: 7.0 }), { facing: 100, now: NOW }).sports.surf.class, 'closing', '7.0 → 5.8 leaves Good');
});

test('the current score is independent of future deterioration: stability on/off leaves every score identical', () => {
  const wind = h => (h < 1.5 ? { mph: 5, from: 280 } : { mph: 20, from: 100 });
  const on = cond('dewey', { wind });
  setFeatureOverrides({ windowStability: false });
  let off; try { off = cond('dewey', { wind }); } finally { setFeatureOverrides({}); }
  const key = x => [x.score, x.sports?.body?.score, x.sports?.surf?.score, x.confidence];
  assert.deepEqual(on.timeline.map(key), off.timeline.map(key));
  assert.equal(off.stability, null); assert.ok(on.stability);
});

test('night and the end of the session window: no class is invented', () => {
  const night = cond('dewey', { now: new Date('2026-11-24T05:07Z') });   // 12:07 AM
  assert.equal(night.stability, null);
  const dusk = cond('dewey', { now: new Date('2026-11-24T22:40Z') });    // 5:40 PM, session ends ~5:45
  assert.ok(dusk.stability === null || dusk.stability.ending === true);
});

test('missing forecast inputs ahead → Uncertain rather than a guessed trend', () => {
  const c = cond('dewey', { waves: h => (h < 0.5 ? 2 : NaN) });
  for (const k of ['skim', 'body', 'surf']) if (c.stability.sports[k]) assert.equal(st(c, k).class, 'uncertain', k);
});

test('PirateCast line: the best sport\'s outlook only when closing / opening / uncertain; a named sport when a window opens from nothing', async () => {
  const { stabilityLine, outlookRow } = await import('../js/ui/stability.js');
  const ramp = cond('dewey', { waves: () => 3.5, wind: h => (h < 1.5 ? { mph: 5, from: 280 } : { mph: 18, from: 100, gust: 24 }) });
  const s0 = ramp.timeline[0];
  const line = stabilityLine(ramp, s0);
  assert.equal(line.cls, 'closing-fast'); assert.match(line.text, /^Window closing fast — winds turning onshore around 11:\d\d AM/);
  assert.match(outlookRow(ramp, s0), /^Skim: closing fast \(winds turning onshore\) ~11:\d\d AM · Body: closing fast/);
  assert.match(outlookRow(cond('dewey', { waves: () => 3.5, wind: () => ({ mph: 6, from: 280 }) }), cond('dewey', { waves: () => 3.5 }).timeline[0]) || '', /steady at (Poor|Fair|Good|Epic)|no window|improving|closing/);
  // a quarter-hour selection uses the hour before it
  const q = ramp.timeline.find(x => x.t - NOW > 2 * H && x.t.getUTCMinutes() === 15);
  assert.ok(stabilityLine(ramp, q) === null || typeof stabilityLine(ramp, q).text === 'string');
  const steady = cond('dewey');
  assert.equal(stabilityLine(steady, steady.timeline[0]), null, 'steady: no line');
  const build = cond('dewey', { waves: h => (h < 1 ? 0.6 : Math.min(5, 0.6 + (h - 1) * 1.6)) });
  const b0 = build.timeline[0];
  if (!b0.sports.best) assert.match(stabilityLine(build, b0).text, /^(Skimboarding|Bodyboarding|Surfing): conditions improving — waves building/);
});

test('validation tool: issued classes are scored against the later nowcasts in the archive; water-level and pressure follow-ups are counted', async () => {
  const { validate, realizedClass } = await import('../archive/tools/validate-stability.mjs');
  const { encodeBundle, FORECAST_COLUMNS } = await import('../api/_archive/core.js');
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  assert.equal(realizedClass(7, [1, 2, 3, 4, 5, 6].map(l => ({ lead: l, v: 7 - l }))), 'closing-fast');
  assert.equal(realizedClass(5, [1, 2, 3, 4, 5, 6].map(l => ({ lead: l, v: 5 + (l > 3 ? 1.2 : 0) }))), 'improving');
  assert.equal(realizedClass(5, [1, 2].map(l => ({ lead: l, v: 5 }))), null, 'too few later hours');
  const dir = mkdtempSync(join(tmpdir(), 'pv-val-')), t0 = Date.parse('2026-12-02T14:00:00Z');
  const skimAt = h => (h < 2 ? 7 : 4), cls = h => (h === 0 ? 'closing-fast' : 'stable');
  for (let h = 0; h < 8; h++) {
    const t = t0 + h * H, iso = new Date(t).toISOString(), hour = iso.slice(0, 13);
    const col = n => FORECAST_COLUMNS.indexOf(n);
    const mk = (tt, lead) => { const r = FORECAST_COLUMNS.map(() => null); r[col('t')] = new Date(tt).toISOString(); r[col('skim')] = skimAt(h + lead); r[col('body')] = 5; r[col('surf')] = 3; r[col('skimmable')] = true; r[col('stabSkim')] = cls(h); r[col('stabBody')] = 'stable'; r[col('stabSurf')] = 'stable'; r[col('windMph')] = h < 3 ? 6 : 18; r[col('windFrom')] = h < 3 ? 280 : 100; r[col('anomalyFt')] = 0.5 * 0.5 ** (lead / 12); r[col('anomalyV2Ft')] = 0.5; return r; };
    const hours = { columns: FORECAST_COLUMNS, rows: [0, 1, 2, 3, 4, 5, 6, 7].map(l => mk(t + l * H, l)) };
    const inputs = { waterLevel: { status: 'live', nowM: 0.5 / FT }, stabilityNow: { pressure: { status: 'ok', trend: h === 0 ? 'falling-rapidly' : 'steady' } } };
    const p = join(dir, 'v1', 'hourly', hour.slice(0, 4), hour.slice(5, 7), hour.slice(8, 10)); mkdirSync(p, { recursive: true });
    writeFileSync(join(p, `${hour}.ndjson.gz`), encodeBundle({ hour, collectedAt: iso, versions: {} }, { forecasts: [{ spot_id: 'dewey', issued_at: iso, hours: JSON.stringify(hours), inputs }] }).body);
  }
  const v = validate(dir);
  assert.equal(v.hours, 8);
  assert.equal(v.stability.skim.confusion['closing→closing'], 1, JSON.stringify(v.stability.skim));
  assert.equal(v.stability.skim.closingPrecision, 1);
  assert.ok(v.waterLevel.maeFtTwoGauge === 0 && v.waterLevel.maeFtOriginalRule > 0);
  assert.equal(v.pressure.notes, 1); assert.equal(v.pressure.followedByChange, 1);
});

test('missing or stale observations never read as more certain: missing buoy check / live wind / gauges add notes and only lower confidence', () => {
  const c = cond('dewey', { waves: () => 3.5, waterLevel: live(null, null) });   // no spectra, no observed wind, no gauge reading
  const f = c.timeline[0].sports.skim.confidenceInfo.factors.join(' | ');
  assert.match(f, /No recent buoy check/); assert.match(f, /No live wind observation/); assert.match(f, /Live water level unavailable/);
  const fresh = cond('dewey', { waves: () => 3.5, waterLevel: live(0.17, 0.17), obsWind: { mph: 6, fromDeg: 280, gustMph: 9, t: new Date(+NOW - 10 * MIN) } });
  assert.ok(fresh.timeline[0].sports.skim.confidenceInfo.value > c.timeline[0].sports.skim.confidenceInfo.value, 'with the observations, confidence is higher');
  // stale pressure: no trend, no note; stale wind observation (> 1.5 h): no mismatch claim
  const sp = cond('dewey', { pressure: pSeries(-2, NOW, 90), obsWind: { mph: 25, fromDeg: 100, t: new Date(+NOW - 3 * H) } });
  assert.equal(sp.stability.pressure.note, null); assert.equal(sp.stability.mismatch, null);
});

test('evaluation reports: environmental accuracy vs measurements (with persistence skill), regimes, beaches, cause checks, and no rating used as truth', async () => {
  const { reports, toMarkdown } = await import('../archive/tools/evaluate.mjs');
  const { encodeBundle, FORECAST_COLUMNS } = await import('../api/_archive/core.js');
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'pv-eval-')), t0 = Date.parse('2026-12-02T12:00:00Z'), col = n => FORECAST_COLUMNS.indexOf(n);
  const obsWind = t => ((t - t0) / H < 4 ? { s: 5 / 1.15078, d: 280 } : { s: 16 / 1.15078, d: 60 });      // turns NE 16 mph after 4 h
  const hsAt = t => 0.5 + 0.05 * ((t - t0) / H);
  const iso6 = t => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
  for (let h = 0; h < 12; h++) {
    const issued = t0 + h * H + 7 * 6e4, hour = new Date(t0 + h * H).toISOString().slice(0, 13);
    const coops = [], preds = [];
    for (let k = 0; k < 10; k++) { const t = t0 + h * H - 54 * 6e4 + k * 6 * 6e4; const w = obsWind(t); coops.push({ station: '8557380', product: 'wind', t: new Date(t).toISOString(), value: { t: iso6(t), s: String(w.s), d: String(w.d) } }); coops.push({ station: '8557380', product: 'water_level', t: new Date(t).toISOString(), value: { t: iso6(t), v: String(2 + 0.6) } }); preds.push({ t: iso6(t), v: '2.0' }); }
    const buoy = [{ station: '44084', t: new Date(t0 + h * H - 34 * 6e4).toISOString(), row: { WVHT: String(hsAt(t0 + h * H - 34 * 6e4)), DPD: '9' } }, { station: '44084', t: new Date(t0 + h * H - 4 * 6e4).toISOString(), row: { WVHT: String(hsAt(t0 + h * H - 4 * 6e4)), DPD: '9' } }];
    const rows = [0, 1, 2, 3, 4, 5, 6, 8].map(l => { const r = FORECAST_COLUMNS.map(() => null), t = l === 0 ? issued : t0 + (h + l) * H; r[col('t')] = new Date(t).toISOString(); r[col('skim')] = 6; r[col('body')] = 4; r[col('surf')] = 3; r[col('skimmable')] = true; r[col('hsFt')] = hsAt(t) * 3.28084 + 0.3; r[col('modelFt')] = hsAt(t) * 3.28084 + 0.8; r[col('tp')] = 9; r[col('windMph')] = 5; r[col('windFrom')] = 280; r[col('anomalyFt')] = 0.6 * 0.5 ** (l / 12); r[col('anomalyV2Ft')] = 0.6; return r; });
    const inputs = { waterLevel: { status: 'live', nowM: 0.6 / 3.28084, stations: [{ id: '8557380', used: true, w: 1 }] }, stabilityNow: { sports: { skim: { class: 'stable', drivers: [] }, surf: { class: h === 0 ? 'closing' : 'stable', at: new Date(t0 + 4 * H).toISOString(), drivers: [{ key: 'wind', share: 0.9 }] } } } };
    const body = JSON.stringify({ predictions: preds });
    const p = join(dir, 'v1', 'hourly', hour.slice(0, 4), hour.slice(5, 7), hour.slice(8, 10)); mkdirSync(p, { recursive: true });
    writeFileSync(join(p, `${hour}.ndjson.gz`), encodeBundle({ hour, collectedAt: new Date(issued).toISOString(), versions: {} }, { forecasts: [{ spot_id: 'dewey', issued_at: new Date(issued).toISOString(), hours: JSON.stringify({ columns: FORECAST_COLUMNS, rows }), inputs }], coops_obs: coops, buoy_bulk: buoy, inputs: [{ url: 'https://x/datagetter?application=pirate_view&product=predictions&datum=MLLW&range=7&station=8557380', sha256: 'h' + h, body }] }).body);
  }
  const [R] = reports(dir, { days: [7] });
  const E = R.environment;
  assert.ok(E.waveHeightFt['used (hybrid)'].byLead['0-3h'].n > 0);
  assert.ok(E.waveHeightFt['used (hybrid)'].byLead['0-3h'].mae < E.waveHeightFt['raw model'].byLead['0-3h'].mae, 'hybrid closer than raw (by construction)');
  assert.ok(Math.abs(E.waveHeightFt['used (hybrid)'].byBeach.dewey.bias - 0.3) < 0.05);
  assert.ok(E.windSpeedMph.byRegime['northeast-wind'].n > 0 && E.windSpeedMph.byRegime['northeast-wind'].bias < -8, 'forecast missed the NE wind');
  assert.ok(E.waterResidualFt['two-gauge (shadow)'].byLead['3-6h'].mae < 0.01 && E.waterResidualFt['production rule'].byLead['3-6h'].mae > 0.1);
  assert.equal(E.waterResidualFt['two-gauge (shadow)'].byRegime.surge, undefined, 'a 0.18 m residual is not a surge (≥ 0.3 m)');
  assert.equal(R.sessionWindows.causes.surf['closing:wind:observed'], 1, JSON.stringify(R.sessionWindows));
  assert.ok(R.sessionWindows.unflagged.skim.observedWindDeterioration > 0, 'stable skim class before an observed onshore/NE ramp is counted');
  assert.equal(R.skimQuality.sessions, 0); assert.match(R.notes.join(' '), /rider-logged sessions/);
  const md = toMarkdown('t', R); assert.match(md, /NOT ground truth/); assert.match(md, /Evidence only/);
});
