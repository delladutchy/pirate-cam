// Skim Engine — the Pirate Score (0.0–10.0). Consumes the shared environmental sample (waves from
// engine/surf.js, tide level and trend, wind, weather) and the spot's calibration; produces both the
// legacy sample fields the UI already reads ({ score, label, tone, reasons, factors }) and the
// standardized SportForecast (engine/contract.js).
//
//   core  = 10 × energy^w_e × tide^w_t × wind^w_w        (weighted geometric mean: one poor factor limits)
//   × reach (outer-bar sensitivity) × peel/closeout × breaker × longshore × structure × morphology
//   weakest link: smooth extra loss for a very poor tide or wind (estimated → never a hard cap)
//   ceilings: energy ceiling (small waves can be Fair, never Epic); smooth Epic alignment; observed outer-bar-only,
//             closeouts or flooded runway (scaled by observation weight); severe wind; thunder
//   weather: rain / thunder as before
// Unknown inputs are neutral (never a fabricated penalty); missing waves / tide / wind → no score.
import { curve, komarGaughanM } from '../physics.js';
import { feature } from '../../config/features.js';
import { ratingFor, makeForecast } from '../contract.js';
import { sizeComponent, energyComponent, reachComponent, tideComponent, windComponent, peelComponent, breakerComponent, longshoreComponent, structureComponent, morphologyComponent, metresAboveMllw } from './components.js';

/** Bump on any change to how the Skim Engine turns inputs into a score (stored with observations). */
export const SKIM_ENGINE_VERSION = '2.3.0'; // 2.2: optional single energy curve; 2.3: reach tiers (index | robust | off), size preference in robust mode, feature flags
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

/**
 * s: { t, waves, tide: { height (ft MLLW), rising }, tideNorm, anomalyFt, wind, pop, thunder }
 * ctx: { spot, cfg (getSkimConfig), obs (activeObservation or null) }
 */
export function skimScore(s, { spot, cfg, obs = null }) {
  const facing = spot.profile?.shoreFacingDeg;
  const single = (cfg.energyModel ?? (feature('skimSingleEnergy') ? 'single' : 'core+cap')) === 'single';
  let energy = energyComponent(s.waves, cfg);
  if (single && energy) {
    const x = komarGaughanM(s.waves.approachHsM, s.waves.periodS), q = curve(cfg.singleEnergy.knots, x);
    energy = { ...energy, q, hbIndexM: x, tags: [q >= 0.75 ? ['+', 'Enough wave push'] : q >= 0.45 ? ['+', 'Small but clean shorebreak potential'] : ['-', q < 0.15 ? 'Not enough wave energy' : 'Weak wave push']] };
  }
  const tide = tideComponent(s.tideNorm, s.tide?.rising, cfg);
  const wind = windComponent(s.wind, facing, cfg);
  const missing = [!energy && 'waves', !tide && 'tide', !wind && 'wind'].filter(Boolean);
  if (missing.length) return { score: null, reason: 'incomplete', missing };

  const etaM = metresAboveMllw((s.tide?.height ?? NaN) + (s.anomalyFt || 0));
  const reach = reachComponent(s.waves, etaM, cfg, obs) || { key: 'reach', q: 1, tags: [] };
  const peel = peelComponent(s.waves, facing, cfg), breaker = breakerComponent(s.waves, cfg);
  const longshore = longshoreComponent(s.waves, facing, cfg), structure = structureComponent(s.waves, cfg), morph = morphologyComponent(obs, cfg), size = sizeComponent(s.waves, cfg);

  const w = cfg.weights, f = x => Math.max(0.02, x), ow = obs ? clamp(obs.weight ?? 1) : 0;
  const steps = []; // every adjustment, in order: { step, value (×, cap or −), score after }
  const log = (step, value, kind) => steps.push({ step, kind, value: Math.round(value * 1000) / 1000, score: Math.round(score * 100) / 100 });
  // tide: the incoming/outgoing preference is an empirical rule — a confirmed reachable shorebreak relieves it
  let tq = tide.q;
  if (obs?.reachable === true && !tide.flooded) tq = tide.q + (1 - tide.q) * cfg.tide.reachableRelief * ow;

  let score = 10 * Math.pow(f(energy.q), single ? 1 : w.energy) * Math.pow(f(tq), w.tide) * Math.pow(f(wind.q), w.wind);
  log(single ? 'core: 10 × energy(single curve) × tide^w × wind^w' : 'core: 10 × energy^w × tide^w × wind^w', score, 'base');
  for (const [name, c] of [['size preference', size], ['reach (outer bar)', reach], ['peel / closeout', peel], ['breaker type', breaker], ['longshore', longshore], ['structures', structure], ['sand state', morph]]) {
    if (c.q !== 1) { score *= c.q; log(name, c.q, '×'); }
  }
  const qMin = Math.min(tq, wind.q), wl = cfg.weakLink;
  if (qMin < wl.below) { const m = 1 - wl.depth * Math.pow((wl.below - qMin) / wl.below, wl.power); score *= m; log('weakest link (tide / wind)', m, '×'); }

  const tags = [...energy.tags, ...tide.tags, ...wind.tags, ...size.tags, ...reach.tags, ...peel.tags, ...breaker.tags, ...longshore.tags, ...morph.tags];
  const ceil = (name, cap) => { if (score > cap) { score = cap; log(name, cap, 'cap'); } };
  if (!single) ceil('small-wave ceiling (energy)', curve(cfg.energyCeiling, energy.q));   // the single curve already holds the threshold
  ceil('Epic alignment (weakest core factor)', curve(cfg.epicCeiling, Math.min(energy.q, tq, wind.q, reach.q)));
  // observed limits: the full cap at weight 1, fading with the observation's weight
  const seen = (cap, flag, text) => { if (!flag || !(ow > 0)) return; tags.push(['-', text]); if (score > cap) { score -= ow * (score - cap); log(text, cap, 'cap×w'); } };
  seen(cfg.confirmedOuterBarCap, obs?.outerBarOnly, 'Waves breaking only on the outer bar (observed)');
  seen(cfg.confirmedCloseoutCap, obs?.closeouts, 'Closeouts without a rideable face (observed)');
  seen(cfg.tide.confirmedFloodedCap, obs?.flooded, 'Flooded runway (observed)');
  const sw = cfg.severeWind;
  const sev = Math.max(s.wind.mph / sw.mph, Number.isFinite(s.wind.gustMph) ? s.wind.gustMph / sw.gustMph : 0);
  if (sev > sw.rampFrom) {
    if (sev >= 1) tags.push(['-', 'Severe wind — board handling impractical']);
    ceil('severe wind', 10 - (10 - sw.cap) * clamp((sev - sw.rampFrom) / (1 - sw.rampFrom)));
  }
  if (Number.isFinite(s.pop)) { const d = curve(cfg.rain, s.pop); if (d > 0) { score -= d; log('rain chance', d, '−'); tags.push(['-', s.pop >= 70 ? 'Rain likely' : 'Chance of rain']); } }
  if (Number.isFinite(s.thunder) && s.thunder >= 25) { tags.push(['-', 'Thunderstorms possible']); ceil('thunderstorms (safety)', 3); }
  score = Math.round(clamp(score, 0, 10) * 10) / 10;

  const r = ratingFor(score);
  const factors = [
    { key: 'energy', q: energy.q, w: w.energy, why: energy.tags }, { key: 'tide', q: tq, w: w.tide, why: tide.tags, estimated: tide.q }, { key: 'wind', q: wind.q, w: w.wind, why: wind.tags },
    { key: 'reach', q: reach.q, why: reach.tags, risk: reach.risk ?? null }, { key: 'peel', q: peel.q, why: peel.tags, known: peel.known },
  ];
  // reasons: strongest pluses and minuses (by how far the factor is from neutral)
  const weight = t => { const fx = [energy, tide, wind, size, reach, peel, breaker, longshore, morph].find(c => c.tags.includes(t)); const q = fx ? fx.q : 0.5; return t[0] === '+' ? q : 1 - q + 0.01; };
  const pos = tags.filter(t => t[0] === '+').sort((a, b) => weight(b) - weight(a)).slice(0, 3);
  const neg = tags.filter(t => t[0] === '-').sort((a, b) => weight(b) - weight(a)).slice(0, 3);
  const reasons = [...pos, ...neg].map(t => ({ sign: t[0], text: t[1], weight: Math.round(weight(t) * 100) / 100 }));
  return {
    score, label: r.label, tone: r.tone, reasons, factors, weights: w, coverage: 1,
    detail: { reachTier: reach.tier ?? (reach.observed ? 'observed-reachable' : null), energyModel: single ? 'single' : 'core+cap', hbIndexM: energy.hbIndexM ?? null, powerKW: energy.powerKW, tideNorm: tide.norm, outerBarRisk: reach.risk ?? null, closeoutRisk: peel.closeoutRisk ?? null, morphology: morph.state, observed: !!obs, steps },
  };
}

/** Standardized SportForecast for a skim result (+ its confidence). */
export function skimForecast(spotId, s, res, conf) {
  return makeForecast({
    sport: 'skim', spotId, t: s.t, score: res.score, confidence: conf?.level ?? null,
    favorable: (res.reasons || []).filter(x => x.sign === '+').map(x => x.text),
    limiting: (res.reasons || []).filter(x => x.sign === '-').map(x => x.text),
    uncertainty: conf?.factors || [],
  });
}
