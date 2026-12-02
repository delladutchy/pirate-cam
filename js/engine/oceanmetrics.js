// Ocean Metrics for one beach — a view model only. Every number comes from an existing engine or
// source, says where it comes from, and whether it is MEASURED (live, now only) or MODELED (forecast
// at any time). Nothing here enters a rating. Pure: no DOM, no I/O.
//
// Sources, kept apart (they describe different places):
//   NDBC buoy 44084 (measured; ~1 km off Bethany in 10.6 m of water) — now only: partitioned spectrum
//                                           (systems, Hs, Tp, Te, spread); with ?detail=1 also the raw
//                                           bands (directional spectrum, sets)
//   NOAA GFS-Wave at station 44009 (modeled; ~32 km offshore, deep water) — separate swell fields, hourly, 7 days
//   NOAA NWPS at the beach's node (~1 km off the beach, modeled) — Hs, Tp, swell height (Te derived)
//   Breaking waves at the sand are NOT measured or modeled here (no bathymetry); none are invented.
//
// Physics (js/engine/physics.js): energy density E = ρ g Hs² / 16 (J/m²) — energy per square metre of sea
// surface; wave power P = E · Cg (kW per metre of wave crest), here the DEEP-WATER approximation
// P₀ ≈ 0.49 Hs² Te where the depth is unknown (the NWPS node); at the buoy, whose depth is known (10.6 m),
// linear theory at that depth. Neither is the energy reaching the sand (needs bathymetry).
import { energyDensity, wavePowerKW, energyPeriodFromPeak, deepWaterLength, angDiff, FT } from './physics.js';
import { surfaceQuality, SURFACE } from './surface.js';
import { aimedShare, toBreaking } from './surf.js';
import { trackSystems, systemsAt, colorMeasured } from './swelltrack.js';
import { longPeriodShare, spectralPowerKW } from './dirspec.js';
import { seaState } from './spectrum.js';
import { OCEAN_METRICS_CONFIG } from '../config/oceanmetrics.js';
import { BUOYS, distanceKm } from '../config/buoys.js';

export const OCEAN_METRICS_VERSION = '0.3.0';
const HOUR = 3600e3, MIN = 60e3;
const RANK = ['Primary', 'Secondary', 'Tertiary', '4th', '5th', '6th'];
const finite = Number.isFinite;
const r = (x, d = 2) => (finite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

/** How a wave system meets a beach facing `facing`° (the shore normal, pointing to sea). */
export function aimFor(fromDeg, facing) {
  if (!finite(fromDeg) || !finite(facing)) return null;
  const a = angDiff(fromDeg, facing);
  return a < 45 ? 'straight in' : a < 90 ? 'angled' : a <= 120 ? 'glancing' : 'away from beach';
}
/** Deep-water steepness Hs / L₀ and a word for it. */
export function steepness(hsM, tpS, cfg = OCEAN_METRICS_CONFIG.steepness) {
  if (!(hsM > 0) || !(tpS > 0)) return null;
  const s = hsM / deepWaterLength(tpS);
  return { value: r(s, 4), word: s < cfg.gentle ? 'gentle' : s < cfg.steep ? 'moderate' : 'steep' };
}

function ranked(list, facing, cfg = OCEAN_METRICS_CONFIG) {
  const total = list.reduce((a, c) => a + c.hsM * c.hsM, 0);
  return list.map(c => ({ ...c, share: total > 0 ? c.hsM * c.hsM / total : null }))
    .filter(c => c.hsM >= cfg.minComponentM && (c.share == null || c.share >= cfg.minComponentShare))
    .sort((a, b) => b.hsM - a.hsM).slice(0, cfg.maxComponents)
    .map((c, i) => ({ ...c, rank: RANK[i], aim: aimFor(c.fromDeg, facing), steep: steepness(c.hsM, c.tpS) }));
}
/** Measured systems (buoy partitions, classified). */
const measuredList = ss => (ss.partitions || []).map(p => ({ hsM: p.hm0, tpS: p.tp, teS: p.te, fromDeg: p.dir, spreadDeg: finite(p.spread) ? p.spread : null,
  kind: p.kind === 'wind-sea' ? 'wind sea' : p.kind === 'swell' ? 'swell' : 'unclassified', longShare: finite(p.longShare) ? p.longShare : null }));
/** Modeled offshore fields (GFS-Wave point 44009), with their tracked system and color. */
const modeledList = parts => (parts || []).map(p => ({ hsM: p.hsM, tpS: p.periodS, teS: null, fromDeg: p.fromDeg, spreadDeg: null, kind: p.local ? 'wind sea' : 'swell', longShare: null,
  system: p.system ?? null, color: finite(p.color) ? p.color : p.local ? -1 : null }));

// ---------------- the forecast series (cached per conditions object) ----------------
const seriesCache = new WeakMap();
/** Hourly model series for the whole forecast + tracked GFS-Wave systems.
 *  points: [{ t, hsM, tpS, teS, powerKW, energyJm2, swellHsM, windSeaShare, longShare, aimed }] — all MODELED:
 *  Hs/Tp/Te/swell at the NWPS node; longShare and systems from the offshore GFS-Wave fields. */
export function oceanSeries(cond, cfg = OCEAN_METRICS_CONFIG) {
  if (!cond || !Array.isArray(cond.timeline)) return { points: [], systems: [] };
  const hit = seriesCache.get(cond);
  if (hit && hit.cfg === cfg) return hit.v;
  const facing = cond.spot?.profile?.shoreFacingDeg ?? null;
  const hourly = cond.timeline.filter((s, i) => i > 0 && new Date(s.t).getUTCMinutes() === 0);
  const points = [], hours = [];
  for (const s of hourly) {
    const w = s.waves;
    if (!w || w.source !== 'model' || !finite(w.hsFt)) continue;
    const hs = w.hsFt / FT, te = finite(w.te) ? w.te : null, sw = finite(w.swellFt) ? w.swellFt / FT : null;
    const parts = w.geometry?.parts || cond.swellFields?.at(new Date(s.t)) || null;   // beaches without an orientation have no geometry
    let longShare = null;
    if (parts && parts.length) {
      const E = parts.reduce((a, p) => a + p.hsM * p.hsM, 0);
      longShare = E > 0 ? parts.filter(p => p.periodS >= cfg.longPeriodS).reduce((a, p) => a + p.hsM * p.hsM, 0) / E : null;
      hours.push({ t: new Date(s.t), parts });
    }
    points.push({ t: new Date(s.t), hsM: r(hs, 3), tpS: r(w.periodS, 1), teS: r(te, 2), powerKW: te ? r(wavePowerKW(hs, te, null), 3) : null, energyJm2: Math.round(energyDensity(hs)),
      swellHsM: r(sw, 3), windSeaShare: sw != null && hs > 0 ? r(Math.max(0, 1 - (sw / hs) ** 2), 3) : null, longShare: r(longShare, 3), aimed: finite(w.aimed) ? r(w.aimed, 3) : null });
  }
  // earlier hours (up to 26 h back, never before the loaded run's first hour): the SAME runs as issued —
  // the NWPS run and the GFS-Wave fields answer only inside their run, so nothing is extrapolated.
  // Kept apart from `points` (which start after Now) and flagged as earlier hours of the forecast.
  const past = { points: [], offshore: [] }, pastHours = [];
  const t0 = Math.floor(+cond.now / HOUR) * HOUR, first = hourly[0] ? +new Date(hourly[0].t) : t0 + HOUR;
  if (cond.nwpsRun || cond.swellFields) for (let t = t0 - 26 * HOUR; t < first; t += HOUR) {
    const at = new Date(t), parts = cond.swellFields?.at(at) || null;
    const n = cond.nwpsRun?.at(at);
    if (n && finite(n.ft)) {
      const b = toBreaking(n, parts, facing), hs = n.ft / FT, sw = finite(n.swellFt) ? n.swellFt / FT : null;
      past.points.push({ t: at, past: true, hsM: r(hs, 3), tpS: r(n.periodS, 1), teS: r(b?.te, 2), powerKW: finite(b?.te) ? r(wavePowerKW(hs, b.te, null), 3) : null,
        swellHsM: r(sw, 3), windSeaShare: sw != null && hs > 0 ? r(Math.max(0, 1 - (sw / hs) ** 2), 3) : null });
    }
    if (parts && parts.length) {
      pastHours.push({ t: at, parts });
      const E = parts.reduce((a, p) => a + p.hsM * p.hsM, 0), Eloc = parts.filter(p => p.local).reduce((a, p) => a + p.hsM * p.hsM, 0);
      past.offshore.push({ t: at, past: true, powerKW: r(parts.reduce((a, p) => a + (wavePowerKW(p.hsM, energyPeriodFromPeak(p.periodS), null) || 0), 0), 3), windSeaShare: E > 0 ? r(Eloc / E, 3) : null });
    }
  }
  // tracked over the earlier hours too, so a swell keeps one color across the whole day
  const systems = trackSystems([...pastHours, ...hours], cfg.track);
  // offshore: the separated GFS-Wave fields at station 44009 (~32 km out, deep water). Power summed over
  // the fields, each with Te ≈ 0.9·Tp (the fields carry a peak period only); wind-sea share by energy.
  const offshore = [];
  if (cond.swellFields) for (const s of hourly) {
    const parts = cond.swellFields.at(new Date(s.t));
    if (!parts || !parts.length) continue;
    const E = parts.reduce((a, p) => a + p.hsM * p.hsM, 0), Eloc = parts.filter(p => p.local).reduce((a, p) => a + p.hsM * p.hsM, 0);
    const P = parts.reduce((a, p) => a + (wavePowerKW(p.hsM, energyPeriodFromPeak(p.periodS), null) || 0), 0);
    offshore.push({ t: new Date(s.t), powerKW: r(P, 3), hsM: r(Math.sqrt(E), 3), windSeaShare: E > 0 ? r(Eloc / E, 3) : null });
  }
  // measured at the buoy, hour by hour (NDBC spectra, newest first in the data): power by linear theory at
  // the buoy's depth over the measured systems, and the systems themselves. Observations, kept apart.
  const B = BUOYS[cond.spot?.sources?.buoy] || null, measured = [];
  for (const rec of cond.spectraHistory || []) {
    const ss = rec && finite(rec.totalHm0) ? rec : seaState(rec, null, facing);   // raw NDBC records → the same summary as Now
    if (!finite(ss?.totalHm0)) continue;
    const p = buoyPower(ss, null, B?.depthM ?? null);
    measured.push({ t: new Date(ss.t), powerKW: p.powerKW, hsM: r(ss.totalHm0, 3), windSeaShare: finite(ss.windSeaHm0) && ss.totalHm0 > 0 ? r((ss.windSeaHm0 / ss.totalHm0) ** 2, 3) : null,
      parts: measuredList(ss) });
  }
  measured.sort((a, b) => +a.t - +b.t);
  const v = { points, systems, facing, offshore, past, measured };
  seriesCache.set(cond, { cfg, v });
  return v;
}

/** Power at the buoy (its depth is known): linear theory summed over the measured spectrum when the raw
 *  bands of the same hour are loaded (exact for linear waves), else over the measured wave systems
 *  (each with its own energy period — within ~3 % of the spectral sum on real data). */
function buoyPower(ss, detail, depth, now) {
  if (!depth) return { powerKW: finite(ss.totalTe) ? r(wavePowerKW(ss.totalHm0, ss.totalTe, null), 2) : null, powerBasis: 'deep-water approximation at the buoy', deepWater: true };
  const sameHour = detail?.bands && Math.abs(Date.parse(detail.t) - +new Date(ss.t)) < 45 * MIN;
  if (sameHour) return { powerKW: r(spectralPowerKW(detail.bands, depth), 2), powerBasis: `linear theory at the buoy's ${depth} m depth, summed over the measured spectrum`, deepWater: false };
  const P = ss.partitions || [];
  if (P.length && P.every(p => finite(p.hm0) && finite(p.te))) return { powerKW: r(P.reduce((a, p) => a + wavePowerKW(p.hm0, p.te, depth), 0), 2), powerBasis: `linear theory at the buoy's ${depth} m depth, summed over the measured wave systems`, deepWater: false };
  return { powerKW: finite(ss.totalTe) ? r(wavePowerKW(ss.totalHm0, ss.totalTe, depth), 2) : null, powerBasis: `linear theory at the buoy's ${depth} m depth (one energy period)`, deepWater: false };
}

/** The latest buoy-vs-forecast comparison in plain words (the existing correction engine's newest
 *  pair: buoy 44084 measured vs NWPS at the same hour). Shown on the main panel so a disagreement is
 *  visible without opening Advanced metrics. Thresholds: height within ±15 % and swell share within
 *  25 points count as agreeing. */
export function buoyCheck(cond) {
  const c = cond?.correction, q = c?.status === 'ok' ? c.pairs?.[0] : null;
  if (!q || !(q.buoyTotal > 0) || !(q.modelTotal > 0)) return null;
  const share = (sw, tot) => (finite(sw) && tot > 0 ? Math.min(1, (sw / tot) ** 2) : null);
  const bs = share(q.buoySwell, q.buoyTotal), ms = share(q.modelSwell, q.modelTotal);
  const hr = q.modelTotal / q.buoyTotal, heightOff = Math.abs(Math.log(hr)) > 0.15, swellOff = bs != null && ms != null && Math.abs(ms - bs) > 0.25;
  return { t: new Date(q.t), buoyFt: r(q.buoyTotal * FT, 1), modelFt: r(q.modelTotal * FT, 1), buoySwellShare: r(bs, 2), modelSwellShare: r(ms, 2),
    heightPct: Math.round((hr - 1) * 100), heightOff, swellOff, agree: !heightOff && !swellOff,
    swellWord: swellOff ? (ms < bs ? 'less' : 'more') : null };
}

/** Wave power over the next `windowH` hours from t: 'building' | 'easing' | 'steady' (null without data). */
export function energyTrend(points, t, cfg = OCEAN_METRICS_CONFIG.trend) {
  const at = x => { let best = null; for (const p of points) if (finite(p.powerKW) && Math.abs(+p.t - x) <= 45 * MIN && (!best || Math.abs(+p.t - x) < Math.abs(+best.t - x))) best = p; return best; };
  const a = at(+t), b = at(+t + cfg.windowH * HOUR);
  if (!a || !b) return null;
  const ch = (b.powerKW - a.powerKW) / Math.max(a.powerKW, b.powerKW, 1e-6);
  return { word: ch >= cfg.minChange ? 'building' : ch <= -cfg.minChange ? 'easing' : 'steady', from: a.powerKW, to: b.powerKW, hours: cfg.windowH };
}

/** Water temperature trend over the last ~24 h from buoy rows [[tMs, °C]] (oldest first). */
export function sstTrend(rows, now) {
  if (!Array.isArray(rows) || rows.length < 2) return null;
  const last = rows.at(-1); if (now - last[0] > 3 * HOUR) return null;
  let prev = null; for (const x of rows) if (Math.abs(x[0] - (last[0] - 24 * HOUR)) <= 90 * MIN && (!prev || Math.abs(x[0] - (last[0] - 24 * HOUR)) < Math.abs(prev[0] - (last[0] - 24 * HOUR)))) prev = x;
  if (!prev) return null;
  return { dF: r((last[1] - prev[1]) * 9 / 5, 1), hours: Math.round((last[0] - prev[0]) / HOUR) };
}

/**
 * cond: buildConditions output; s: the selected timeline sample (timeline[0] for now); isNow;
 * detail: the optional buoy detail ({ t, bands, partitions, wtmp }) for spectrum-based metrics.
 * → { version, t, mode, spot, waves, surface, sst, waterLevel, pressure, advanced, trend }
 */
export function oceanMetrics(cond, s, { isNow = s === cond.timeline?.[0], detail = null, cfg = OCEAN_METRICS_CONFIG } = {}) {
  const facing = cond.spot?.profile?.shoreFacingDeg ?? null, now = +cond.now, t = s?.t ?? cond.now;
  const out = { version: OCEAN_METRICS_VERSION, t, mode: isNow ? 'live' : 'forecast', spot: cond.spot?.id ?? null };
  const series = oceanSeries(cond, cfg);
  const modelNowFields = systemsAt(series.systems, isNow ? (series.points[0]?.t ?? t) : t);

  // ---- waves ----
  const ss = cond.seaState;
  const buoyFresh = isNow && ss && finite(ss.totalHm0) && now - +ss.t <= 3 * HOUR;
  const w = s?.waves;
  const buoyId = cond.spot?.sources?.buoy, B = BUOYS[buoyId] || null;
  const buoyKm = B && finite(cond.spot?.lat) ? distanceKm(cond.spot, B) : null;
  out.buoy = B ? { id: buoyId, depthM: B.depthM, km: r(buoyKm, 0) } : null;
  if (buoyFresh) {
    const hs = ss.totalHm0, te = finite(ss.totalTe) ? ss.totalTe : null, depth = B?.depthM ?? null;
    const comps = ranked(colorMeasured(measuredList(ss), modelNowFields.map(f => ({ ...f }))), facing, cfg);
    out.waves = {
      source: 'obs', where: `NDBC buoy ${buoyId}${depth ? ` (${depth} m deep${buoyKm != null ? `, ${buoyKm < 3 ? 'off this beach' : `${Math.round(buoyKm)} km away`}` : ''})` : ''}`, t: ss.t, ageMin: Math.round((now - +ss.t) / MIN),
      hsM: r(hs, 3), tpS: r(ss.totalTp, 1), teS: r(te, 1), teBasis: 'measured (spectrum m₋₁/m₀)',
      energyJm2: finite(hs) ? Math.round(energyDensity(hs)) : null,
      ...buoyPower(ss, detail, depth, now),
      windSea: { hsM: r(ss.windSeaHm0, 3), share: hs > 0 && finite(ss.windSeaHm0) ? r((ss.windSeaHm0 / hs) ** 2, 2) : null, basis: ss.classified ? 'measured systems classified by wave age' : 'systems not classified (no wind)' },
      components: comps, componentsWhere: `measured at buoy ${buoyId}`, componentsSource: 'obs',
    };
  } else if (w && w.source === 'model' && finite(w.hsFt)) {
    const hs = w.hsFt / FT, te = finite(w.te) ? w.te : null;
    const sw = finite(w.swellFt) ? w.swellFt / FT : null, ws = sw != null ? Math.sqrt(Math.max(0, hs * hs - sw * sw)) : null;
    const fields = modelNowFields.length ? modelNowFields : (w.geometry?.parts || cond.swellFields?.at(new Date(t)) || []);
    out.waves = {
      source: 'model', where: `NOAA NWPS, ~${cond.spot?.sources?.nwps?.offshoreKm ?? 1} km off the beach${w.correction ? ', adjusted toward buoy 44084 (fading)' : ''}`, t, run: w.run ?? null,
      hsM: r(hs, 3), tpS: r(w.periodS, 1), teS: r(te, 1), teBasis: w.teApprox || null,
      energyJm2: Math.round(energyDensity(hs)),
      powerKW: te ? r(wavePowerKW(hs, te, null), 2) : null, powerBasis: 'deep-water approximation at the model node (depth unknown)', deepWater: true,
      // the skim rating's own input (swell approaching the bars), for reference — not a second "power"
      swellPowerKW: finite(w.powerKW) ? r(w.powerKW, 2) : null,
      windSea: { hsM: r(ws, 3), share: ws != null && hs > 0 ? r((ws / hs) ** 2, 2) : null, basis: sw != null ? 'NWPS total minus NWPS swell' : 'unavailable (no swell split in this run)' },
      components: ranked(modeledList(fields), facing, cfg), componentsWhere: 'NOAA GFS-Wave at station 44009 (~32 km offshore)', componentsSource: 'model',
    };
  } else if (w && finite(w.ft)) {
    // NWS surf-zone wave height (spots without an NWPS point): a single number, nothing more is known
    out.waves = { source: w.source === 'obs' ? 'obs' : 'model', where: 'NWS forecast wave height', t, hsM: r(w.ft / FT, 3), tpS: r(w.periodS, 1), teS: null, energyJm2: null, powerKW: null, windSea: null, components: [], limited: true };
  } else out.waves = null;
  out.trend = series.points.length ? energyTrend(series.points, isNow ? +series.points[0].t : +t, cfg.trend) : null;

  // ---- surface quality (estimate from wind + period; never in a rating) ----
  const q = surfaceQuality(facing, s?.wind, s?.waves);
  out.surface = q ? { cls: q.cls, label: SURFACE[q.cls].label, why: q.why, source: s?.wind?.source === 'obs' ? 'obs' : 'model' } : null;

  // ---- sea surface temperature: an observation, now only ----
  const wt = cond.current?.water;
  out.sst = !isNow ? { liveOnly: true } : wt && finite(wt.f) ? { f: Math.round(wt.f), c: r((wt.f - 32) * 5 / 9, 1), where: wt.where || null, source: 'obs', trend: detail?.wtmp ? sstTrend(detail.wtmp, now) : null } : null;

  // ---- water level vs the tide tables: two-gauge estimate (shown, not used in ratings) ----
  const wl = cond.waterLevel;
  if (wl) {
    if (isNow) out.waterLevel = wl.status === 'live' ? { ft: r(wl.nowM * FT, 2), source: 'obs', t: wl.t, gauges: wl.stations.filter(x => x.used).map(x => x.name), inScore: !!wl.inScore }
      : { ft: null, source: 'none', note: 'no recent gauge reading', inScore: !!wl.inScore };
    else out.waterLevel = finite(s?.anomalyV2Ft) && wl.status === 'live'
      ? { ft: r(s.anomalyV2Ft, 2), source: 'model', basis: `today's departure relaxing toward +${r(wl.offsetM * FT, 1)} ft (half-life ${wl.halfLifeH} h)`, inScore: !!wl.inScore }
      : { ft: null, source: 'none', note: 'no live reading to start from', inScore: !!wl.inScore };
  } else out.waterLevel = null;

  // ---- pressure: an observation, now only ----
  const p = cond.pressure;
  out.pressure = !isNow ? { liveOnly: true } : p && p.status === 'ok' && finite(p.hPa)
    ? { hPa: p.hPa, d3: p.d3, d1: p.d1, trend: p.trend, t: p.t, station: p.station || null, source: 'obs' }
    : p && p.status === 'stale' ? { stale: true, t: p.t } : null;

  out.swellMix = swellMix(out.waves, cfg);
  out.check = buoyCheck(cond);
  out.advanced = advanced(cond, s, out, { isNow, buoyFresh, detail, facing, now, cfg, series });
  return out;
}

const t0 = (s, cond) => s?.t ?? cond.now;

/** Swell mix (composition): how the wave energy is shared between systems — the main system's Hs² over the
 *  sum of Hs² (measured at the buoy at Now, modeled offshore later). It describes the sea's make-up, not
 *  how consistent the breaking waves will be (that also depends on spread, sandbars and tide). Distinct from
 *  the session-window stability and from forecast confidence. Not a 0–100 score. */
export function swellMix(W, cfg = OCEAN_METRICS_CONFIG) {
  const C = W?.components || [];
  if (!C.length) return null;
  const E = C.reduce((a, c) => a + (c.hsM || 0) ** 2, 0);
  if (!(E > 0)) return null;
  const main = C.reduce((m, c) => ((c.hsM || 0) > (m.hsM || 0) ? c : m), C[0]);
  const share = (main.hsM ** 2) / E, k = cfg.swellMix;
  return { mainShare: r(share, 3), systems: C.length, main: main.color ?? null, word: share >= k.clean ? 'one main swell' : share >= k.mixed ? 'mixed' : 'many systems', source: W.componentsSource };
}

/** The expandable analysis. Each entry: { value…, source: 'obs' | 'model', where, note } or null with a reason. */
function advanced(cond, s, out, { isNow, buoyFresh, detail, facing, now, cfg }) {
  const W = out.waves, A = {};
  const comps = W?.components || [];
  // directional spread (measured only — the model fields carry none)
  A.spread = W?.componentsSource === 'obs' ? { list: comps.map(c => ({ rank: c.rank, color: c.color, deg: c.spreadDeg })), source: 'obs' } : { none: 'measured only (the buoy) — the model swell fields carry no spread' };
  // long-period energy share
  const bandsFresh = isNow && detail?.bands && now - +new Date(detail.t) <= 3 * HOUR;
  if (bandsFresh) A.longShare = { value: r(longPeriodShare(detail.bands, cfg.longPeriodS), 3), thresholdS: cfg.longPeriodS, source: 'obs', where: 'buoy 44084 spectrum, every band', t: new Date(detail.t) };
  else if (buoyFresh && cfg.longPeriodS === 8 && cond.seaState.partitions.every(x => finite(x.longShare))) {
    const P = cond.seaState.partitions, E = P.reduce((a, x) => a + x.hm0 ** 2, 0);
    A.longShare = { value: r(P.reduce((a, x) => a + x.hm0 ** 2 * x.longShare, 0) / E, 3), thresholdS: 8, source: 'obs', where: 'buoy 44084 spectrum', t: cond.seaState.t };
  } else {
    const parts = s?.waves?.geometry?.parts || cond.swellFields?.at(new Date(t0(s, cond))) || null;
    const E = (parts || []).reduce((a, x) => a + x.hsM ** 2, 0);
    A.longShare = E > 0 ? { value: r((parts || []).filter(x => x.periodS >= cfg.longPeriodS).reduce((a, x) => a + x.hsM ** 2, 0) / E, 3), thresholdS: cfg.longPeriodS, source: 'model', where: 'GFS-Wave 44009 (offshore), whole fields by peak period' } : { none: 'no separated wave fields for this time' };
  }
  // shore-directed share and shore-normal swell (offshore, before refraction and shoaling)
  const nonLocal = comps.filter(c => c.kind !== 'wind sea');
  const all = comps.map(c => ({ hsM: c.hsM, periodS: c.tpS, fromDeg: c.fromDeg, local: c.kind === 'wind sea' }));
  if (comps.length && finite(facing)) {
    const share = W.componentsSource === 'model' && finite(s?.waves?.aimed) ? s.waves.aimed : aimedShare(all, facing).share;
    const hn = Math.sqrt(nonLocal.reduce((a, c) => a + c.hsM ** 2 * Math.max(0, Math.cos(angDiff(c.fromDeg, facing) * Math.PI / 180)), 0));
    A.shore = { share: r(share, 3), normalHsM: r(hn, 3), source: W.componentsSource, where: W.componentsWhere };
  } else A.shore = { none: finite(facing) ? 'needs separated wave systems' : 'needs a validated beach orientation (not set for this beach)' };
  // buoy vs model (the existing correction engine)
  const c = cond.correction;
  if (c && c.status === 'ok' && c.pairs?.length) {
    const last = c.pairs[0];
    const applied = s?.waves?.correction || null;
    A.buoyModel = { t: new Date(last.t), buoyM: last.buoyTotal, modelM: last.modelTotal, buoySwellM: last.buoySwell, modelSwellM: last.modelSwell,
      factor: c.total?.used ? r(Math.exp(c.total.log), 3) : null, swellFactor: c.swell?.used ? r(Math.exp(c.swell.log), 3) : null, n: c.total?.n ?? null,
      biasPct: c.total?.used ? Math.round((Math.exp(-c.total.log) - 1) * 100) : null,
      applied: applied ? { total: applied.total, swell: applied.swell, weight: r(applied.weight, 2), mode: applied.mode } : null };
  } else A.buoyModel = { none: c?.reason || 'no recent buoy–model pairs' };
  // observation ages and forecast confidence
  const age = x => (x ? Math.round((now - +new Date(x)) / MIN) : null);
  A.ages = [
    ['Buoy spectrum', cond.seaState?.t], ['Buoy waves', cond.current?.waves?.source === 'obs' ? cond.current.waves.t : null],
    ['Wind', cond.current?.wind?.source === 'obs' ? cond.current.wind.t : null], ['Water level', cond.waterLevel?.t], ['Pressure', cond.pressure?.t],
    ['Spectrum detail', detail?.t],
  ].filter(([, x]) => x).map(([k, x]) => ({ label: k, min: age(x) }));
  A.model = { nwpsRun: s?.waves?.source === 'model' ? s.waves.run ?? null : null, gfsRun: cond.swellFields?.run ?? null };
  const ci = s?.confidenceInfo?.environment;
  A.confidence = ci ? { level: ci.level, value: r(ci.value, 2), factors: ci.factors || [] } : null;
  // wave grouping — needs a measured spectrum
  // sets: simulated on demand by the panel (engine/dirspec.js simulateSets), only for a fresh measured spectrum
  A.grouping = bandsFresh ? { pending: true, t: new Date(detail.t), source: 'obs' } : { none: isNow ? 'needs the buoy spectrum (loading or unavailable)' : 'measured only — needs a buoy spectrum' };
  return A;
}
