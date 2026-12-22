// Weather detail for one beach, built from its own forecast timeline: the NWS gridpoint forecast the
// page already loads for the beach (temperature, rain and thunder chance, sky cover, weather type, wind
// and gusts) and, for Now, the live readings the page shows. Nothing is fetched and nothing is
// estimated: a value the forecast doesn't give stays null. Pure.
import { conditionText, skyText, likelyWeather, nightWords } from './weather.js';

const HOUR = 3600e3;
const fin = Number.isFinite;
const num = v => (fin(v) ? v : null);
const dayKey = t => new Date(t).toLocaleDateString('en-US', { timeZone: 'America/New_York' });

function hourRow(s, now) {
  const night = s.daylight === false, w = s.wind || null;
  const c = conditionText(s.sky, s.wx), cond = night ? nightWords(c) : c; // after dark: "Mostly clear"
  return {
    t: s.t, now, night, cond, sky: num(s.sky), wx: s.wx || '',
    tempF: num(s.airF), pop: num(s.pop), thunder: num(s.thunder),
    windMph: w ? num(w.mph) : null, windFromDeg: w ? num(w.fromDeg) : null, gustMph: w ? num(w.gustMph) : null,
  };
}
const hasAny = r => !!r.cond || r.tempF != null || r.pop != null || r.windMph != null;

/** Hour by hour in [from, to) (ms): the live Now sample first when it falls inside, then every
 *  whole-hour forecast step. Hours without any weather value are left out. */
export function hourlyWeather(timeline, from = -Infinity, to = Infinity) {
  const out = [];
  (timeline || []).forEach((s, i) => {
    const ms = +s.t;
    if (!(ms >= from && ms < to) || (i > 0 && ms % HOUR)) return;
    const r = hourRow(s, i === 0);
    if (hasAny(r)) out.push(r);
  });
  return out;
}

const maxBy = (rows, k) => rows.reduce((b, r) => (r[k] != null && (!b || r[k] > b[k]) ? r : b), null);

/** Day by day (Delaware calendar days) over the whole forecast: high and low, the day's weather (the
 *  most significant likely type in daylight, else the sky by its mean daylight cover), the highest
 *  rain and thunder chance and when, the wind range with the direction at its strongest, and the
 *  strongest gust and when. Today covers what is left of it (`today: true`). */
export function dailyWeather(timeline) {
  const days = [];
  for (const h of hourlyWeather(timeline)) {
    const k = dayKey(h.t);
    if (!days.length || days.at(-1).key !== k) days.push({ key: k, hours: [] });
    days.at(-1).hours.push(h);
  }
  return days.map(({ key, hours: hs }) => {
    const temps = hs.map(h => h.tempF).filter(fin);
    const light = hs.filter(h => !h.night), pool = light.length ? light : hs, night = !light.length; // e.g. the rest of today after dark
    const skies = pool.map(h => h.sky).filter(fin);
    const wind = hs.filter(h => h.windMph != null);
    const top = maxBy(wind, 'windMph'), pop = maxBy(hs, 'pop'), th = maxBy(hs, 'thunder'), gust = maxBy(hs, 'gustMph');
    return {
      key, t: hs[0].t, today: hs[0].now, hours: hs.length,
      hiF: temps.length ? Math.max(...temps) : null, loF: temps.length ? Math.min(...temps) : null,
      cond: (c => (night ? nightWords(c) : c))(likelyWeather(pool.map(h => h.wx)) || skyText(skies.length ? skies.reduce((a, b) => a + b, 0) / skies.length : NaN)), night,
      pop: pop ? { v: pop.pop, t: pop.t } : null,
      thunder: th ? th.thunder : null,
      windMin: wind.length ? Math.min(...wind.map(h => h.windMph)) : null, windMax: top ? top.windMph : null,
      windFromDeg: top ? top.windFromDeg : null,
      gust: gust ? { v: gust.gustMph, t: gust.t } : null,
    };
  });
}
