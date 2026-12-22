// Turns raw source data into what the screen needs: current conditions (each
// tagged obs / fcst / est), a 15-minute score timeline through day 7 (each step marked
// with whether it falls inside the PirateCast hours, 1 h before sunrise → 1 h after sunset), the best window and a
// notification-ready summary. Pure: no fetching.
import { makeTide, makeTideCurve } from './tide.js';
import { toBreaking, scaleWaves } from './surf.js';
import { rateSports } from './sports.js';
import { daylightRanges, isDaylight } from './sun.js';
import { skimRanges, isSkimmable } from './skim.js';
import { bestWindow, buildSummary } from './score.js';
import { dayStart } from './days.js';
import { windBetweenHours } from './timeline.js';
import { skimScore } from './skim/engine.js';
import { getSkimConfig, SHARED_CALIBRATION } from '../config/calibration.js';
import { tideRangeFor } from '../config/datums.js';
import { normalizedTide } from './physics.js';
import { stormMemory } from './storm.js';
import { accessExperimental } from './access.js';
import { feature } from '../config/features.js';
import { activeObservation } from './observations.js';
import { confidenceFor } from './confidence.js';
import { buildCorrection, applyCorrection } from './correction.js';
import { seaState } from './spectrum.js';
import { shorebreakEstimate } from './shorebreak.js';
import { spots as ALL_SPOTS } from '../config/spots.js';
import { SPECTRUM_CALIBRATION, PRESSURE_CALIBRATION } from '../config/calibration.js';
import { combineResidual, residualAt } from './waterlevel.js';
import { pressureTendency } from './pressure.js';
import { stabilityAt } from './stability.js';

/** MHHW above MLLW for the spot's tide station: NOAA's published datums, or (stations without
 *  published datums, e.g. Rehoboth Beach) the mean of each day's higher high in the prediction
 *  window — a labelled estimate. */
export function stationRange(stationId, tide) {
  const r = tideRangeFor(stationId);
  if (r) return r;
  // last resort (a station with neither datums nor NOAA offsets): mean predicted daily higher high
  // over the loaded window — drifts with spring / neap tides, flagged as such
  if (!tide) return { mhhw: null, estimated: true, method: null };
  const byDay = new Map();
  for (const e of tide.events) if (e.type === 'H') { const k = e.t.toISOString().slice(0, 10); byDay.set(k, Math.max(byDay.get(k) ?? -Infinity, e.v)); }
  const v = [...byDay.values()];
  return { mhhw: v.length >= 3 ? +(v.reduce((a, x) => a + x, 0) / v.length).toFixed(2) : null, estimated: true, method: 'window mean of predicted higher highs' };
}

const MIN = 60e3, HOUR = 3600e3;
const fresh = (t, ms, now) => t && now - t.getTime() < ms;
const num = v => (Number.isFinite(v) ? v : null);

/** Shorebreak energy proxy H²·T (Pirate View estimate, only from observed buoy data). */
export function shorebreakEnergy(ft, periodS) {
  if (!Number.isFinite(ft) || !Number.isFinite(periodS)) return null;
  const e = ft * ft * periodS;
  return { value: e, label: e < 12 ? 'Low' : e < 50 ? 'Moderate' : 'Strong' };
}

export function buildConditions(spot, data, now = new Date()) {
  const tide = data.tideEvents ? makeTide(data.tideEvents) : null;
  // Forecast runs through 7 Delaware-time days (today + 6) so each day tab covers whole days.
  // Farther-out hours simply lack inputs (e.g. waves) and are scored or not on what exists.
  const from = new Date(now.getTime() - 6 * HOUR), to = dayStart(now, 7);
  const daylight = daylightRanges(from, to, spot.lat, spot.lon);
  const skim = skimRanges(daylight); // PirateCast hours: 1 h before sunrise → 1 h after sunset, this spot's own sun times
  const grid = data.grid;
  const g = t => (grid ? grid.at(t) : {});
  const tideAt = t => (tide && tide.covers(t) ? tide.at(t) : null);
  // ---- shared environment for the sport engines ----
  const rated = !!(spot.profile && (spot.profile.tide || spot.profile.wind || spot.profile.waves));
  const skimCfg = getSkimConfig(spot.id);
  const range = stationRange(spot.sources?.tide, tide);
  // regional water-level anomaly (observed − predicted at the reference station): now, decaying ahead
  const an = data.waterAnomaly && Number.isFinite(data.waterAnomaly.residualFt) && now - data.waterAnomaly.t < Math.min(90 * MIN, SHARED_CALIBRATION.anomalyMaxAgeH * HOUR) ? data.waterAnomaly : null; // original rule: < 90 min
  // waterLevelV2 (engine/waterlevel.js): every gauge blended by distance, today's departure relaxing to
  // the typical offset; off → the original rule (one gauge, decaying to zero with a 12 h half-life)
  // the two-gauge estimate is always computed (display, archive, confidence notes); it drives the score only
  // with the waterLevelV2 flag — otherwise it runs in shadow beside the original rule
  const wl = data.waterLevel ? { ...combineResidual(spot, data.waterLevel, now), inScore: feature('waterLevelV2') } : null;
  const anomalyAt = wl?.inScore ? t => residualAt(wl, t, now)
    : t => (an && t >= now - 15 * MIN ? an.residualFt * Math.pow(0.5, Math.max(0, (t - now) / HOUR) / SHARED_CALIBRATION.anomalyHalfLifeH) : 0);
  const storm = stormMemory(data.stormSeries, now.getTime());
  const observations = data.observations || [];
  const envOf = s => {
    s.anomalyFt = anomalyAt(s.t);
    if (wl) s.anomalyV2Ft = residualAt(wl, s.t, now);   // shadow (= anomalyFt when waterLevelV2 is on)
    s.tideNorm = s.tide ? normalizedTide(s.tide.height + s.anomalyFt, range.mhhw) : null;
    return s;
  };
  const rate = s => {
    if (!rated) return { score: null, reason: 'not-configured' };
    const obs = activeObservation(observations, spot.id, s);
    s.observation = obs;
    const r = skimScore(s, { spot, cfg: skimCfg, obs });
    // how much the rating would move for a typical wave-height error (shown, never applied)
    if (r.score != null && s.waves?.approachHsM > 0) {
      const u = SHARED_CALIBRATION.heightUncertainty;
      const lo = skimScore({ ...s, waves: scaleWaves(s.waves, 1 - u) }, { spot, cfg: skimCfg, obs }).score, hi = skimScore({ ...s, waves: scaleWaves(s.waves, 1 / (1 - u)) }, { spot, cfg: skimCfg, obs }).score;
      r.range = [Math.min(lo, hi, r.score), Math.max(lo, hi, r.score)];
    }
    return r;
  };
  // Waves for the score: the NWPS nearshore model wherever the spot has an NWPS point — the same
  // source now and in the future, so there is no jump between "now" and the next step. If the
  // model is unavailable those hours have no waves (no other source is swapped in). Spots without
  // an NWPS point (Ocean City, unrated) keep the NWS wave grid, labelled as such.
  const usesNwps = !!spot.sources?.nwps;
  const nw = usesNwps ? data.nwps : null;
  // the model's nearshore height → breaking height at this beach (engine/surf.js)
  const facing = spot.profile?.shoreFacingDeg;
  // wind for classifying measured wave systems: the observation near its time, else the forecast
  const windAt = t => {
    const o = data.obsWind;
    if (o && o.t && Math.abs(t - o.t) <= SPECTRUM_CALIBRATION.windMaxAgeH * HOUR) return { mph: o.mph, fromDeg: o.fromDeg, source: 'obs' };
    const f = g(t); return f && f.windMph != null ? { mph: f.windMph, fromDeg: f.windFromDeg, source: 'fcst' } : null;
  };
  // near-term correction of the model toward the buoy (engine/correction.js): from now, fading
  const node = spot.sources?.nwps ? { id: spot.id, lat: spot.sources.nwps.lat, lon: spot.sources.nwps.lon } : null;
  const correction = nw && node && data.spectra ? buildCorrection({ records: data.spectra, nwps: nw, nodes: ALL_SPOTS.filter(s => s.sources?.nwps).map(s => ({ id: s.id, lat: s.sources.nwps.lat, lon: s.sources.nwps.lon })), windAt, now: now.getTime(), facing: ALL_SPOTS.find(s => s.id === 'bethany')?.profile?.shoreFacingDeg ?? null }) : null;
  const modelWaves = t => {
    let w = nw ? nw.at(spot.id, t) : null;
    if (w && correction?.status === 'ok' && t >= now - 15 * MIN) w = applyCorrection(w, correction.factorsFor(node, t));
    return w ? toBreaking(w, data.swell ? data.swell.at(t) : null, facing, windAt(t)) : null;
  };
  const nwsWaves = f => (f.waveFt != null ? { ft: f.waveFt, periodS: null, fromDeg: null, source: 'fcst' } : null);
  const waveAt = (t, f) => (usesNwps ? modelWaves(t) : nwsWaves(f));

  // ---- current conditions, observed first, forecast as fallback ----
  const g0 = g(now);
  const ow = data.obsWind;
  const wind = ow ? { mph: ow.mph, fromDeg: num(ow.fromDeg), gustMph: num(ow.gustMph), source: 'obs', t: ow.t }
    : g0.windMph != null ? { mph: g0.windMph, fromDeg: num(g0.windFromDeg), gustMph: num(g0.gustMph), source: 'fcst' } : null;

  const b = data.buoy;
  // Observed buoy waves are shown as observations (details, shorebreak estimate); for NWPS spots
  // they are not mixed into the score, which uses the model consistently (see waveAt).
  const buoyWaves = b && b.waveHeightFt != null && fresh(b.observedAt, 3 * HOUR, now)
    ? { ft: b.waveHeightFt, periodS: num(b.dominantPeriodS), fromDeg: num(b.waveFromDeg), source: 'obs', t: b.observedAt } : null;
  const waveModelNow = modelWaves(now);
  const waves = usesNwps ? buoyWaves : buoyWaves || nwsWaves(g0); // current.waves: the observation (model is current.waveModel)
  const scoreWavesNow = usesNwps ? waveModelNow : waves;

  const water = b && b.waterTempF != null && fresh(b.waterObservedAt, 3 * HOUR, now)
    ? { f: b.waterTempF, source: 'obs', where: spot.sources.buoyName, t: b.waterObservedAt ?? null }
    : data.coopsWater ? { f: data.coopsWater.f, source: 'obs', where: spot.sources.obsName, t: data.coopsWater.t ?? null } : null;

  const air = data.obsAir ? { f: data.obsAir.f, source: 'obs', where: spot.sources.obsName, t: data.obsAir.t ?? null }
    : g0.tempF != null ? { f: g0.tempF, source: 'fcst', where: 'NWS forecast' } : null;

  const tideNow = tideAt(now);
  const current = {
    wind, waves, water, air, waveModel: waveModelNow, waveModelInfo: nw ? { run: nw.run, runTime: nw.runTime, fallback: nw.fallback, stale: nw.stale, end: nw.end } : null, usesNwps,
    tide: tideNow ? { ...tideNow, source: 'fcst', nextHigh: tide.nextHigh(now), nextLow: tide.nextLow(now) } : null,
    energy: waves && waves.source === 'obs' ? shorebreakEnergy(waves.ft, waves.periodS) : null,
    pop: num(g0.pop), daylight: isDaylight(now, daylight),
  };
  const wxFields = f => ({ sky: num(f.sky), wx: typeof f.wx === 'string' && f.wx ? f.wx : null });
  // Continuity: the observed wind fades into the forecast over the next hours (vector blend, weight
  // exp(−lead/τ)) instead of jumping at the first forecast step. A continuity treatment, NOT a
  // validated correction — no archived NWS wind forecasts exist yet to tune τ (the archive collects them).
  const blendObservedWind = (fw, obs, t) => {
    const W = SHARED_CALIBRATION.windBlend;
    if (!W || !feature('windBlend') || !obs || obs.source !== 'obs' || !Number.isFinite(obs.mph) || !Number.isFinite(obs.fromDeg) || !Number.isFinite(fw.fromDeg) || !(now - obs.t <= W.maxObsAgeH * HOUR)) return fw;
    const lead = (t - now) / HOUR; if (!(lead > 0) || lead > W.maxLeadH) return fw;
    const a = Math.exp(-lead / W.tauH); if (a < 0.02) return fw;
    const R = Math.PI / 180, vx = a * obs.mph * Math.sin(obs.fromDeg * R) + (1 - a) * fw.mph * Math.sin(fw.fromDeg * R), vy = a * obs.mph * Math.cos(obs.fromDeg * R) + (1 - a) * fw.mph * Math.cos(fw.fromDeg * R);
    const mph = a * obs.mph + (1 - a) * fw.mph;   // speed blended as a scalar (vector sum would shrink it when directions differ)
    const gust = Number.isFinite(obs.gustMph) && Number.isFinite(fw.gustMph) ? a * obs.gustMph + (1 - a) * fw.gustMph : fw.gustMph;
    return { ...fw, mph, fromDeg: (Math.atan2(vx, vy) / R + 360) % 360, gustMph: gust, obsWeight: Math.round(a * 100) / 100 };
  };

  const nowSample = {
    t: now, tide: tideNow, wind, waves: scoreWavesNow, pop: current.pop, thunder: num(g0.thunder), daylight: current.daylight,
    skimmable: isSkimmable(now, skim), airF: air ? air.f : null, ...wxFields(g0),
  };
  envOf(nowSample);
  const nowScore = rate(nowSample);

  // ---- timeline: 15-minute steps through day 7. Future steps use forecasts only. ----
  const timeline = [{ ...nowSample, ...pickScore(nowScore), sports: rateSports(spot, nowSample, nowScore) }];
  const start = Math.ceil(now.getTime() / (15 * MIN)) * 15 * MIN;
  for (let ms = start; ms < to.getTime(); ms += 15 * MIN) {
    const t = new Date(ms), f = g(t);
    // wind turns smoothly between two real hourly NWS values (shortest arc), never extrapolated
    const w = grid && f.windMph != null ? windBetweenHours(x => grid.at(x), t) : null;
    const s = {
      t, tide: tideAt(t),
      wind: w && Number.isFinite(w.mph) ? blendObservedWind({ mph: w.mph, fromDeg: num(w.fromDeg), gustMph: num(w.gustMph), source: 'fcst' }, wind, t) : null,
      waves: waveAt(t, f),
      pop: num(f.pop), thunder: num(f.thunder), daylight: isDaylight(t, daylight),
      skimmable: isSkimmable(t, skim), airF: num(f.tempF), ...wxFields(f),
    };
    envOf(s);
    const sk = rate(s);
    timeline.push({ ...s, ...pickScore(sk), sports: rateSports(spot, s, sk) });
  }

  // independent confidence per sport (never changes a score)
  const buoyGap = buoyWaves && waveModelNow && buoyWaves.ft > 0 ? Math.abs(waveModelNow.hsFt - buoyWaves.ft) / buoyWaves.ft : null;
  for (const x of timeline) {
    const ctx = { now, storm, obs: x.observation, mhhwEstimated: range.estimated, buoyGap, waterLevel: wl, buoyCheck: nw && node ? correction?.status === 'ok' : null, liveWind: data.obsWind ? true : spot.sources?.obs ? false : null };
    const c = confidenceFor('skim', x, ctx);
    x.confidence = c.level; x.confidenceInfo = c;
    if (x.sports) for (const [k, sp] of [['body', 'bodyboard'], ['surf', 'surf']]) if (x.sports[k]) { const cc = confidenceFor(sp, { ...x, score: x.sports[k].score, closeout: x.sports[k].closeout }, ctx); x.sports[k].confidence = cc.level; x.sports[k].confidenceInfo = cc; }
    if (x.sports?.skim) { x.sports.skim.confidence = c.level; x.sports.skim.confidenceInfo = c; }
    if (x.sports) for (const k of ['skim', 'body', 'surf']) { const sp = x.sports[k]; if (sp?.forecast) { sp.forecast.confidence = sp.confidence ?? null; sp.forecast.environmentConfidence = sp.confidenceInfo?.environment?.level ?? null; sp.forecast.ridingConfidence = sp.confidenceInfo?.riding?.level ?? null; if (sp.confidenceInfo?.access) sp.forecast.shorebreakAccess = sp.confidenceInfo.access; sp.forecast.inputs = { estBreakingFaceFt: Number.isFinite(x.waves?.ft) ? Math.round(x.waves.ft * 10) / 10 : null, heightIsEstimate: true, approachKind: x.waves?.approachKind ?? null, waveMode: x.waves?.correction?.mode ?? null, ...(k === 'skim' ? { reachTier: x.detail?.reachTier ?? null, outerBarIndex: x.detail?.outerBarRisk ?? null, energyModel: x.detail?.energyModel ?? null } : { closeout: sp.closeout ?? null }) }; sp.forecast.uncertaintyFactors = sp.confidenceInfo?.factors || []; sp.forecast.reasonTags = [...sp.forecast.reasonTags.filter(t => !t.startsWith('? ')), ...sp.forecast.uncertaintyFactors.map(u => '? ' + u)]; } }
  }

  // Session-window stability (engine/stability.js): never changes a score. Computed for now and for
  // every on-the-hour step inside PirateCast hours (the scrubber can land on any of them).
  const pStation = PRESSURE_CALIBRATION.stations[spot.id];
  const pressure = data.pressure ? { ...pressureTendency(data.pressure, now), station: { '8557380': 'Lewes', '8570283': 'Ocean City Inlet' }[pStation] || null } : null;
  if (feature('windowStability')) {
    const rescore = s => {
      const sk = rated ? skimScore(s, { spot, cfg: skimCfg, obs: s.observation }) : { score: null };
      const sp = rateSports(spot, s, sk);
      return { skim: sp.skim?.score ?? null, body: sp.body?.score ?? null, surf: sp.surf?.score ?? null };
    };
    const fw0 = g0.windMph != null ? { mph: g0.windMph, fromDeg: num(g0.windFromDeg) } : null;
    const sctx = { facing, now, obsWind: wind?.source === 'obs' && now - wind.t <= 1.5 * HOUR ? wind : null, forecastWindNow: fw0, pressure, pressureCanFlag: PRESSURE_CALIBRATION.canFlagUncertain };
    timeline.forEach((x, i) => { if (i === 0 || (x.t.getUTCMinutes() === 0 && x.skimmable !== false)) x.stability = stabilityAt(timeline, i, rescore, sctx); });
  }

  // The main Best Window / Go-Wait call keeps its 3-day horizon; the extra days feed the
  // weekly outlook and PirateCast. Windows only ever fall inside skim hours (score.js).
  const horizon = dayStart(now, 3);
  const window = nowScore.score == null ? { state: 'unknown' } : bestWindow(timeline.filter(x => x.t < horizon));
  return {
    spot, now, current, score: { ...nowScore, confidence: timeline[0].confidence }, sports: timeline[0].sports, timeline,
    // experimental, outside every score (engine/access.js)
    accessExperimental: timeline[0]?.waves ? accessExperimental({ approachHsM: timeline[0].waves.approachHsM, etaM: ((timeline[0].tide?.height ?? NaN) + (timeline[0].anomalyFt || 0)) / 3.28084, storm, obs: timeline[0].observation }) : null,
    storm, tideRange: range, waterAnomaly: an, waterLevel: wl, pressure, stability: timeline[0].stability ?? null, window, daylight, skim, hours: skim, tide,
    correction: correction ? { status: correction.status, reason: correction.reason || null, total: correction.total || null, swell: correction.swell || null, pairs: correction.pairs || [], lastObsT: correction.lastObsT || null, node: correction.node?.id || null } : null,
    shorebreak: timeline[0] ? shorebreakEstimate(spot.id, timeline[0].waves, (timeline[0].tide?.height ?? NaN) + (timeline[0].anomalyFt || 0), null, timeline[0].observation) : null,
    seaState: (() => { const r = data.spectra?.[0]; return r && now - Date.parse(r.t) <= 3 * HOUR ? seaState(r, windAt(new Date(Date.parse(r.t))), facing) : null; })(),
    // display only (Ocean Metrics): the offshore GFS-Wave fields as loaded — the same object the waves above used
    swellFields: data.swell ? { station: data.swell.station ?? null, run: data.swell.run ?? null, runTime: data.swell.runTime ?? null, at: t => data.swell.at(t) } : null,
    // display only (Ocean Metrics charts, earlier hours of the day): the loaded NWPS run and NWS grid as
    // issued (each answers only inside its own run — never extrapolated) and the buoy's hourly spectra
    nwpsRun: data.nwps ? { runTime: data.nwps.runTime ?? null, at: t => data.nwps.at(spot.id, t) } : null,
    gridAt: data.grid ? t => data.grid.at(t) : null,
    // the forecast's issue time, office and rain amounts (the Weather section's sources and 7-day totals)
    gridInfo: data.grid ? { updated: data.grid.updated || null, office: data.grid.office || null, rain: data.grid.rain || null } : null,
    spectraHistory: Array.isArray(data.spectra) ? data.spectra : null,
    tideCurve: makeTideCurve(data.tideSeries, tide), // display only (chart + readings); the score uses `tide`
    range: { from, to }, status: data.status,
    summary: buildSummary(spot, nowScore, window),
  };
}

function pickScore(r) { return { range: r.range || null, score: r.score, label: r.label, tone: r.tone, reasons: r.reasons || [], reason: r.reason, missing: r.missing || null, coverage: r.coverage ?? r.confidence, factors: r.factors || null, weights: r.weights || null, detail: r.detail || null }; }
