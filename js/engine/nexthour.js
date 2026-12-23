// Apple Weather's next-hour precipitation forecast (api/nexthour.js, WeatherKit forecastNextHour) in
// words and bars. Only Apple's own minute forecast is used — its periods and its per-minute chance and
// intensity. Nothing here comes from the NWS hourly chances or from radar motion: when the minute
// forecast is missing, stale or too short, usableNextHour() gives null and the app says only what the NWS
// hourly forecast supports, to the hour.
const MIN = 60e3;
export const LIGHT_MM = 2.5, HEAVY_MM = 7.6;    // mm/h (American Meteorological Society): light < 2.5 ≤ moderate < 7.6 ≤ heavy
export const MAX_AGE = 20 * MIN;                // older than this (Apple's readTime) → not shown
const WORD = { rain: 'Rain', precipitation: 'Rain', snow: 'Snow', sleet: 'Sleet', hail: 'Hail', mixed: 'Wintry mix' };
const fin = Number.isFinite;
const clockFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const clock0 = t => clockFmt.format(new Date(t));

/** Wet periods from the minutes, only for an answer without Apple's own summary (never seen so far). */
function periodsFromMinutes(minutes) {
  const out = [];
  for (const m of minutes) {
    const wet = m.mm >= 0.1 && (m.chance ?? 1) >= 0.4, last = out.at(-1);
    if (last && last.wet === wet) { last.end = m.t + MIN; last.mm = Math.max(last.mm, m.mm ?? 0); continue; }
    if (last) last.end = m.t;
    out.push({ start: m.t, end: m.t + MIN, kind: wet ? 'precipitation' : 'clear', wet, chance: wet ? m.chance : null, mm: m.mm ?? 0 });
  }
  if (out.length) out.at(-1).end = null;
  return out;
}

/** The server's answer → { t0, end, minutes: [{ t, chance, mm }], periods: [{ start, end, kind, wet, chance, mm }], legal, logo }
 *  when it can be shown at `now` (fresh, starting by now and covering at least the next 30 minutes), else null. */
export function usableNextHour(d, now) {
  if (!d || !d.available || !Array.isArray(d.minutes) || !d.minutes.length) return null;
  const t0 = Date.parse(d.start), read = Date.parse(d.readTime);
  if (!fin(t0) || (fin(read) && now - read > MAX_AGE)) return null;
  const minutes = d.minutes.filter(m => Array.isArray(m) && fin(m[0])).map(([k, c, i]) => ({ t: t0 + k * MIN, chance: fin(c) ? c : null, mm: fin(i) ? i : null }));
  if (!minutes.length || minutes[0].t > now + 2 * MIN || minutes.at(-1).t < now + 30 * MIN) return null;
  const periods = (Array.isArray(d.summary) ? d.summary : []).map(p => {
    const start = Date.parse(p.start), end = p.end ? Date.parse(p.end) : null, kind = String(p.condition || 'clear');
    return { start, end: fin(end) ? end : null, kind, wet: kind !== 'clear', chance: fin(p.chance) ? p.chance : null, mm: fin(p.intensity) ? p.intensity : 0 };
  }).filter(p => fin(p.start)).sort((a, b) => a.start - b.start);
  return { t0, end: minutes.at(-1).t + MIN, minutes, periods: periods.length ? periods : periodsFromMinutes(minutes), legal: d.legal || null, logo: d.logo || null };
}

export const intensityWord = mm => (mm >= HEAVY_MM ? 'Heavy' : mm >= LIGHT_MM ? 'Moderate' : 'Light');

/** The answer in words. Second lines stay near 30 characters (one line beside the ring at iPhone width) and
 *  lead with the time, so a narrower screen cuts the intensity word, not the time: { kind: 'dry' | 'starting' | 'stopping' | 'continuing', head, sub, at }. For 'dry' the
 *  sub is left to the caller (the NWS hourly outlook for later). Minutes are Apple's, rounded, from `now`. */
export function nextHourText(nh, now, { tempF = null, clock = clock0 } = {}) {
  const horizon = Math.min(nh.end, now + 60 * MIN), cold = fin(tempF) && tempF <= 34;
  const word = p => (p.kind === 'precipitation' && cold ? 'Precipitation' : WORD[p.kind] || 'Rain');
  const inMin = t => Math.max(1, Math.round((t - now) / MIN));
  const at = t => nh.minutes.find(m => m.t <= t && t < m.t + MIN) || null;
  const peak = (a, b) => nh.minutes.filter(m => m.t + MIN > a && m.t < b).reduce((x, m) => ((m.mm ?? -1) > (x?.mm ?? -1) ? m : x), null);
  const cur = nh.periods.find(p => p.start <= now + 30e3 && (p.end == null || p.end > now));
  if (cur?.wet) {
    const w = word(cur), lw = w.toLowerCase(), m = at(now), mmNow = m?.mm > 0 ? m.mm : cur.mm, nowWord = intensityWord(mmNow);
    if (cur.end != null && cur.end < horizon) {
      const again = nh.periods.find(p => p.wet && p.start >= cur.end && p.start < horizon);
      return { kind: 'stopping', head: `${w} stopping in ${inMin(cur.end)}\u00a0min`, sub: again ? `Again about ${clock(again.start)} · ${nowWord.toLowerCase()}` : `${nowWord} ${lw} now`, at: cur.end };
    }
    const top = peak(now, horizon), more = top && top.mm > mmNow && intensityWord(top.mm) !== nowWord;
    return { kind: 'continuing', head: `${w} for the next hour`, sub: more ? `${intensityWord(top.mm)} about ${clock(top.t)} · ${nowWord.toLowerCase()} now` : `${nowWord} ${lw} now`, at: null };
  }
  const next = nh.periods.find(p => p.wet && p.start > now && p.start < horizon);
  if (next) {
    const w = word(next), n = inMin(next.start), top = peak(next.start, next.end ?? horizon), sure = next.chance == null || next.chance >= 0.5;
    const ends = next.end != null && next.end < horizon;
    return { kind: 'starting', head: `${w} ${sure ? 'starting' : 'possible'} in ${n}\u00a0min`, sub: ends ? `Until about ${clock(next.end)} · ${intensityWord(top?.mm ?? next.mm).toLowerCase()}` : `${intensityWord(top?.mm ?? next.mm)} ${w.toLowerCase()}`, at: next.start };
  }
  return { kind: 'dry', head: cold ? 'No rain or snow for the next hour' : 'No rain for the next hour', sub: '', at: null };
}

/** Bar height for an intensity, as a share of the chart: light up to a third, moderate to two thirds, heavy above. */
export function barShare(mm) {
  if (!fin(mm) || mm < 0.05) return 0;
  if (mm < LIGHT_MM) return 0.06 + 0.27 * (mm / LIGHT_MM);
  if (mm < HEAVY_MM) return 0.33 + 0.33 * ((mm - LIGHT_MM) / (HEAVY_MM - LIGHT_MM));
  return Math.min(1, 0.66 + 0.34 * Math.min(1, (mm - HEAVY_MM) / 12.4));
}

/** The next `n` minutes from the start of this one: [{ t, chance, mm }] (null where Apple gave none). */
export function minuteBars(nh, now, n = 60) {
  const from = Math.floor(now / MIN) * MIN, by = new Map(nh.minutes.map(m => [Math.round(m.t / MIN), m]));
  return Array.from({ length: n }, (_, i) => { const t = from + i * MIN, m = by.get(Math.round(t / MIN)); return { t, chance: m?.chance ?? null, mm: m?.mm ?? null }; });
}
