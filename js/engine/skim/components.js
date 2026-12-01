// Skim Engine components — pure functions, each answering one physical question. Thresholds and
// curves come from the calibration config passed in (js/config/calibration.js); physics from
// js/engine/physics.js. Each returns { q (0..1 multiplier/quality) , tags, ... } or null when its
// input is missing (never a fabricated value).
import { curve, angDiff, iribarren, breakerType, longshoreProxy, FT } from '../physics.js';
import { feature } from '../../config/features.js';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const inSector = (deg, [a, b]) => (a <= b ? deg >= a && deg <= b : deg >= a || deg <= b);

/** Wave-energy suitability from approach wave power (kW/m). One input: no separate height/period reward. */
export function energyComponent(waves, cfg) {
  if (!waves || !Number.isFinite(waves.powerKW)) return null;
  const q = curve(cfg.wavePower, waves.powerKW);
  const tags = [];
  if (q >= 0.8) tags.push(['+', 'Enough wave push']);
  else if (q >= 0.45) tags.push(['+', 'Small but clean shorebreak potential']);
  else tags.push(['-', q < 0.15 ? 'Not enough wave energy' : 'Weak wave push']);
  return { key: 'energy', q, powerKW: waves.powerKW, tags };
}

/**
 * Outer-bar breaking sensitivity: share of plausible bar depths (z below MLLW, sampled uniformly)
 * where the approach height breaks on the bar at the current water level η (m above MLLW).
 * h = z + η; an exposed bar (h ≤ 0) counts as breaking there. Soft logistic edge around γ.
 * A sensitivity index, not a probability.
 */
export function outerBarRisk(approachHsM, etaM, sandbar) {
  if (!(approachHsM >= 0) || !Number.isFinite(etaM)) return null;
  const { depthMinM: z0, depthMaxM: z1, samples: n, gamma, softness } = sandbar;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const z = z0 + (z1 - z0) * (n === 1 ? 0.5 : i / (n - 1)), h = z + etaM;
    s += h <= 0.05 ? 1 : 1 / (1 + Math.exp(-((approachHsM / h) - gamma) / softness));
  }
  return s / n;
}

export function reachComponent(waves, etaM, cfg, obs) {
  const seen = obs?.reachable === true ? clamp(obs.weight ?? 1) : 0;
  const est = waves && Number.isFinite(waves.approachHsM) && Number.isFinite(etaM) ? outerBarRisk(waves.approachHsM, etaM, cfg.sandbar) : null;
  if (seen > 0) {
    const q0 = est == null ? 1 : curve(cfg.outerBarPenalty, est);
    return { key: 'reach', q: q0 + (1 - q0) * seen, risk: est, observed: true, tags: [['+', 'Reachable shorebreak confirmed by recent observation']] };
  }
  if (est == null) return null;
  const risk = est, mode = cfg.reachMode ?? feature('skimReachMode');
  if (mode === 'index') {
    const q = curve(cfg.outerBarPenalty, risk);
    const tags = risk >= 0.5 ? [['-', 'Elevated outer-bar breaking risk']] : risk >= 0.2 ? [['-', 'Some waves may break on the outer bar']] : [];
    return { key: 'reach', q, risk, mode, tier: risk >= 0.9 ? 'inferred-outer-bar' : risk >= 0.2 ? 'depends-on-bar-depth' : 'unlikely', tags };
  }
  // 'robust' (or 'off'): only breaking implied across the whole plausible depth range changes the score
  const robust = curve(cfg.outerBarRobustPenalty, risk), q = mode === 'off' ? 1 : robust;
  const tier = robust < 1 ? 'inferred-outer-bar' : risk >= 0.2 ? 'depends-on-bar-depth' : 'unlikely';
  const tags = tier === 'inferred-outer-bar' ? [['-', 'Waves likely to break on the outer bar at any plausible bar depth']] : [];
  return { key: 'reach', q, risk, mode, tier, tags };
}

/** Tide & runway: normalized tide (MLLW 0 … MHHW 1, outside values kept) and trend. */
export function tideComponent(norm, rising, cfg) {
  if (!Number.isFinite(norm) || typeof rising !== 'boolean') return null;
  const t = cfg.tide, q = curve(rising ? t.rising : t.falling, norm);
  const tags = [];
  if (norm > t.floodedAbove) tags.push(['-', 'Very high water — runway may be flooded']);
  else if (norm < 0.02) tags.push(['-', 'Dead low — outer bars exposed']);
  else if (rising && norm <= 0.55) tags.push(['+', 'Favorable low incoming tide']);
  else if (!rising && norm >= 0.55) tags.push(['+', 'Favorable high outgoing tide']);
  else if (!rising) tags.push(['-', 'Outgoing toward low — usually less favorable (local rule)']);
  else tags.push(['-', 'Incoming toward high — less runway']);
  return { key: 'tide', q, norm, tags, flooded: norm > t.floodedAbove };
}

/** Wind for skimming: board handling by speed (any direction), extra face loss onshore, absolute gusts. */
export function windComponent(wind, facing, cfg) {
  if (!wind || !Number.isFinite(wind.mph)) return null;
  const w = cfg.wind, mph = wind.mph;
  let q = curve(w.speed, mph);
  const tags = [];
  let comp = 0;
  if (Number.isFinite(facing) && Number.isFinite(wind.fromDeg) && mph > 0) {
    comp = Math.cos(angDiff(wind.fromDeg, facing + 180) * Math.PI / 180); // +1 offshore, −1 onshore
    if (comp < 0) q *= 1 - w.onshoreFace * (-comp) * Math.min(1, mph / 12);
  }
  const shelter = clamp(cfg.wind_shelter_factor ?? 0);
  if (shelter > 0) q = q + (1 - q) * shelter;
  if (mph <= 7) tags.push(['+', comp > 0.5 ? 'Light offshore wind' : 'Light wind']);
  else if (mph > 15) tags.push(['-', comp > 0.5 ? 'Strong offshore wind' : comp < -0.5 ? 'Strong onshore wind' : 'Strong wind']);
  else if (mph > 10) tags.push(['-', comp > 0.5 ? 'Breezy offshore — harder board handling' : comp < -0.5 ? 'Onshore wind' : 'Breezy']);
  else if (comp < -0.5) tags.push(['-', 'Onshore wind']);
  if (Number.isFinite(wind.gustMph)) {
    const [s0, s1, sMin] = w.gustSpreadMph, d = wind.gustMph - mph;
    const g = curve(w.gust, wind.gustMph), spread = 1 - (1 - sMin) * clamp((d - s0) / (s1 - s0));
    q *= g * spread;
    if (g < 0.9) tags.push(['-', comp > 0.5 ? 'Strong offshore gusts' : 'Strong gusts']);
    else if (spread < 0.96) tags.push(['-', 'Gusty']);
  }
  return { key: 'wind', q: clamp(q), tags };
}

/** Peel / closeout geometry from the aimed swell direction. Unknown sectors → neutral. */
export function peelComponent(waves, facing, cfg) {
  const g = waves?.geometry, dir = g?.fromDeg, H = waves?.approachHsM;
  if (!Number.isFinite(dir) || !Number.isFinite(facing)) return { key: 'peel', q: 1, known: false, tags: [] };
  const p = cfg.peel, a = angDiff(dir, facing), tags = [];
  // Only a configured closeout sector changes the score; the straight-in heuristic is reported as a
  // risk (detail + tag) but stays neutral, because the beach's sectors are unverified.
  let q = 1, closeoutRisk = 0;
  const sector = p.closeoutSectors.some(s => inSector(dir, s));
  if (sector) closeoutRisk = 1;
  else if (a <= p.straightInDeg && H >= p.straightInMinHsM) closeoutRisk = clamp((1 - a / p.straightInDeg) * Math.min(1, H / (2 * p.straightInMinHsM)));
  if (closeoutRisk > 0.3) tags.push(['-', 'Potential closeout conditions']);
  if (sector) q *= 1 - p.closeoutPenalty;
  if (p.favorableSectors.some(s => inSector(dir, s)) && p.favorableBonus > 0) { q = Math.min(1, q * (1 + p.favorableBonus)); tags.push(['+', 'Swell angle favors peeling']); }
  return { key: 'peel', q, known: true, closeoutRisk, angle: a, tags };
}

/** Skimmer size preference above waist-high (robust reach mode only; the index mode covered big
 *  waves through the outer-bar penalty). Preference, not physics — see calibration.sizePreference. */
export function sizeComponent(waves, cfg) {
  const mode = cfg.reachMode ?? feature('skimReachMode');
  if (mode === 'index' || !cfg.sizePreference || !(waves?.approachHsM > 0) || !(waves?.periodS > 0)) return { key: 'size', q: 1, tags: [] };
  const hb = 0.39 * Math.pow(9.81, 0.2) * Math.pow(waves.periodS * waves.approachHsM ** 2, 0.4), q = curve(cfg.sizePreference, hb);
  return { key: 'size', q, hbIndexM: hb, tags: q < 0.95 ? [['-', 'Waves bigger than ideal for skimming']] : [] };
}

/** Breaker type (Iribarren) — neutral when slope is unknown. */
export function breakerComponent(waves, cfg) {
  const tb = cfg.breaker.tanBeta;
  const xi = iribarren(tb, waves?.approachHsM, waves?.periodS);
  if (xi == null) return { key: 'breaker', q: 1, known: false, tags: [] };
  const type = breakerType(xi);
  return { key: 'breaker', q: cfg.breaker[type] ?? 1, known: true, xi, type, tags: type === 'plunging' ? [['+', 'Punchy (plunging) breakers likely']] : [] };
}

/** Relative longshore exposure (proxy) — a tag, and a penalty only if configured. */
export function longshoreComponent(waves, facing, cfg) {
  const dir = waves?.geometry?.fromDeg, H = waves?.approachHsM;
  if (!Number.isFinite(dir) || !Number.isFinite(facing) || !Number.isFinite(H)) return { key: 'longshore', q: 1, known: false, tags: [] };
  const rel = longshoreProxy(H, angDiff(dir, facing)) / cfg.longshore.reference;
  return { key: 'longshore', q: 1 - clamp(cfg.longshore.penalty * Math.max(0, rel - 1)), rel, known: true, tags: rel > 1 ? [['-', 'Strong sideways drift potential (estimate)']] : [] };
}

/** Coastal structures: neutral unless a directional relationship is configured. */
export function structureComponent(waves, cfg) {
  const dir = waves?.geometry?.fromDeg;
  let q = cfg.structure_modifier ?? 1;
  for (const s of cfg.structures || []) if (Number.isFinite(dir) && s.favorableSwellFrom && inSector(dir, s.favorableSwellFrom)) q *= s.modifier ?? 1;
  return { key: 'structure', q, tags: [] };
}

/** Dynamic morphology from a relevant observation only; unknown → neutral. */
export function morphologyComponent(obs, cfg) {
  const state = obs?.sand_state || 'unknown', ow = clamp(obs?.weight ?? 1);
  const q = (1 + ((cfg.morphology[state] ?? 1) - 1) * ow) * (cfg.slope_modifier ?? 1); // observation weight scales it
  const tags = state === 'unknown' ? [] : state === 'ridge_runnel' ? [['-', 'Ridge and runnel reported']] : state === 'eroded_soft' ? [['-', 'Soft / eroded sand reported']]
    : state === 'outer_bar_dominant' ? [['-', 'Outer-bar dominant beach reported']] : state === 'firm_berm' ? [['+', 'Firm berm reported']] : [];
  return { key: 'morphology', q, state, tags };
}

export const metresAboveMllw = ft => (Number.isFinite(ft) ? ft / FT : null);
