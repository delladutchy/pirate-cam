// Measured spectrum analysis for Ocean Metrics (view only — nothing here enters a rating). Pure.
//
// Input: one NDBC directional wave spectrum as bands [{ f (Hz), df (Hz), e (m²/Hz), a1, a2 (° true,
// waves coming FROM), r1, r2 }] (api/buoy.js, ?detail=1).
//
// 1. Directional spectrum S(f, θ). NDBC measures, per frequency, only the energy and four directional
//    moments (α1, α2, r1, r2 — Longuet-Higgins et al. 1963). The full direction distribution is NOT
//    measured; it is RECONSTRUCTED here with the maximum-entropy principle (Kobune & Hashimoto 1986):
//    the smoothest distribution matching the measured moments. Exact widths are an estimate; the
//    energy per frequency and the mean direction are measured.
// 2. Long-period share with a configurable threshold (band-level, measured).
// 3. Wave grouping ("sets"), offshore and statistical: the correlation κ between successive wave
//    heights follows from the spectrum shape (Battjes & van Vledder 1984, κ at τ = Tm02), and Kimura's
//    (1980) bivariate-Rayleigh run theory gives the expected number of waves per run above a height
//    and the expected waves from the start of one run to the next. Linear, deep-water theory at the
//    buoy; breaking, refraction and bars change sets at the beach.
import { groupVelocity, RHO, G } from './physics.js';
const D2R = Math.PI / 180;
const finite = Number.isFinite;

const usable = bands => (Array.isArray(bands) ? bands.filter(b => finite(b.f) && b.f > 0 && finite(b.df) && b.df > 0 && finite(b.e) && b.e >= 0) : []);

/** Direction distribution for one band → Float64Array of D(θ) at `dirs` (° compass), ∫D dθ = 1 (per
 *  radian), or null when the moments are missing.
 *  Maximum-entropy principle in Shannon's sense (Kobune & Hashimoto 1986): the smoothest distribution
 *  with exactly the measured first and second circular moments, D ∝ exp(λ1 cosθ + λ2 sinθ + λ3 cos2θ +
 *  λ4 sin2θ). Unlike Burg's MEM (Lygre & Krogstad 1986), which splits a single broad swell into two
 *  spurious peaks, it shows two peaks only when the measured moments require them. */
export function memDistribution(band, dirs, { firstOnly = false } = {}) {
  if (!finite(band.a1) || !finite(band.r1) || !dirs?.length) return null;
  const r1 = Math.min(0.97, Math.max(0, band.r1));
  const a2 = finite(band.a2) ? band.a2 : band.a1;
  let r2 = !firstOnly && finite(band.r2) ? Math.min(0.97, Math.max(0, band.r2)) : null;
  // The four measured moments must be realizable by SOME distribution (positive-definite Toeplitz
  // matrix). Noise sometimes breaks that (high r1 with low r2); then only the first moment is used.
  if (r2 != null) { const ph = 2 * (a2 - band.a1) * D2R; if (1 - 2 * r1 * r1 - r2 * r2 + 2 * r1 * r1 * r2 * Math.cos(ph) <= 1e-4) r2 = null; }
  // target moments; without r2 only the first moment is constrained
  const target = [r1 * Math.cos(band.a1 * D2R), r1 * Math.sin(band.a1 * D2R)];
  if (r2 != null) target.push(r2 * Math.cos(2 * a2 * D2R), r2 * Math.sin(2 * a2 * D2R));
  const n = target.length, K = dirs.length;
  const g = dirs.map(d => { const t = d * D2R; return [Math.cos(t), Math.sin(t), Math.cos(2 * t), Math.sin(2 * t)].slice(0, n); });
  let lam = new Array(n).fill(0);
  const evalAt = L => {
    let mx = -Infinity; const ex = new Float64Array(K);
    for (let k = 0; k < K; k++) { let v = 0; for (let j = 0; j < n; j++) v += L[j] * g[k][j]; ex[k] = v; if (v > mx) mx = v; }
    let Z = 0; for (let k = 0; k < K; k++) { ex[k] = Math.exp(ex[k] - mx); Z += ex[k]; }
    const m = new Array(n).fill(0); for (let k = 0; k < K; k++) for (let j = 0; j < n; j++) m[j] += ex[k] * g[k][j] / Z;
    const F = Math.log(Z) + mx - L.reduce((a, l, j) => a + l * target[j], 0);   // convex dual
    return { ex, Z, m, F };
  };
  let cur = evalAt(lam);
  for (let it = 0; it < 60; it++) {
    const grad = cur.m.map((v, j) => v - target[j]);
    if (Math.hypot(...grad) < 1e-7) break;
    const J = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let k = 0; k < K; k++) { const w = cur.ex[k] / cur.Z; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) J[i][j] += w * (g[k][i] - cur.m[i]) * (g[k][j] - cur.m[j]); }
    for (let i = 0; i < n; i++) J[i][i] += 1e-9;
    const step = solve(J, grad);
    if (!step) break;
    let a = 1, next = null;
    for (let h = 0; h < 30; h++, a /= 2) { const L = lam.map((l, j) => l - a * step[j]); const e = evalAt(L); if (e.F <= cur.F + 1e-12) { next = { L, e }; break; } }
    if (!next) break;
    lam = next.L; cur = next.e;
  }
  // not converged (moments at the edge of what is possible): fall back to the first moment only
  if (Math.hypot(...cur.m.map((v, j) => v - target[j])) > 1e-3 && n > 2) return memDistribution(band, dirs, { firstOnly: true });
  const dTheta = (K > 1 ? (dirs[1] - dirs[0]) : 360) * D2R;
  const D = new Float64Array(K);
  for (let k = 0; k < K; k++) D[k] = cur.ex[k] / (cur.Z * dTheta);
  D.firstOnly = n === 2;
  return D;
}
function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let i = 0; i < n; i++) if (i !== c) { const f = M[i][c] / M[c][c]; for (let j = c; j <= n; j++) M[i][j] -= f * M[c][j]; }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Directional spectrum grid: { dirs (°), freqs (Hz), periods (s), S: [[m²/Hz/°] per freq][per dir], max,
 *  reconstructed: true, method }. Bands without directional moments get null rows (energy known,
 *  direction not). */
export function directionalSpectrum(bands, { dirStep = 5 } = {}) {
  const B = usable(bands);
  if (!B.length) return null;
  const dirs = []; for (let d = 0; d < 360; d += dirStep) dirs.push(d);
  let max = 0, firstOnly = 0, energetic = 0;
  const S = B.map(b => {
    const D = memDistribution(b, dirs);
    if (!D) return null;
    if (b.e > 0) { energetic++; if (D.firstOnly) firstOnly++; }
    const row = Array.from(D, v => (b.e * v * D2R));   // per degree: S(f, θ) = E(f) · D(θ) [per rad] · (π/180)
    for (const v of row) if (v > max) max = v;
    return row;
  });
  return { dirs, freqs: B.map(b => b.f), periods: B.map(b => 1 / b.f), S, max, reconstructed: true, firstOnly, energetic, method: 'maximum-entropy estimate (Kobune & Hashimoto 1986) from NDBC α1, α2, r1, r2' };
}

const moment = (B, n) => B.reduce((a, b) => a + b.e * b.df * b.f ** n, 0);

/** Fraction of energy at periods ≥ periodS (band-level, measured). */
export function longPeriodShare(bands, periodS) {
  const B = usable(bands), m0 = moment(B, 0);
  if (!(m0 > 0) || !(periodS > 0)) return null;
  return B.filter(b => 1 / b.f >= periodS - 1e-9).reduce((a, b) => a + b.e * b.df, 0) / m0;
}

// ---- wave grouping (Kimura 1980; Battjes & van Vledder 1984) ----
/** Exponentially scaled modified Bessel I0: I0(x)·e^(−x), x ≥ 0 (Abramowitz & Stegun 9.8.1–9.8.2). */
export function i0e(x) {
  const ax = Math.abs(x);
  if (ax < 3.75) {
    const y = (x / 3.75) ** 2;
    return Math.exp(-ax) * (1 + y * (3.5156229 + y * (3.0899424 + y * (1.2067492 + y * (0.2659732 + y * (0.0360768 + y * 0.0045813))))));
  }
  const y = 3.75 / ax;
  return (1 / Math.sqrt(ax)) * (0.39894228 + y * (0.01328592 + y * (0.00225319 + y * (-0.00157565 + y * (0.00916281 + y * (-0.02057706 + y * (0.02635537 + y * (-0.01647633 + y * 0.00392377))))))));
}

/** Envelope correlation κ of successive waves from a frequency spectrum, at lag τ = Tm02. */
export function groupCorrelation(bands) {
  const B = usable(bands), m0 = moment(B, 0), m2 = moment(B, 2);
  if (!(m0 > 0) || !(m2 > 0)) return null;
  const tau = Math.sqrt(m0 / m2);
  let c = 0, s = 0;
  for (const b of B) { const w = b.e * b.df, ph = 2 * Math.PI * b.f * tau; c += w * Math.cos(ph); s += w * Math.sin(ph); }
  return { kappa: Math.min(0.999, Math.sqrt(c * c + s * s) / m0), tm02: tau, m0 };
}

/** Kimura run statistics for heights above x·Hrms (Rayleigh heights; default x = √2, i.e. Hs).
 *  → { p22, p11, wavesPerSet (mean run length above), setIntervalWaves (mean total run length) }. */
export function kimuraRuns(kappa, x = Math.SQRT2, { step = 0.01, xmax = 4.5 } = {}) {
  if (!finite(kappa) || kappa < 0) return null;
  const k2 = Math.min(0.998, kappa * kappa), q = 1 - k2;
  // P(H1 > h, H2 > h) by midpoint integration of the bivariate Rayleigh density (heights / Hrms)
  let both = 0;
  for (let u = x + step / 2; u < xmax; u += step) {
    for (let v = x + step / 2; v < xmax; v += step) {
      const z = 2 * kappa * u * v / q;
      both += 4 * u * v / q * Math.exp(-(u * u + v * v) / q + z) * i0e(z) * step * step;
    }
  }
  const pAbove = Math.exp(-x * x);
  const p22 = Math.min(0.999, both / pAbove);
  const bothBelow = 1 - 2 * pAbove + both;
  const p11 = Math.min(0.999, bothBelow / (1 - pAbove));
  const j1 = 1 / (1 - p22), j2 = j1 + 1 / (1 - p11);
  return { p22, p11, wavesPerSet: j1, setIntervalWaves: j2 };
}

/** Offshore wave grouping from a measured spectrum. setIntervalS uses Tm02 as the mean wave period. */
export function waveGrouping(bands) {
  const g = groupCorrelation(bands);
  if (!g) return null;
  const k = kimuraRuns(g.kappa);
  if (!k) return null;
  return { kappa: g.kappa, tm02: g.tm02, wavesPerSet: k.wavesPerSet, setIntervalWaves: k.setIntervalWaves, setIntervalS: k.setIntervalWaves * g.tm02,
    basis: 'statistical expectation at the buoy for waves above Hs (Kimura 1980; Battjes & van Vledder 1984)' };
}

/** Wave power at depth `depth` (m) by linear theory, summed over the measured spectrum:
 *  P = Σ ρ g E(f) Cg(f, h) Δf (kW per metre of crest). Exact for linear waves at the buoy; the bulk
 *  shortcut with one energy period overstates this by ~8 % in 10 m of water for mixed seas. */
export function spectralPowerKW(bands, depth) {
  const B = usable(bands);
  if (!B.length) return null;
  return B.reduce((a, b) => a + RHO * G * b.e * b.df * groupVelocity(1 / b.f, depth), 0) / 1000;
}

/** Sets from a simulated random sea with the measured spectrum (linear, Gaussian, random phases;
 *  deterministic seed). Heights by zero up-crossing; a "set" is a run of waves higher than Hs (4√m0).
 *  → { wavesPerSet, setIntervalWaves, setIntervalS, meanPeriodS, sets, waves }. Statistical: it says
 *  what this spectrum produces on average at the buoy, not when the next set arrives at the beach. */
export function simulateSets(bands, { waves = 12000, perBand = 8, oversample = 6, seed = 20261201 } = {}) {
  const B = usable(bands).filter(b => b.e > 0);
  if (B.length < 3) return null;
  let s = seed >>> 0; const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const re = [], im = [], cr = [], ci = [];
  const fmax = Math.max(...B.map(b => b.f)), dt = 1 / (fmax * oversample);
  for (const b of B) for (let j = 0; j < perBand; j++) {
    const f = b.f - b.df / 2 + (j + 0.5) * b.df / perBand, a = Math.sqrt(2 * b.e * b.df / perBand), p = 2 * Math.PI * rnd(), w = 2 * Math.PI * f;
    re.push(a * Math.cos(p)); im.push(a * Math.sin(p)); cr.push(Math.cos(w * dt)); ci.push(Math.sin(w * dt));
  }
  const n = re.length, m0 = moment(B, 0), hs = 4 * Math.sqrt(m0);
  const H = []; let prev = 0, mx = -Infinity, mn = Infinity, started = false, steps = 0, firstUp = 0, lastUp = 0;
  for (let guard = 0; H.length < waves && guard < waves * 400; guard++) {
    let y = 0;
    for (let i = 0; i < n; i++) { y += re[i]; const r2 = re[i] * cr[i] - im[i] * ci[i]; im[i] = re[i] * ci[i] + im[i] * cr[i]; re[i] = r2; }
    if (prev <= 0 && y > 0) { if (started) { H.push(mx - mn); lastUp = steps; } else { started = true; firstUp = steps; } mx = -Infinity; mn = Infinity; }
    if (y > mx) mx = y; if (y < mn) mn = y; prev = y; steps++;
  }
  const runs = [], starts = []; let cur = 0;
  H.forEach((h, i) => { if (h > hs) { if (!cur) starts.push(i); cur++; } else if (cur) { runs.push(cur); cur = 0; } });
  if (starts.length < 20) return null;
  const gaps = starts.slice(1).map((x, i) => x - starts[i]);
  const meanPeriodS = (lastUp - firstUp) * dt / Math.max(1, H.length);
  const between = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  return { wavesPerSet: runs.reduce((a, b) => a + b, 0) / runs.length, setIntervalWaves: between, setIntervalS: between * meanPeriodS, meanPeriodS, sets: starts.length, waves: H.length, hs,
    basis: 'simulated random sea with the measured spectrum (linear, random phases); waves higher than Hs' };
}
