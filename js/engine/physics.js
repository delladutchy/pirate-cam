// Shared coastal physics — ESTABLISHED relationships only (no tuning numbers live here; empirical
// thresholds, curves and weights are in js/config/calibration.js). Pure functions, SI units
// (metres, seconds, kg) unless a name says otherwise. Used by every sport engine.

export const RHO = 1025;          // sea-water density, kg/m³
export const G = 9.81;            // gravitational acceleration, m/s²
export const FT = 3.28084;        // feet per metre

/** Wave energy density of irregular waves, J/m²: E = ρ g Hs² / 16. */
export const energyDensity = hsM => RHO * G * hsM * hsM / 16;

/** Deep-water wavelength L₀ = g T² / 2π (m). */
export const deepWaterLength = T => G * T * T / (2 * Math.PI);

/** Wavenumber k (rad/m) for period T (s) and depth h (m) from the linear dispersion relation
 *  ω² = g k tanh(k h), solved by Newton iteration from a deep/shallow blend start. */
export function wavenumber(T, h) {
  const w = 2 * Math.PI / T, k0 = w * w / G;
  if (!(h > 0)) return k0;
  let k = k0 / Math.sqrt(Math.tanh(k0 * h)) || k0;
  for (let i = 0; i < 30; i++) {
    const th = Math.tanh(k * h), f = G * k * th - w * w, df = G * th + G * k * h * (1 - th * th);
    const dk = f / df; k -= dk;
    if (Math.abs(dk) < 1e-10 * k) break;
  }
  return k;
}

/** Group velocity Cg (m/s). depth null/undefined → deep water, Cg = g T / 4π. */
export function groupVelocity(T, depth = null) {
  if (!(depth > 0)) return G * T / (4 * Math.PI);
  const k = wavenumber(T, depth), c = (2 * Math.PI / T) / k, kh = k * depth;
  const n = 0.5 * (1 + (2 * kh) / Math.sinh(2 * kh));
  return n * c;
}

/** Wave power per metre of crest, kW/m: P = E · Cg. With depth unknown this is the labelled
 *  deep-water approximation P₀ = ρ g² Hs² T / 64π ≈ 0.49 Hs² T. T should be the ENERGY period. */
export function wavePowerKW(hsM, Te, depth = null) {
  if (!(hsM >= 0) || !(Te > 0)) return null;
  return energyDensity(hsM) * groupVelocity(Te, depth) / 1000;
}

/** Energy period from peak period: Te ≈ 0.9 Tp (JONSWAP-like spectra; common resource-assessment
 *  approximation, roughly ±10 % for single-peaked seas, worse for mixed seas). */
export const energyPeriodFromPeak = Tp => (Tp > 0 ? 0.9 * Tp : null);

/** Iribarren / surf-similarity parameter ξ = tanβ / √(H / L₀): ≲0.5 spilling, 0.5–3.3 plunging,
 *  ≳3.3 surging/collapsing (Battjes 1974). An indicator of breaker type only. */
export function iribarren(tanBeta, hM, T) {
  if (!(tanBeta > 0) || !(hM > 0) || !(T > 0)) return null;
  return tanBeta / Math.sqrt(hM / deepWaterLength(T));
}
export const breakerType = xi => (xi == null ? null : xi < 0.5 ? 'spilling' : xi <= 3.3 ? 'plunging' : 'surging');

/** Dean's dimensionless fall velocity Ω = H / (w_s T) — a beach-state indicator (≳6 dissipative /
 *  erosive tendency, ≲1–2 reflective / accretive tendency). Not a measurement of erosion. */
export const dimensionlessFallVelocity = (hM, wsMs, T) => (hM > 0 && wsMs > 0 && T > 0 ? hM / (wsMs * T) : null);

/** Relative longshore-transport exposure, Q_rel ∝ H^(5/2) |sin 2α| (CERC form, H in m, α = angle
 *  between wave crest approach and shore-normal). A relative proxy only — not a current speed. */
export const longshoreProxy = (hM, alphaDeg) => (hM >= 0 && Number.isFinite(alphaDeg) ? Math.pow(hM, 2.5) * Math.abs(Math.sin(2 * alphaDeg * Math.PI / 180)) : null);

/** Komar & Gaughan (1972) breaker height from (deep-water-equivalent) H and T, metres. */
export const komarGaughanM = (hM, T) => (hM > 0 && T > 0 ? 0.39 * Math.pow(G, 0.2) * Math.pow(T * hM * hM, 0.4) : 0);

/** Normalized tide (level − MLLW) / (MHHW − MLLW); values below 0 and above 1 are preserved. */
export const normalizedTide = (levelAboveMllw, mhhwAboveMllw) => (Number.isFinite(levelAboveMllw) && mhhwAboveMllw > 0 ? levelAboveMllw / mhhwAboveMllw : null);

/** Smallest angle between two bearings, 0..180. */
export const angDiff = (a, b) => { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; };

/** Piecewise-linear curve through [[x, y], ...] knots (sorted by x), flat beyond the ends. */
export function curve(knots, x) {
  if (!Number.isFinite(x)) return null;
  if (x <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) if (x <= knots[i][0]) { const [x0, y0] = knots[i - 1], [x1, y1] = knots[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
  return knots[knots.length - 1][1];
}
