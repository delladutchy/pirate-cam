// NOAA data access, normalised. Each loader resolves to data or null — one
// failing source never blocks the others.
import { parseStationObs, parseAlerts } from '../engine/wxnow.js';
import { getJSON } from './http.js';
import { wxCode } from '../engine/weather.js';
import { stationNow } from '../engine/waterlevel.js';

const COOPS = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?application=pirate_view&format=json&units=english&time_zone=gmt';
const KN_TO_MPH = 1.15078, KMH_TO_MPH = 0.621371;
const MIN = 60e3, HOUR = 3600e3;

const ymd = d => d.toISOString().slice(0, 10).replaceAll('-', '');
const coopsTime = s => new Date(s.replace(' ', 'T') + ':00Z'); // time_zone=gmt
const fresh = (t, maxAgeMs) => t && Date.now() - t.getTime() < maxAgeMs;

/** NOAA CO-OPS tide high/low predictions, yesterday → +8 days (curve needs the events either side). */
export async function tideEvents(station) {
  const begin = new Date(Date.now() - 864e5);
  // yesterday → +8 days: covers the 7-day timeline with the hi/lo events either side
  const url = `${COOPS}&product=predictions&interval=hilo&datum=MLLW&station=${station}&begin_date=${ymd(begin)}&range=216`;
  // browser only (see http.js): yesterday's copy is shown while today's is fetched, and in a NOAA outage
  // the newest copy from the last week is used — predictions are fixed astronomy, valid for the times they cover
  const data = await getJSON(url, { ttlMs: 6 * HOUR, swrMs: 24 * HOUR, fallbackMs: 7 * 24 * HOUR, fallbackKey: `tidehilo:${station}` });
  return (data.predictions || []).map(p => ({ t: coopsTime(p.t), v: parseFloat(p.v), type: p.type }));
}

/** NOAA CO-OPS 6-minute tide predictions over the same span, for drawing the real predicted curve
 *  (unequal highs and lows, asymmetric rise and fall). Only harmonic stations publish them;
 *  subordinate stations (e.g. Rehoboth Beach) answer with an error, remembered for a week so the
 *  request isn't repeated. Stored compactly: start time, step, heights. Null when unavailable. */
export async function tideSeries(station) {
  const none = `pv:tide6:none:${station}`;
  try { if (Date.now() - (+localStorage.getItem(none) || 0) < 7 * 864e5) return null; } catch {}
  const begin = new Date(Date.now() - 864e5);
  const url = `${COOPS}&product=predictions&interval=6&datum=MLLW&station=${station}&begin_date=${ymd(begin)}&range=216`;
  try {
    return await getJSON(url, { ttlMs: 6 * HOUR, swrMs: 24 * HOUR, transform: j => {
      const p = j.predictions || [];
      if (p.length < 2) return null;
      const t0 = coopsTime(p[0].t).getTime(), step = coopsTime(p[1].t).getTime() - t0;
      const v = p.map(x => Math.round(parseFloat(x.v) * 1000) / 1000);
      if (!(step > 0) || coopsTime(p.at(-1).t).getTime() !== t0 + step * (p.length - 1) || v.some(x => !Number.isFinite(x))) return null; // not an even series
      return { t0, step, v };
    } });
  } catch (e) {
    if (e && e.message === 'source error') try { localStorage.setItem(none, String(Date.now())); } catch {}
    return null;
  }
}

async function coopsLatest(station, product) {
  const data = await getJSON(`${COOPS}&product=${product}&date=latest&station=${station}`, { ttlMs: 6 * MIN });
  const row = data.data && data.data[0];
  if (!row) return null;
  const t = coopsTime(row.t);
  return fresh(t, 90 * MIN) ? { row, t } : null; // stale observations are treated as unavailable
}

export async function observedWind(station) {
  const r = await coopsLatest(station, 'wind');
  if (!r || !Number.isFinite(parseFloat(r.row.s))) return null;
  const g = parseFloat(r.row.g);
  return { mph: parseFloat(r.row.s) * KN_TO_MPH, fromDeg: parseFloat(r.row.d), gustMph: Number.isFinite(g) ? g * KN_TO_MPH : null, t: r.t, source: 'obs' };
}

export async function observedTemp(station, product) {
  const r = await coopsLatest(station, product);
  const v = r && parseFloat(r.row.v);
  return Number.isFinite(v) ? { f: v, t: r.t, source: 'obs' } : null;
}

/** Nearshore wave buoy via our serverless function (NDBC has no CORS). */
export async function buoy(station) {
  const d = await getJSON(`/api/buoy?station=${station}`, { ttlMs: 10 * MIN });
  return { ...d, observedAt: d.observedAt ? new Date(d.observedAt) : null, waterObservedAt: d.waterObservedAt ? new Date(d.waterObservedAt) : null };
}

/** The buoy's last `days` days of wave records (storm memory): [[t ms, Hs m, DPD, APD, MWD]]. */
export async function buoyHistory(station, days = 14) {
  const d = await getJSON(`/api/buoy?station=${station}&history=${days}`, { ttlMs: 30 * MIN });
  if (!d || !Number.isFinite(d.t0) || !Array.isArray(d.rows)) return null;
  return d.rows.map(([m, ...r]) => [d.t0 + m * MIN, ...r]);
}

/** The newest raw directional spectrum + 72 h of water temperature (api/buoy.js detail mode). Display
 *  only (the Ocean Metrics panel fetches it on demand); never part of conditions or ratings. */
export async function buoyDetail(station) {
  const d = await getJSON(`/api/buoy?station=${station}&detail=1`, { ttlMs: 30 * MIN });
  return d && Array.isArray(d.bands) && d.bands.length ? d : null;
}

/** The buoy's partitioned directional spectra, newest first (api/buoy.js spectra mode). */
export async function buoySpectra(station, hours = 12) {
  const d = await getJSON(`/api/buoy?station=${station}&spectra=${hours}`, { ttlMs: 30 * MIN });
  return d && Array.isArray(d.records) && d.records.length ? d.records : null;
}

/** Regional water-level anomaly at an observing station: latest observed − predicted (ft, MLLW).
 *  Both are NOAA CO-OPS 6-minute values for the same time; null when either is missing or stale. */
export async function waterAnomaly(station) {
  // 7 h: a gauge that stops reporting is still usable for a few hours (engine/waterlevel.js, maxAgeMin)
  const [obs, pred] = await Promise.all([
    getJSON(`${COOPS}&product=water_level&datum=MLLW&range=7&station=${station}`, { ttlMs: 6 * MIN }),
    getJSON(`${COOPS}&product=predictions&datum=MLLW&range=7&station=${station}`, { ttlMs: 60 * MIN }),
  ]);
  return anomalyFrom(obs && obs.data, pred && pred.predictions, Date.now(), 7 * 60 * MIN);
}
/** maxAgeMs: newest matched pair older than this → null (90 min: the original rule). */
export function anomalyFrom(obsRows, predRows, now = Date.now(), maxAgeMs = 90 * MIN) {
  if (!Array.isArray(obsRows) || !Array.isArray(predRows)) return null;
  const P = new Map(predRows.map(p => [p.t, parseFloat(p.v)]));
  const pairs = [];
  for (const o of obsRows) {
    const v = parseFloat(o.v), p = P.get(o.t);
    if (Number.isFinite(v) && Number.isFinite(p)) pairs.push({ t: coopsTime(o.t).getTime(), r: v - p, v, p });
  }
  if (!pairs.length) return null;
  pairs.sort((a, b) => a.t - b.t);
  const last = pairs.at(-1), t = new Date(last.t);
  if (!(now - last.t < maxAgeMs)) return null;
  // residualFt: the newest matched value (the original rule); medianFt / n: the median of the newest
  // 30 min (engine/waterlevel.js), robust to a single noisy 6-min reading
  const m = stationNow(pairs);
  return { t, residualFt: +(last.v - last.p).toFixed(2), observedFt: last.v, predictedFt: last.p, medianFt: m.residualFt, n: m.n };
}

/** NOAA CO-OPS station air pressure (hPa), 6-min, the last 7 hours, oldest first: [[ms, hPa], …] or null.
 *  Supporting evidence for the window-stability layer only (engine/pressure.js); never scored. */
export async function airPressure(station) {
  return getJSON(`${COOPS}&product=air_pressure&range=7&station=${station}`, { ttlMs: 6 * MIN, transform: j => {
    const rows = (j.data || []).map(d => [coopsTime(d.t).getTime(), parseFloat(d.v)]).filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v) && v > 900 && v < 1100);
    return rows.length ? rows : null;
  } });
}

// ---- NWS gridpoint forecast ----

function parseDuration(iso) { // PT1H, P1DT6H
  const m = /P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(iso) || [];
  return ((+m[1] || 0) * 24 + (+m[2] || 0)) * HOUR + (+m[3] || 0) * MIN;
}

export function series(prop, conv = v => v) {
  if (!prop || !Array.isArray(prop.values)) return [];
  return prop.values.filter(x => x.value != null).map(x => {
    const [start, dur] = x.validTime.split('/');
    const s = new Date(start).getTime();
    return { s, e: s + parseDuration(dur), v: conv(x.value) };
  });
}

/**
 * NWS marks hours with no wave forecast as one 0 m value stretched over days (e.g. a single
 * "0" for P4DT19H at the end of the grid). That is a placeholder, not flat water, so a zero
 * lasting a day or more is dropped and those hours read as "Not available". Genuine calm
 * forecasts (or zero values over normal few-hour blocks) are kept.
 */
export const WAVE_PLACEHOLDER_MS = 24 * 3600e3;
export function dropWavePlaceholders(ser) {
  return dropIsolatedWaveZeros((ser || []).filter(r => !(Math.abs(r.v) < 0.05 && r.e - r.s >= WAVE_PLACEHOLDER_MS)));
}

/**
 * NWS gives wave height in whole feet. Near the inlet a cell's forecast can dip to "0" for an
 * hour or a few (e.g. 2 ft · 0 for 4 h · 2 ft) — a rounding artifact, not flat water. A zero run
 * of at most WAVE_ZERO_GAP_MS that is directly preceded AND followed by non-zero values is
 * therefore treated as MISSING: those hours read "Not available" and are scored without waves
 * (low confidence). Nothing is interpolated and no other source fills the gap. Zeros at the
 * start or end of the series, or lasting longer, stay as forecast (a sustained calm is possible).
 */
export const WAVE_ZERO_GAP_MS = 6 * 3600e3;
export function dropIsolatedWaveZeros(ser) {
  const zero = r => Math.abs(r.v) < 0.05;
  const out = [];
  for (let i = 0; i < ser.length;) {
    if (!zero(ser[i])) { out.push(ser[i++]); continue; }
    let j = i; while (j + 1 < ser.length && zero(ser[j + 1]) && ser[j + 1].s === ser[j].e) j++;
    const prev = ser[i - 1], next = ser[j + 1];
    const isolated = prev && next && !zero(prev) && !zero(next) && prev.e === ser[i].s && next.s === ser[j].e
      && ser[j].e - ser[i].s <= WAVE_ZERO_GAP_MS;
    if (!isolated) for (let k = i; k <= j; k++) out.push(ser[k]);
    i = j + 1;
  }
  return out;
}

// Version of the cached forecast shape below. Bump it whenever `transform` keeps different
// fields, so copies cached by an older deploy are refetched instead of read with fields missing.
// 2 = adds sky cover + weather type (weather row).
export const FORECAST_CACHE_VERSION = 2;

const pick = (ser, t) => { const x = ser.find(r => t >= r.s && t < r.e); return x ? x.v : null; };

export async function nwsForecast(lat, lon) {
  const pt = await getJSON(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, { ttlMs: 7 * 24 * HOUR, swrMs: 30 * 24 * HOUR, fallbackMs: 30 * 24 * HOUR });
  const gridUrl = pt.properties && pt.properties.forecastGridData;
  if (!gridUrl) throw new Error('no grid');
  // Keep only the fields we use so the cached copy stays small.
  const g = await getJSON(gridUrl, {
    ttlMs: 20 * MIN, version: FORECAST_CACHE_VERSION,
    // browser only (see http.js): an older copy (≤ 6 h) is drawn at once and replaced when the refresh lands;
    // if NWS is unreachable the last copy (≤ 12 h) is used and the page says so
    swrMs: 6 * HOUR, fallbackMs: 12 * HOUR,
    transform: j => {
      const P = j.properties;
      return {
        updated: P.updateTime,
        windMph: series(P.windSpeed, v => Math.max(0, v * KMH_TO_MPH)),
        gustMph: series(P.windGust, v => Math.max(0, v * KMH_TO_MPH)),
        windFromDeg: series(P.windDirection),
        pop: series(P.probabilityOfPrecipitation),
        thunder: series(P.probabilityOfThunder),
        tempF: series(P.temperature, c => c * 9 / 5 + 32),
        waveFt: series(P.waveHeight, m => m * 3.28084),
        // weather row: sky cover % and the coded weather type (same response, no extra request)
        sky: series(P.skyCover),
        wx: series(P.weather, wxCode),
        // Weather section (same response): NWS "feels like" (apparent temperature, hourly) and rain
        // amounts (6-hour blocks, mm → in). Copies cached before these were kept lack them: shown as
        // missing until the next refresh, so no cache version bump (no slower first launch).
        feelsF: series(P.apparentTemperature, c => c * 9 / 5 + 32),
        rainIn: series(P.quantitativePrecipitation, mm => Math.max(0, mm / 25.4)),
      };
    },
  });
  const waveFt = dropWavePlaceholders(g.waveFt); // also cleans copies cached before this fix
  return {
    updated: g.updated ? new Date(g.updated) : null,
    office: pt.properties?.gridId || null,          // the NWS office that issues this grid (PHI, AKQ)
    rain: g.rainIn || null,                         // [{ s, e, v (inches over s → e) }]
    at(t) {
      const ms = t.getTime();
      return {
        windMph: pick(g.windMph, ms), gustMph: pick(g.gustMph, ms), windFromDeg: pick(g.windFromDeg, ms),
        pop: pick(g.pop, ms), thunder: pick(g.thunder, ms), tempF: pick(g.tempF, ms), waveFt: pick(waveFt, ms),
        sky: g.sky ? pick(g.sky, ms) : null, wx: g.wx ? pick(g.wx, ms) : null,
        feelsF: g.feelsF ? pick(g.feelsF, ms) : null,
      };
    },
  };
}

// ---- Weather section only: fetched when that section comes near the screen, never at launch ----

/** The latest report of an NWS observing station (an airport ASOS: sky, dew point, visibility).
 *  The caller judges its age; nothing is stored beyond this visit. */
export async function nwsStationLatest(id) {
  return getJSON(`https://api.weather.gov/stations/${id}/observations/latest`, { ttlMs: 5 * MIN, persist: false, transform: parseStationObs });
}

/** Active NWS alerts (warnings, advisories, statements) for a point. */
export async function nwsAlerts(lat, lon) {
  return getJSON(`https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`, { ttlMs: 5 * MIN, persist: false, transform: parseAlerts });
}
