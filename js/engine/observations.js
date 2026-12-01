// Local observations — the calibration loop. A person (or, later, a camera interface) records what
// the beach actually looked like; the record stores the prediction that was showing at that moment
// (no hindsight). Recent, still-relevant observations adjust the hours around them; they lose
// influence with time and are invalidated by a big tide or wave change. They never spread across
// the whole future forecast. Storage: this browser (localStorage) + JSON export — no server.
import { OBS_CALIBRATION } from '../config/calibration.js';

const HOUR = 3600e3;
export const SAND_STATES = ['unknown', 'firm_berm', 'ridge_runnel', 'eroded_soft', 'outer_bar_dominant', 'recovering', 'nourishment'];
export const OBS_SOURCES = ['person', 'camera'];
const KEY = 'pv:observations';

/**
 * Observation = { id, spotId, t (ISO), source: 'person'|'camera', reliability (0..1),
 *   observed: { shorebreakFt?, breakingFt?, breakingLocation?: 'shorebreak'|'inner-bar'|'outer-bar'|'mixed',
 *     outerBarActivity?: 'none'|'some'|'heavy', ratingSurf?, ratingBody?, shorebreakProximity?: 'close'|'mid'|'far', reachable?: bool,
 *     outerBarOnly?: bool, closeouts?: bool, slope?: 'flat'|'moderate'|'steep', sand_state?,
 *     runway?: 'good'|'short'|'flooded', insideTrough?: bool, ridgeRunnel?: bool,
 *     waveShape?: 'surging'|'dumping'|'plunging'|'spilling'|'closeout'|'mushy'|'punchy', peel?: 'left'|'right'|'both'|'none', clean?: bool,
 *     rating? (0..10) },
 *   predicted: { skim, surf, bodyboard, surfHeightFt, powerKW, tideNorm, windMph } }
 */
export function validateObservation(o) {
  const err = [];
  if (!o || typeof o.spotId !== 'string') err.push('spotId');
  if (!o || !Number.isFinite(Date.parse(o.t))) err.push('t');
  if (!o || !OBS_SOURCES.includes(o.source)) err.push('source');
  if (o?.observed?.sand_state && !SAND_STATES.includes(o.observed.sand_state)) err.push('sand_state');
  if (o?.source === 'camera' && o?.observed && ('breakingFt' in o.observed || 'shorebreakFt' in o.observed || 'sand_state' in o.observed)) err.push('camera observations cannot claim physical heights or sand firmness');
  for (const k of ['rating', 'ratingSurf', 'ratingBody']) if (o?.observed && k in o.observed && !(o.observed[k] >= 0 && o.observed[k] <= 10)) err.push(k);
  return err;
}

/** How much an observation still counts for a sample (0..1): age half-life, hard expiry, and
 *  invalidation by tide / wave-power change. Observations after the sample time never count. */
// Each limit tapers to zero over its last half (no on/off step as time passes or the tide moves),
// and the weight is re-based above minWeight so it fades to 0 continuously.
const taper = (x, limit) => Math.max(0, Math.min(1, (limit - x) / (0.5 * limit)));
export function relevance(o, sample, cfg = OBS_CALIBRATION) {
  const dt = (sample.t - Date.parse(o.t)) / HOUR;
  if (dt < -0.25) return 0; // a later observation never rewrites an earlier forecast hour... except the current (±15 min)
  if (!(dt <= cfg.maxAgeH)) return 0;
  const env = observedEnv(o);
  let w = Math.pow(0.5, Math.max(0, dt) / cfg.relevanceHalfLifeH) * (o.reliability ?? 1) * taper(Math.max(0, dt), cfg.maxAgeH);
  if (Number.isFinite(env.tideNorm) && Number.isFinite(sample.tideNorm)) w *= taper(Math.abs(sample.tideNorm - env.tideNorm), cfg.maxTideChange);
  const P = sample.waves?.powerKW;
  if (Number.isFinite(env.powerKW) && Number.isFinite(P) && env.powerKW > 0) w *= taper(Math.abs(P - env.powerKW) / env.powerKW, cfg.maxPowerChange);
  return w > cfg.minWeight ? (w - cfg.minWeight) / (1 - cfg.minWeight) : 0;
}
/** The conditions at the moment of an observation (schema 2: inputs/derived; schema 1: predicted). */
function observedEnv(o) {
  return { tideNorm: o.derived?.tideNorm ?? o.predicted?.tideNorm, powerKW: o.derived?.powerKW ?? o.predicted?.powerKW };
}

/** The observed facts that apply to a sample: the most relevant observation's flags, or null. */
export function activeObservation(list, spotId, sample, cfg = OBS_CALIBRATION) {
  let best = null, bw = 0;
  for (const o of list || []) {
    if (o.spotId !== spotId) continue;
    const w = relevance(o, sample, cfg);
    if (w > bw) { bw = w; best = o; }
  }
  if (!best) return null;
  const ob = best.observed || {};
  return {
    weight: bw, id: best.id, source: best.source,
    reachable: ob.reachable === true && ob.outerBarOnly !== true ? true : undefined,
    outerBarOnly: ob.outerBarOnly === true || ob.reachable === false,
    closeouts: ob.closeouts === true,
    flooded: ob.runway === 'flooded',
    sand_state: ob.sand_state && ob.sand_state !== 'unknown' ? ob.sand_state : ob.ridgeRunnel ? 'ridge_runnel' : undefined,
  };
}

// ---------- storage (this browser) ----------
export function loadObservations(storage = globalThis.localStorage) {
  try { const v = JSON.parse(storage?.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function saveObservation(o, storage = globalThis.localStorage) {
  const errs = validateObservation(o);
  if (errs.length) throw new Error('invalid observation: ' + errs.join(', '));
  const all = loadObservations(storage).filter(x => x.id !== o.id);
  all.push(o);
  storage?.setItem(KEY, JSON.stringify(all.slice(-500)));
  return all;
}
export const exportObservations = (storage = globalThis.localStorage) => JSON.stringify(loadObservations(storage), null, 2);

/** Prediction error summary for calibration vs validation sets (every other observation by time
 *  goes to validation, so tuning on one set can be checked on the other). */
export function calibrationSummary(list) {
  const rows = [...(list || [])].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const split = { calibration: [], validation: [] };
  rows.forEach((o, i) => split[i % 2 ? 'validation' : 'calibration'].push(o));
  const stats = set => {
    const sh = o => o.derived?.surfHeightFt ?? o.predicted?.surfHeightFt; // schema 2 / schema 1
    const h = set.filter(o => Number.isFinite(o.observed?.breakingFt) && Number.isFinite(sh(o)));
    const r = set.filter(o => Number.isFinite(o.observed?.rating) && Number.isFinite(o.predicted?.skim));
    return {
      n: set.length,
      heightBiasFt: h.length ? +(h.reduce((a, o) => a + sh(o) - o.observed.breakingFt, 0) / h.length).toFixed(2) : null,
      skimMeanAbsError: r.length ? +(r.reduce((a, o) => a + Math.abs(o.predicted.skim - o.observed.rating), 0) / r.length).toFixed(2) : null,
      falsePositiveGoodEpic: r.filter(o => o.predicted.skim >= 6.5 && o.observed.rating < 4).length,
    };
  };
  return { calibration: stats(split.calibration), validation: stats(split.validation) };
}
