// Breaking wave height from the separated swells, and the Skim / Bodyboard / Surf ratings.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBulletin, bullUrl } from '../api/swell.js';
import { wrapSwell } from '../js/data/swell.js';
import { toBreaking, aimedShare, sizeWords, SHELF_K } from '../js/engine/surf.js';
import { FT, normalizedTide } from '../js/engine/physics.js';
import { skimScore } from '../js/engine/skim/engine.js';
import { getSkimConfig } from '../js/config/calibration.js';
import { makeTide } from '../js/engine/tide.js';
import { stationRange } from '../js/engine/conditions.js';
import { rateSports, sportProfile, bestSport } from '../js/engine/sports.js';
import { spotById } from '../js/config/spots.js';

const BULL = readFileSync(new URL('./fixtures/swell/gfswave.44009.2026112812.bull', import.meta.url), 'utf8'); // real NOAA bulletin
const parsed = parseBulletin(BULL);

test('GFS-Wave bulletin: cycle, hourly rows 0–168 h with no gaps, directions turned to "coming from"', () => {
  assert.equal(parsed.run, '2026112812'); assert.equal(parsed.runTime, '2026-11-28T12:00:00.000Z');
  assert.deepEqual(parsed.hours.map(h => h[0]), Array.from({ length: 169 }, (_, i) => i));
  // 2026-11-28 19Z (fh 7): wind sea toward 102° (from 282, the WNW wind), SSW swell toward 14 (from 194), ESE swell toward 278 (from 98)
  assert.deepEqual(parsed.hours[7][1], [[1.1, 4.6, 282, 1], [0.91, 7.7, 194, 0], [0.46, 9.5, 98, 0]]);
  assert.ok(JSON.stringify(parsed).length < 12000, 'small JSON');
  assert.equal(bullUrl('20261128', '12'), 'https://nomads.ncep.noaa.gov/pub/data/nccf/com/gfs/prod/gfs.20261128/12/wave/station/bulls.t12z/gfswave.44009.bull');
});

test('month roll-over in the bulletin rows (only day and hour are printed)', () => {
  const t = 'Cycle    : 20261230 18 UTC\n | 30 18 | 1.0  1   |   1.00  8.0  90 |\n | 31 23 | 1.0  1   |   1.00  8.0  90 |\n |  1  0 | 1.0  1   |   1.00  8.0  90 |\n';
  assert.deepEqual(parseBulletin(t).hours.map(h => h[0]), [0, 29, 30]);
});

test('wrapSwell: nearest model hour, nothing outside the run', () => {
  const w = wrapSwell(parsed);
  assert.deepEqual(w.at(new Date('2026-11-28T19:20Z')).map(p => p.fromDeg), [282, 194, 98]);
  assert.equal(w.at(new Date('2026-11-28T09:00Z')), null);
  assert.equal(w.at(new Date('2026-12-06T00:00Z')), null);
});

// ---------- shared wave estimate (engine/surf.js): no double transformation ----------
test('Bethany 2026-11-28 3 PM: the bulletin gives geometry only — the NWPS height is not scaled by the aimed share again', () => {
  const parts = wrapSwell(parsed).at(new Date('2026-11-28T19:00Z'));
  const a = aimedShare(parts, 100);
  assert.ok(Math.abs(a.share - 0.203) < 0.01 && Math.abs(a.periodS - 9.5) < 0.01 && Math.abs(a.fromDeg - 98) < 0.5, JSON.stringify(a));
  const w = { ft: 2.32, periodS: 9.9, fromDeg: 151, source: 'model' };
  const b = toBreaking(w, parts, 100), none = toBreaking(w, null, 100);
  // no SWELL height in this record: with the offshore partitions, the non-local ENERGY share (not the
  // aimed share) estimates it, labelled; without them the total, labelled (confidence capped low)
  const nlShare = parts.filter(q => !q.local).reduce((a, q) => a + q.hsM ** 2, 0) / parts.reduce((a, q) => a + q.hsM ** 2, 0);
  assert.equal(b.approachKind, 'estimated'); assert.ok(Math.abs(b.approachHsM - (2.32 / FT) * Math.sqrt(nlShare)) < 1e-9);
  assert.ok(Math.abs(none.approachHsM - 2.32 / FT) < 1e-9 && none.approachKind === 'total');
  const aimedOnly = toBreaking({ ...w, fromDeg: 60 }, parts, 100);
  assert.equal(aimedOnly.ft, b.ft, 'the estimate does not depend on direction: no second directional transformation');
  assert.ok(b.split && Math.abs(b.geometry.share - 0.203) < 0.01, 'geometry kept for peel / closeout / longshore');
  assert.equal(b.teApprox, 'approx. 0.9·Tp', 'no SWELL split → sea-dominated default'); assert.ok(Math.abs(b.te - 0.9 * 9.9) < 1e-9);
  assert.equal(SHELF_K, 0.55);
  // NWPS SWELL height, when served, is the approach height (the offshore-blown wind sea left out)
  const sw = toBreaking({ ...w, swellFt: 1.6 }, parts, 100);
  assert.ok(Math.abs(sw.approachHsM - 1.6 / FT) < 1e-9 && sw.approachKind === 'swell' && sw.ft < none.ft && sw.hsFt === 2.32);
});

test('surf height grows with period; direction does not scale it a second time; size words', () => {
  const at = (hsFt, T, from) => toBreaking({ ft: hsFt, periodS: T, fromDeg: from, source: 'model' }, [{ hsM: hsFt / FT, periodS: T, fromDeg: from }], 100).ft;
  assert.ok(at(3, 12, 100) > at(3, 8, 100));
  assert.equal(at(3, 10, 100), at(3, 10, 150), 'NWPS has already refracted the swell to the node');
  assert.ok(Math.abs(at(3, 10, 100) - 2.6) < 0.2, 'a 3 ft 10 s nearshore height → about thigh–waist surf');
  assert.deepEqual([0.5, 1, 1.5, 2.5, 3.5, 5, 6, 8].map(sizeWords), ['flat', 'shin to knee', 'knee to thigh', 'thigh to waist', 'waist to chest', 'chest to head', 'head high', 'overhead']);
  // the NWS surf-zone height (non-model) is left as it is
  assert.deepEqual(toBreaking({ ft: 2, periodS: null, source: 'fcst' }, null, 100), { ft: 2, periodS: null, source: 'fcst' });
});

// ---------- ratings on the shared sample ----------
const bethany = spotById('bethany'), CFG = getSkimConfig('bethany');
const env = s => ({ ...s, waves: s.waves && toBreaking({ source: 'model', ...s.waves }, null, bethany.profile.shoreFacingDeg) });
const rate = s0 => { const s = env(s0); return rateSports(bethany, s, skimScore(s, { spot: bethany, cfg: CFG })); };
// low incoming (normalized tide 0.28), light offshore wind
const good = { t: new Date('2026-11-28T17:00Z'), tide: { height: 1.0, phase: 0.35, rising: true, rateFtHr: 0.8 }, tideNorm: 0.28, anomalyFt: 0, wind: { mph: 5, fromDeg: 280, gustMph: 8 }, pop: 0, thunder: 0, daylight: true };
const W = (ft, periodS) => ({ ft, periodS, fromDeg: 100 });

test('Bethany regression: a7ece3e vs the Skim Engine on identical recorded inputs (result recorded, not forced)', () => {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/regression/bethany-2026-11-28T20Z.json', import.meta.url), 'utf8'));
  const t = new Date(fx.t), tide = makeTide(fx.tideEvents.map(e => ({ ...e, t: new Date(e.t) })));
  const tt = tide.at(t), range = stationRange(fx.tideStation, tide);
  assert.equal(range.estimated, true, 'Rehoboth has no published datums'); assert.equal(range.mhhw, 4.4, 'NOAA subordinate ratio 1.13 × OC pier range 3.89');
  const s = { t, waves: toBreaking(fx.nwps, null, 100), tide: tt, tideNorm: normalizedTide(tt.height, range.mhhw), anomalyFt: 0, wind: fx.wind, pop: 0, thunder: 0, daylight: true };
  const r1 = skimScore(s, { spot: bethany, cfg: CFG }), r2 = skimScore(s, { spot: bethany, cfg: CFG });
  assert.deepEqual(r1, r2, 'deterministic');
  assert.equal(tt.rising, false); assert.ok(tt.height > 0.6 && tt.height < 1.4, tt.height);
  // what changed in the explanation: the old engine called a falling tide toward low "the sweet spot"
  assert.ok(fx.old.reasons.includes('+Tide in the sweet spot'));
  assert.ok(r1.reasons.some(x => x.sign === '-' && /Outgoing toward low/.test(x.text)), JSON.stringify(r1.reasons));
  assert.ok(r1.reasons.some(x => x.sign === '-' && /Breezy/.test(x.text)));
  assert.ok(!r1.reasons.some(x => /sweet spot/.test(x.text)));
  // recorded result (update deliberately, with the reason, when calibration changes)
  // history of this snapshot: 6.0 (weighted mean only) → 5.0 (hard limiting ceiling, removed in the
  // audit as a rigid bias) → 5.7 (smooth weakest-link penalty) → 5.8 (Rehoboth MHHW from NOAA's
  // subordinate-station ratio, 4.40 ft, instead of a few days' predicted highs, 4.87). Never tuned.
  assert.equal(r1.score, 5.8); assert.equal(r1.label, 'FAIR');
  assert.ok(r1.score < fx.old.score);
  // the same moment from the buoy 1 km offshore (0.6 m, 10 s, from 122°) as the approach height
  const sb = { ...s, waves: toBreaking({ ft: fx.buoy44084.hsM * FT, periodS: fx.buoy44084.dpdS, fromDeg: fx.buoy44084.mwdDeg, source: 'model' }, null, 100) };
  const rb = skimScore(sb, { spot: bethany, cfg: CFG });
  assert.ok(rb.score >= 4 && rb.score < 6.5, rb.score);
});

test('small clean waves can be Fair, never Epic; knee-to-waist low incoming light offshore is Epic', () => {
  assert.ok(rate({ ...good, waves: W(0.7, 8) }).skim.score < 4);
  const shin = rate({ ...good, waves: W(1.1, 9) }).skim; assert.ok(shin.score >= 4 && shin.score < 6.5, shin.score);
  assert.ok(rate({ ...good, waves: W(2, 8) }).skim.score >= 8.5, 'knee to thigh, low incoming, light offshore');
});

test('each sport peaks at its own size: skim knee–waist, bodyboard chest-high, surf head-high and up', () => {
  const chest = rate({ ...good, waves: W(4.5, 12) }), big = rate({ ...good, waves: W(8, 14) }), knee = rate({ ...good, waves: W(1.8, 8) });
  assert.equal(knee.best.sport, 'skim');
  assert.equal(chest.best.sport, 'body'); assert.ok(chest.skim.score < 5, 'chest-high at low tide breaks on the outer bar for skimming');
  assert.equal(big.best.sport, 'surf'); assert.ok(big.surf.score > big.body.score);
});

test('strong gusts hurt even when the wind is offshore', () => {
  const calm = rate({ ...good, waves: W(2, 8), wind: { mph: 12, fromDeg: 280, gustMph: 15 } });
  const gusty = rate({ ...good, waves: W(2, 8), wind: { mph: 12, fromDeg: 280, gustMph: 28 } });
  assert.ok(gusty.skim.score < calm.skim.score && gusty.skim.reasons.some(x => /gusts/i.test(x.text)));
});

test('bodyboard / surf profiles keep each beach\'s orientation and wind shelter; no inlet-current limit without a current station', () => {
  const ns = spotById('northside');
  for (const k of ['body', 'surf']) {
    const p = sportProfile(ns, k);
    assert.equal(p.shoreFacingDeg, 85); assert.deepEqual(p.wind.shelteredFrom, [150, 210]);
    assert.equal(p.tide.maxRateFtHr, null, 'NOAA has no current prediction at Indian River Inlet: no rate-of-rise "current" penalty');
  }
  assert.equal(sportProfile(spotById('conquest'), 'surf'), null, 'unrated beaches stay unrated for every sport');
  assert.equal(bestSport({ skim: { score: 6 }, body: { score: 6 }, surf: { score: 5 } }).sport, 'skim', 'ties go to skim');
  assert.equal(bestSport({ skim: { score: 3.9 }, body: { score: 2 }, surf: { score: 1 } }), null, 'nothing at least FAIR → "No standout conditions"');
});

test('/api/swell finds the newest posted bulletin (today, then yesterday; never a future cycle)', async () => {
  const { latestBulletin } = await import('../api/swell.js');
  const asked = [];
  const posted = new Set(['20261128/06', '20261127/18']);
  const f = async url => { const m = /gfs\.(\d{8})\/(\d{2})\//.exec(url); const k = `${m[1]}/${m[2]}`; asked.push(k);
    return posted.has(k) ? { ok: true, text: async () => BULL.replace('20261128 12', `${m[1]} ${m[2]}`) } : { ok: false }; };
  const d = await latestBulletin(Date.UTC(2026, 10, 28, 13, 30), f);
  assert.equal(d.run, '2026112806');
  assert.deepEqual(asked, ['20261128/12', '20261128/06'], '18Z not asked (future); 12Z not posted yet');
  const none = await latestBulletin(Date.UTC(2026, 10, 28, 13, 30), async () => ({ ok: false }));
  assert.equal(none, null);
});

// 2026-12-03 audit: NOAA pads the cycle hour with a space for 00Z / 06Z ("Cycle    : 20261203  0 UTC");
// the parser used to require two digits, so every 00Z and 06Z run was skipped (production served 18Z of the
// day before until ~17:30Z). Header and rows below are the real 2026-12-03 00Z / 06Z bulletin lines for 44009.
test('GFS-Wave bulletins with an unpadded 00Z / 06Z cycle hour are parsed (not skipped)', async () => {
  const { parseBulletin, latestBulletin } = await import('../api/swell.js');
  const b00 = '  Location : 44009      (38.46N  74.70W)\n  Model    : spectral resolution for points\n  Cycle    : 20261203  0 UTC\n |  3  0 | 0.40  1   |   0.37  6.4 326 |                 |\n';
  const b06 = '  Location : 44009      (38.46N  74.70W)\n  Cycle    : 20261203  6 UTC\n |  3  6 | 0.37  2   |   0.27  6.1 331 |   0.24  7.5 303 |\n';
  const a = parseBulletin(b00), b = parseBulletin(b06);
  assert.equal(a.run, '2026120300'); assert.equal(a.runTime, '2026-12-03T00:00:00.000Z'); assert.equal(a.hours[0][0], 0);
  assert.equal(b.run, '2026120306'); assert.equal(b.hours[0][1].length, 2);
  // the newest posted run wins: at 10:51Z on 12-03 the 06Z run is not posted yet, 00Z is → 00Z (was: 12-02 18Z)
  const posted = { '2026120300': b00 };
  const f = async u => { const m = /gfs\.(\d{8})\/(\d{2})\//.exec(u); const t = posted[m[1] + m[2]]; return t ? new Response(t) : new Response('', { status: 404 }); };
  const got = await latestBulletin(Date.parse('2026-12-03T10:51:00Z'), f);
  assert.equal(got.run, '2026120300');
});

// 2026-12-03 audit — approach V2 (flag approachV2, ON by default since wave pipeline 2.2.0): SWAN HSWELL is
// the < 0.1 Hz energy only, so 6–10 s swell was missing from the approach height. 2026-12-03 11Z Dewey: NWPS
// total 1.0 ft, HSWELL 0.23 ft, buoy 44084 measured 0.37 m of onshore swell, GFS-Wave one 0.35 m 6.5 s field
// from 149° (not flagged local), wind 2.7 mph.
test('approach V2: max(HSWELL, total × √arriving-swell share); flag can be switched off', async () => {
  const { setFeatureOverrides } = await import('../js/config/features.js');
  const w = { ft: 1.0, swellFt: 0.23, periodS: 7.2, fromDeg: 145, source: 'model' }, calm = { mph: 2.7, fromDeg: 192 };
  const parts = [{ hsM: 0.35, periodS: 6.5, fromDeg: 149, local: false }];
  const on = toBreaking(w, parts, 100, calm);
  assert.equal(on.approachKind, 'swell+'); assert.ok(Math.abs(on.approachHsM - 1.0 / FT) < 1e-9, 'all offshore energy is arriving swell');
  setFeatureOverrides({ approachV2: false });
  try { const off = toBreaking(w, parts, 100, calm); assert.equal(off.approachKind, 'swell'); assert.ok(Math.abs(off.approachHsM - 0.23 / FT) < 1e-9, 'off = the 2.1.0 behaviour'); }
  finally { setFeatureOverrides({}); }
  // energy → height: Hs² adds over fields, so a share s of the energy is √s of the height (not s)
  const half = toBreaking(w, [{ hsM: 0.3, periodS: 8, fromDeg: 110, local: false }, { hsM: 0.3, periodS: 6, fromDeg: 280, local: false }], 100, calm);
  assert.ok(Math.abs(half.approachHsM - (1.0 / FT) * Math.SQRT1_2) < 1e-9, 'half the energy heading in → 0.707 × the height');
  // excluded: GFS '*' local fields, short-period (< 5 s) fields, fields heading out to sea
  const mixed = toBreaking(w, [{ hsM: 0.3, periodS: 6.5, fromDeg: 149, local: false }, { hsM: 0.3, periodS: 6, fromDeg: 120, local: true }, { hsM: 0.3, periodS: 4, fromDeg: 120, local: false }, { hsM: 0.3, periodS: 7, fromDeg: 280, local: false }], 100, calm);
  assert.ok(Math.abs(mixed.approachHsM - (1.0 / FT) * 0.5) < 1e-9);
  // never above the model total, never below HSWELL (no double counting: max, not sum)
  for (const p of [parts, [{ hsM: 2, periodS: 12, fromDeg: 100, local: false }]]) { const b = toBreaking(w, p, 100, calm); assert.ok(b.approachHsM <= 1.0 / FT + 1e-12 && b.approachHsM >= 0.23 / FT - 1e-12); }
  // 11-28 Bethany (K's calibration case): HSWELL above the estimate → unchanged
  const nov28 = toBreaking({ ft: 0.70 * FT, swellFt: 0.35 * FT, periodS: 9.9, fromDeg: 151, source: 'model' },
    [{ hsM: 1.07, periodS: 4.4, fromDeg: 282, local: true }, { hsM: 0.88, periodS: 7.7, fromDeg: 200, local: false }, { hsM: 0.44, periodS: 9.5, fromDeg: 98, local: false }], 100, { mph: 11.9, fromDeg: 270 });
  assert.equal(nov28.approachKind, 'swell'); assert.ok(Math.abs(nov28.approachHsM - 0.35) < 1e-9);
});

test('approach V2 never turns wind chop into swell: onshore wind sea and storms add nothing', () => {
  // nearshore peak wind-forced (c_p(6 s) = 9.4 m/s < 1.5 · 20 mph onshore = 13.4 m/s): keep HSWELL
  const chop = toBreaking({ ft: 3.0, swellFt: 0.4, periodS: 6, fromDeg: 95, source: 'model' }, [{ hsM: 0.9, periodS: 6, fromDeg: 100, local: false }], 100, { mph: 20, fromDeg: 95 });
  assert.equal(chop.approachKind, 'swell');
  // nor-easter: 25 mph onshore, 9 s peak (c_p 14 m/s < 16.8) — HSWELL only (the 2.1.0 value)
  const storm = toBreaking({ ft: 9.0, swellFt: 3.0, periodS: 9, fromDeg: 70, source: 'model' }, [{ hsM: 2.6, periodS: 9, fromDeg: 60, local: false }, { hsM: 1.0, periodS: 12, fromDeg: 100, local: false }], 100, { mph: 25, fromDeg: 50 });
  assert.equal(storm.approachKind, 'swell'); assert.ok(Math.abs(storm.approachHsM - 3.0 / FT) < 1e-9);
  // a partition the beach wind is forcing is excluded even if GFS-Wave (offshore) did not flag it
  // 16 mph from 150°: the 6.5 s field from 150° is wind-forced (x = 1.5·7.2/10.1 = 1.06 ≥ 1), the 9 s field from
  // 100° is not (x = 1.5·7.2·cos50°/14.0 = 0.49) and neither is the nearshore 9 s peak → only the 9 s field counts
  const seaBreeze = toBreaking({ ft: 2.0, swellFt: 0.2, periodS: 9, fromDeg: 100, source: 'model' }, [{ hsM: 0.4, periodS: 6.5, fromDeg: 150, local: false }, { hsM: 0.4, periodS: 9, fromDeg: 100, local: false }], 100, { mph: 16, fromDeg: 150 });
  assert.ok(Math.abs(seaBreeze.approachHsM - (2.0 / FT) * Math.SQRT1_2) < 1e-9, 'the field forced by the beach wind is local sea, even unflagged offshore');
});

test('approach V2 is continuous: no step in period, direction or wind (the classification edges are ramps)', () => {
  const at = o => toBreaking({ ft: 2.5, swellFt: 0.5, periodS: o.tp ?? 9, fromDeg: o.dir ?? 100, source: 'model' }, [{ hsM: 0.76, periodS: o.tp ?? 9, fromDeg: o.dir ?? 100, local: false }], 100, { mph: o.mph ?? 4, fromDeg: o.wdir ?? 280 }).approachHsM;
  const worst = (k, a, b, st) => { let m = 0, prev = null; for (let x = a; x <= b; x += st) { const v = at({ [k]: x }); if (prev != null) m = Math.max(m, Math.abs(v - prev)); prev = v; } return m; };
  // the approach can rise from HSWELL (0.15 m) to the total (0.76 m) across an edge: ≤ 3 cm per step (no jump)
  assert.ok(worst('tp', 4, 12, 0.05) < 0.03, 'period');            // per 0.05 s
  assert.ok(worst('dir', 0, 359, 1) < 0.03, 'swell direction');    // per degree
  assert.ok(worst('mph', 0, 40, 0.2) < 0.03 && worst('wdir', 0, 359, 1) < 0.03, 'wind');
});
