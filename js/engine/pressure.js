// Station air-pressure tendency (NOAA CO-OPS, 6-min): SUPPORTING evidence for the window-stability
// layer. It never changes a score and, by default, never a stability class (config/calibration.js
// PRESSURE_CALIBRATION has the local evidence and its limits). Pure.
import { PRESSURE_CALIBRATION } from '../config/calibration.js';

const MIN = 60e3, HOUR = 3600e3;
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

/** rows: [[ms, hPa], …] oldest first. → { status: 'ok' | 'stale' | 'missing', t, hPa, d1, d3, d6, trend } */
export function pressureTendency(rows, now, cfg = PRESSURE_CALIBRATION) {
  if (!Array.isArray(rows) || rows.length < 2) return { status: 'missing', t: null, hPa: null, d1: null, d3: null, d6: null, trend: null };
  const tN = rows.at(-1)[0], ageMin = (+now - tN) / MIN;
  // each value = median of readings within ±12 min (one bad 6-min value cannot make a "rapid" change)
  const at = t => { const v = rows.filter(([x]) => Math.abs(x - t) <= 12 * MIN).map(r => r[1]); return v.length ? median(v) : null; };
  const p0 = at(tN), d = h => { const p = at(tN - h * HOUR); return p0 != null && p != null ? Math.round((p0 - p) * 10) / 10 : null; };
  const out = { status: ageMin <= cfg.maxAgeMin ? 'ok' : 'stale', t: new Date(tN), ageMin: Math.round(ageMin), hPa: p0 == null ? null : Math.round(p0 * 10) / 10, d1: d(1), d3: d(3), d6: d(6), trend: null };
  if (out.status !== 'ok' || out.d3 == null) return out;
  const r = cfg.rapidHpa3h;
  out.trend = out.d3 <= -r ? 'falling-rapidly' : out.d3 >= r ? 'rising-rapidly' : out.d3 <= -1 ? 'falling' : out.d3 >= 1 ? 'rising' : 'steady';
  return out;
}

/** A short note cross-referencing the tendency with the forecast wind (null when there is nothing to say). */
export function pressureNote(p, windChangeAhead) {
  if (!p || p.status !== 'ok') return null;
  const d3 = `${p.d3 > 0 ? '+' : '−'}${Math.abs(p.d3).toFixed(1)} hPa in 3 h`;
  if (p.trend === 'falling-rapidly') return windChangeAhead
    ? `Pressure falling quickly (${d3}) — consistent with the forecast wind change`
    : `Pressure falling quickly (${d3}) with no wind change forecast yet — a change could come sooner than forecast`;
  if (p.trend === 'rising-rapidly') return `Pressure rising quickly (${d3}) — on its own a weak signal at these beaches`;
  return null;
}
