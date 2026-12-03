// Calibration records that outlive engine changes. An observation (schema 2) stores the ORIGINAL
// environmental inputs that were showing, the derived physical estimates, the predicted ratings and
// confidence, and the engine / config versions. rescoreObservation() rebuilds the sample from those
// inputs and runs the CURRENT engines, so old observations can validate new versions.
import { toBreaking, WAVE_PIPELINE_VERSION } from './surf.js';
import { normalizedTide } from './physics.js';
import { skimScore, SKIM_ENGINE_VERSION } from './skim/engine.js';
import { rateSports, SPORTS_ENGINE_VERSION } from './sports.js';
import { getSkimConfig, CALIBRATION_CONFIG_VERSION, CALIBRATION_CONFIG_HASH } from '../config/calibration.js';
import { activeFeatures, setFeatureOverrides } from '../config/features.js';
import { spotById } from '../config/spots.js';

export const OBS_SCHEMA = 2;
const r = (x, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const n = x => (Number.isFinite(x) ? x : null); // inputs stored at full precision (re-scoring reproduces exactly)
const sub = d => (d ? { level: d.level ?? null, value: d.value ?? null, factors: [...(d.factors || [])] } : null);
const conf = c => (c ? { level: c.level ?? null, value: c.value ?? null, factors: [...(c.factors || [])], environment: sub(c.environment), riding: sub(c.riding), access: c.access ?? null } : null);
const score = x => (x && x.score != null ? { score: x.score, rating: x.forecast?.rating ?? null } : null);

/**
 * cond: buildConditions result; s: the timeline sample that was showing (its time = forecast time);
 * observed: what was seen. → schema-2 observation (pure; storing is saveObservation's job).
 */
export function observationRecord({ cond, s, observed, source = 'person', reliability = 1, now = new Date(), id = null }) {
  const w = s.waves || {}, sp = s.sports || {};
  return {
    schema: OBS_SCHEMA,
    id: id || `${source === 'camera' ? 'c' : 'p'}:${cond.spot.id}:${now.getTime()}`,
    spotId: cond.spot.id, t: now.toISOString(), forecastT: s.t.toISOString(), source, reliability,
    engine: { skim: SKIM_ENGINE_VERSION, sports: SPORTS_ENGINE_VERSION, waves: WAVE_PIPELINE_VERSION, config: CALIBRATION_CONFIG_VERSION, configHash: CALIBRATION_CONFIG_HASH, features: activeFeatures() },
    inputs: {
      waves: s.waves ? { hsFt: n(w.hsFt ?? w.ft), swellFt: n(w.swellFt), periodS: n(w.periodS), fromDeg: n(w.fromDeg), source: w.source || null, model: w.model || null, run: w.run || null,
        partitions: (w.geometry?.parts || []).map(p => ({ hsM: n(p.hsM), periodS: n(p.periodS), fromDeg: n(p.fromDeg) })) } : null,
      tide: s.tide ? { heightFt: n(s.tide.height), rising: s.tide.rising, rateFtHr: n(s.tide.rateFtHr), phase: n(s.tide.phase), station: cond.spot.sources?.tide || null, mhhwFt: cond.tideRange?.mhhw ?? null, mhhwEstimated: cond.tideRange?.estimated ?? null } : null,
      anomalyFt: n(s.anomalyFt ?? 0),
      wind: s.wind ? { mph: n(s.wind.mph), fromDeg: n(s.wind.fromDeg), gustMph: n(s.wind.gustMph), source: s.wind.source || null } : null,
      pop: s.pop ?? null, thunder: s.thunder ?? null,
      buoy: cond.current?.waves?.source === 'obs' ? { ft: cond.current.waves.ft, periodS: cond.current.waves.periodS, fromDeg: cond.current.waves.fromDeg, t: cond.current.waves.t } : null,
    },
    derived: {
      approachHsM: r(w.approachHsM), approachKind: w.approachKind || null, te: r(w.te), powerKW: r(w.powerKW), surfHeightFt: r(w.ft),
      tideNorm: r(s.tideNorm, 3), outerBarRisk: r(s.detail?.outerBarRisk, 3), closeoutRisk: r(s.detail?.closeoutRisk, 3),
      storm: cond.storm ? { status: cond.storm.status, index: cond.storm.index ?? null } : null,
      correction: w.correction || null, modelFt: w.modelFt ?? null, modelSwellFt: w.modelSwellFt ?? null,
      shorebreak: cond.shorebreak || null, accessExperimental: cond.accessExperimental || null,
    },
    measured: cond.seaState ? { t: cond.seaState.t, totalHm0: cond.seaState.totalHm0, swellHm0: cond.seaState.swellHm0, windSeaHm0: cond.seaState.windSeaHm0, onshoreSwellHm0: cond.seaState.onshoreSwellHm0, onshoreLongHm0: cond.seaState.onshoreLongHm0 ?? null, onshoreShortHm0: cond.seaState.onshoreShortHm0 ?? null, partitions: cond.seaState.partitions } : null,
    predicted: { skim: s.score ?? null, bodyboard: sp.body?.score ?? null, surf: sp.surf?.score ?? null,
      ratings: { skim: score(sp.skim), bodyboard: score(sp.body), surf: score(sp.surf) }, skimSteps: s.detail?.steps || null },
    confidence: { skim: conf(s.confidenceInfo), bodyboard: conf(sp.body?.confidenceInfo), surf: conf(sp.surf?.confidenceInfo) },
    observed: { ...observed },
  };
}

/** Re-run the CURRENT engines on a schema-2 observation's stored inputs. null when inputs are missing. */
/** Re-run a record with the current engines — optionally with feature flags changed (e.g. to compare
 *  skimSingleEnergy or skimReachMode against what riders actually reported). Flags are restored after. */
export function rescoreObservation(o, { features = null } = {}) {
  if (features) { const before = activeFeatures(); setFeatureOverrides({ ...before, ...features }); try { return rescoreObservation(o); } finally { setFeatureOverrides(before); } }
  const spot = spotById(o.spotId), i = o.inputs;
  if (!spot || !i || !i.waves || !i.tide || !i.wind) return null;
  const parts = i.waves.partitions?.length ? i.waves.partitions : null;
  const waves = toBreaking({ ft: i.waves.hsFt, swellFt: i.waves.swellFt ?? undefined, periodS: i.waves.periodS, fromDeg: i.waves.fromDeg, source: i.waves.source || 'model' }, parts, spot.profile?.shoreFacingDeg, { mph: i.wind.mph, fromDeg: i.wind.fromDeg });
  const s = { t: new Date(o.forecastT), waves, tide: { height: i.tide.heightFt, rising: i.tide.rising, rateFtHr: i.tide.rateFtHr, phase: i.tide.phase },
    anomalyFt: i.anomalyFt || 0, wind: { mph: i.wind.mph, fromDeg: i.wind.fromDeg, gustMph: i.wind.gustMph }, pop: i.pop, thunder: i.thunder, daylight: true };
  s.tideNorm = normalizedTide(s.tide.height + s.anomalyFt, i.tide.mhhwFt);
  const sk = skimScore(s, { spot, cfg: getSkimConfig(spot.id), obs: null });
  const all = rateSports(spot, s, sk);
  const now = { skim: sk.score, bodyboard: all.body?.score ?? null, surf: all.surf?.score ?? null };
  // what changed since the record was made (its own predictions are never overwritten)
  const was = o.predicted || {}, changed = Object.fromEntries(Object.entries(now).filter(([k, x]) => was[k] != null && x !== was[k]).map(([k, x]) => [k, { was: was[k], now: x }]));
  return { engine: { skim: SKIM_ENGINE_VERSION, sports: SPORTS_ENGINE_VERSION, waves: WAVE_PIPELINE_VERSION, config: CALIBRATION_CONFIG_VERSION, features: activeFeatures() }, recordedWith: o.engine || null,
    ...now, changed, steps: sk.detail?.steps || null };
}
