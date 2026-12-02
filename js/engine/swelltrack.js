// Follow individual model swell systems through time (view only — nothing here enters a rating). Pure.
//
// Input: hourly lists of separated wave fields from the NOAA GFS-Wave point bulletin (station 44009,
// offshore): [{ t, parts: [{ hsM, periodS, fromDeg, local }] }]. The bulletin numbers its fields per
// hour by size, so "the biggest field" at two hours need not be the same swell. Here two fields at
// consecutive hours are the same SYSTEM only when their direction and period both stay close
// (OCEAN_METRICS_CONFIG.track); otherwise a system ends and another starts. When two fields compete
// for one system the closer match keeps it. A system can pause for up to `maxGapH` hours (a field that
// briefly drops out of the bulletin) and continue.
//
// Output: systems [{ id, color (index into the shared palette; −1 = local wind sea), local, points:
// [{ t, hsM, periodS, fromDeg }], peak }]. Colors are assigned by peak energy over the tracked span, so
// the most energetic swell is always color 0 and keeps that color everywhere the panel draws it.
import { angDiff } from './physics.js';
import { OCEAN_METRICS_CONFIG } from '../config/oceanmetrics.js';

const HOUR = 3600e3;

/** Cost of linking field b to a system whose last field is a (Infinity when not plausible). */
export function linkCost(a, b, cfg = OCEAN_METRICS_CONFIG.track) {
  if (!a || !b || !(a.periodS > 0) || !(b.periodS > 0)) return Infinity;
  const dd = angDiff(a.fromDeg, b.fromDeg), dt = Math.abs(Math.log(b.periodS / a.periodS));
  if (dd > cfg.maxDirDeg || dt > cfg.maxLogPeriod) return Infinity;
  return dd / cfg.maxDirDeg + dt / cfg.maxLogPeriod + (a.local !== b.local ? 0.5 : 0);
}

export function trackSystems(hours, cfg = OCEAN_METRICS_CONFIG.track, palette = 6) {
  const list = (hours || []).filter(h => h && h.t && Array.isArray(h.parts)).sort((a, b) => a.t - b.t);
  const systems = [];
  let nextId = 0;
  for (const h of list) {
    const live = systems.filter(s => +h.t - +s.points.at(-1).t <= cfg.maxGapH * HOUR && +h.t > +s.points.at(-1).t);
    const pairs = [];
    h.parts.forEach((p, j) => live.forEach((s, i) => { const c = linkCost(s.points.at(-1), p, cfg); if (c < Infinity) pairs.push({ c, i, j }); }));
    pairs.sort((x, y) => x.c - y.c);
    const usedS = new Set(), usedP = new Set();
    for (const { i, j } of pairs) {
      if (usedS.has(i) || usedP.has(j)) continue;
      usedS.add(i); usedP.add(j);
      live[i].points.push({ t: h.t, ...pick(h.parts[j]) });
    }
    h.parts.forEach((p, j) => { if (!usedP.has(j)) systems.push({ id: nextId++, points: [{ t: h.t, ...pick(p) }] }); });
  }
  for (const s of systems) {
    s.local = s.points.filter(p => p.local).length > s.points.length / 2;
    s.peak = s.points.reduce((m, p) => (!m || p.hsM > m.hsM ? p : m), null);
  }
  // colors: swells by peak energy (0 = most energetic), each taking the first color not used by a
  // system that overlaps it in time (±3 h) — so two swells on screen together never share a color,
  // and a 7-day forecast does not run out of colors. Local wind sea is the neutral color (−1).
  const swells = systems.filter(s => !s.local).sort((a, b) => b.peak.hsM - a.peak.hsM);
  const span = s => [+s.points[0].t - 3 * HOUR, +s.points.at(-1).t + 3 * HOUR];
  const used = [];                                   // [color] → [[from, to], …]
  for (const s of swells) {
    const [a, b] = span(s);
    let c = 0;
    while ((used[c] || []).some(([x, y]) => a <= y && x <= b) && c < palette - 1) c++;
    s.color = c; (used[c] ||= []).push([a, b]);
  }
  for (const s of systems) if (s.local) s.color = -1;
  return systems.sort((a, b) => a.id - b.id);
}
const pick = p => ({ hsM: p.hsM, periodS: p.periodS, fromDeg: p.fromDeg, local: !!p.local });

/** The tracked systems' fields at time t (exact hour within ±30 min) → [{ ...field, system }]. */
export function systemsAt(systems, t) {
  const out = [];
  for (const s of systems || []) {
    const p = s.points.find(q => Math.abs(+q.t - +t) <= 30 * 60e3);
    if (p) out.push({ ...p, system: s.id, color: s.color, local: s.local });
  }
  return out;
}

/** Give measured systems (buoy partitions) the color of the model system they plainly match (same
 *  direction and period rules); unmatched ones get the next free colors. Colors only — the
 *  measured values are never replaced by model values. */
export function colorMeasured(measured, modelNow, cfg = OCEAN_METRICS_CONFIG.track) {
  const taken = new Set((modelNow || []).map(m => m.color));
  let free = 0;
  const nextFree = () => { while (taken.has(free) && free < 5) free++; taken.add(free); return free; };
  const pairs = [];
  (measured || []).forEach((p, i) => (modelNow || []).forEach((m, j) => {
    const c = linkCost({ periodS: m.periodS, fromDeg: m.fromDeg, local: m.local }, { periodS: p.tpS, fromDeg: p.fromDeg, local: p.kind === 'wind sea' }, { ...cfg, maxDirDeg: cfg.maxDirDeg + 10, maxLogPeriod: cfg.maxLogPeriod + 0.1 });
    if (c < Infinity) pairs.push({ c, i, j });
  }));
  pairs.sort((a, b) => a.c - b.c);
  const color = new Array((measured || []).length).fill(null), usedM = new Set();
  for (const { i, j } of pairs) { if (color[i] != null || usedM.has(j)) continue; color[i] = modelNow[j].color; usedM.add(j); }
  return (measured || []).map((p, i) => ({ ...p, color: color[i] != null ? color[i] : p.kind === 'wind sea' ? -1 : nextFree(), matched: color[i] != null }));
}
