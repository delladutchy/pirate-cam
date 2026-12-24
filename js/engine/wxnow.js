// The Weather section's model for one beach: what is OBSERVED (with its station and time) and what is
// FORECAST, kept apart so a forecast is never shown as a station reading. Pure (no fetching).
//
// Sources, nearest to the beach first:
//  · the NOAA tide station at the shore (Lewes / Ocean City Inlet, every 6 min): air temperature, wind,
//    gusts, pressure — loaded with the page (data/noaa.js; a reading over 90 min old arrives as missing);
//  · the wave buoy or the shore station: water temperature (loaded with the page);
//  · the nearest NWS airport station (config/wxstations.js): sky, dew point, visibility — fetched when the
//    Weather section comes near the screen; it is inland or by the bays, so it is named with its distance
//    and its temperature is never used as the beach's;
//  · the NWS gridpoint forecast for the beach (loaded with the page): everything labelled "forecast";
//  · NWS active alerts for the beach's point (fetched with the airport station).
import { conditionText, nightWords } from './weather.js';
import { WX_STATIONS } from '../config/wxstations.js';

const MIN = 60e3, HOUR = 3600e3;
const fin = Number.isFinite;
const C2F = c => c * 9 / 5 + 32;
const dayKey = t => new Date(t).toLocaleDateString('en-US', { timeZone: 'America/New_York' });

/** Minutes after which a reading is shown as old (it still shows, with its age). */
export const OLD_MIN = { shore: 30, water: 90, station: 90 };
/** Minutes after which an airport report is not shown at all. */
export const STATION_MAX_MIN = 180;

// ---------- parsing (api.weather.gov) ----------
const unit = o => String(o?.unitCode || '').split(':').pop();
/** A quality-controlled value: NWS marks rejected values 'X' and missing ones null. */
const qv = o => (o && o.value != null && fin(o.value) && o.qualityControl !== 'X' ? o.value : null);
const tempOf = o => { const v = qv(o); return v == null ? null : unit(o) === 'degF' ? v : C2F(v); };
const speedOf = o => { const v = qv(o); if (v == null) return null; const u = unit(o); return u === 'm_s-1' ? v * 2.236936 : u === 'km_h-1' ? v / 1.609344 : u === 'kn' ? v * 1.150779 : null; };

/** /stations/{id}/observations/latest → { id, t, text, tempF, dewF, windMph, windFromDeg, gustMph, visMi } */
export function parseStationObs(json) {
  const P = json?.properties;
  const t = P?.timestamp ? new Date(P.timestamp) : null;
  if (!P || !t || !fin(+t)) return null;
  const vis = qv(P.visibility);
  return {
    id: P.stationId || String(P.station || '').split('/').pop() || null, t,
    text: String(P.textDescription || '').trim() || null,
    tempF: tempOf(P.temperature), dewF: tempOf(P.dewpoint),
    windMph: speedOf(P.windSpeed), windFromDeg: qv(P.windDirection), gustMph: speedOf(P.windGust),
    visMi: vis == null ? null : vis / 1609.344,
  };
}

const SEV = ['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown'];
const when = v => { const d = v ? new Date(v) : null; return d && fin(+d) ? d : null; };
/** /alerts/active?point= → [{ id, event, headline, severity, onset, ends, sender, description, instruction }],
 *  most severe first. Cancellations and tests are left out. */
export function parseAlerts(json) {
  const F = json?.features;
  if (!Array.isArray(F)) return null;
  return F.map(f => f?.properties).filter(p => p && p.event && p.status === 'Actual' && p.messageType !== 'Cancel')
    .map(p => ({
      id: p.id || p.event, event: p.event, headline: p.headline || '', severity: SEV.includes(p.severity) ? p.severity : 'Unknown',
      onset: when(p.onset || p.effective), ends: when(p.ends || p.expires), sender: p.senderName || '',
      description: String(p.description || '').trim(), instruction: String(p.instruction || '').trim(),
    }))
    .sort((a, b) => SEV.indexOf(a.severity) - SEV.indexOf(b.severity) || (+a.onset || 0) - (+b.onset || 0));
}

/** The short version of an NWS alert for the first thing anyone reads: the hazard (its "* WHAT..." part,
 *  else its first sentence) and its timing (its "* WHEN..." part), in the NWS's own words, as plain text.
 *  Where one message covers two alerts ("For the Gale Warning, …"), only this alert's sentence is kept.
 *  The full official text is still shown, one tap further. → { hazard, when } ('' when the text has none). */
export function alertBrief(a) {
  const d = String(a?.description || '').replace(/\r/g, '');
  const part = k => { const m = new RegExp(`(?:^|\\n)\\s*\\*\\s*${k}\\.\\.\\.([\\s\\S]*?)(?=\\n\\s*\\n|\\n\\s*\\*|$)`).exec(d); return m ? m[1].replace(/\s+/g, ' ').trim() : ''; };
  const ev = String(a?.event || '').toLowerCase();
  const own = txt => {   // "For the Small Craft Advisory, … For the Gale Warning, …" → this alert's sentence
    const parts = txt.split(/(?<=\.)\s+(?=For the )/);
    if (parts.length < 2 || !ev) return txt;
    const mine = parts.find(x => x.toLowerCase().startsWith(`for the ${ev},`));
    if (!mine) return txt;
    const r = mine.slice(`for the ${ev},`.length).trim();
    return r.charAt(0).toUpperCase() + r.slice(1);
  };
  const short = (txt, n = 200) => (txt.length <= n ? txt : `${txt.slice(0, txt.lastIndexOf(' ', n - 1)).replace(/[,;:]$/, '')}…`);
  let hazard = own(part('WHAT'));
  if (!hazard) {   // no WHAT part (statements, some warnings): the first sentence after any "...HEADLINE..." line
    const body = d.replace(/^\s*\.\.\.[^\n]*\.\.\.\s*/m, '').replace(/^\s*\*\s*[A-Z ]+\.\.\./gm, '').replace(/\s+/g, ' ').trim();
    hazard = (/^(.+?[.!])(\s|$)/.exec(body)?.[1] || body || String(a?.headline || '')).trim();
  }
  return { hazard: short(hazard), when: short(own(part('WHEN')), 160) };
}

// ---------- stations ----------
const R = 6371, D2R = Math.PI / 180;
const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** The nearest NWS airport station to a point, with its distance (km) and direction from the point. */
export function nearestStation(lat, lon, list = WX_STATIONS) {
  let best = null;
  for (const s of list) {
    const p1 = lat * D2R, p2 = s.lat * D2R, dl = (s.lon - lon) * D2R;
    const km = 2 * R * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2));
    const brg = (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / D2R + 360) % 360;
    if (!best || km < best.km) best = { ...s, km: Math.round(km), dir: POINTS[Math.round(brg / 45) % 8] };
  }
  return best;
}

// ---------- derived ----------
/** NWS wind chill (°F): only defined at 50 °F or below with wind over 3 mph. */
export function windChillF(tF, mph) {
  if (!fin(tF) || !fin(mph) || tF > 50 || mph <= 3) return null;
  const v = mph ** 0.16;
  return 35.74 + 0.6215 * tF - 35.75 * v + 0.4275 * tF * v;
}

/** Today's sun times, or tomorrow's once today's sunset has passed. daylight: [{ sunrise, sunset }]. */
export function sunTimes(daylight, now) {
  const list = (daylight || []).filter(r => r && r.sunrise && r.sunset).sort((a, b) => a.sunrise - b.sunrise);
  const today = list.find(r => dayKey(r.sunrise) === dayKey(now));
  const pick = today && +now <= +today.sunset ? today : list.find(r => +r.sunset > +now);
  return pick ? { rise: pick.sunrise, set: pick.sunset, tomorrow: dayKey(pick.sunrise) !== dayKey(now) } : null;
}

const age = (t, now) => (t && fin(+new Date(t)) ? Math.max(0, Math.round((+now - +new Date(t)) / MIN)) : null);
const obsRec = (o, limit, now) => { const a = age(o.t, now); return { ...o, kind: 'obs', ageMin: a, old: a != null && a > limit }; };

/**
 * cond: the beach's conditions (engine/conditions.js). station: parseStationObs() of the nearest airport
 * station, or null. stationInfo: nearestStation(). → every reading with kind 'obs' (+ where, t, ageMin,
 * old), 'fcst' (NWS forecast for this hour) or 'calc' (worked out from observed values), or null.
 */
export function weatherNow(cond, { station = null, stationInfo = null, now = cond?.now } = {}) {
  const c = cond?.current || {}, src = cond?.spot?.sources || {};
  const g = cond?.gridAt ? cond.gridAt(now) || {} : {};
  const shore = src.obsName ? `${src.obsName} (NOAA)` : 'NOAA shore station';
  const fc = (o) => ({ ...o, kind: 'fcst', where: 'NWS forecast' });

  // temperature: the shore station's reading; without one, this hour's forecast — labelled as such
  const temp = c.air && c.air.source === 'obs' && fin(c.air.f) ? obsRec({ v: c.air.f, where: shore, t: c.air.t || null }, OLD_MIN.shore, now)
    : fin(g.tempF) ? fc({ v: g.tempF }) : null;
  const wind = c.wind && fin(c.wind.mph)
    ? (c.wind.source === 'obs' ? obsRec({ mph: c.wind.mph, fromDeg: fin(c.wind.fromDeg) ? c.wind.fromDeg : null, gustMph: fin(c.wind.gustMph) ? c.wind.gustMph : null, where: shore, t: c.wind.t || null }, OLD_MIN.shore, now)
      : fc({ mph: c.wind.mph, fromDeg: fin(c.wind.fromDeg) ? c.wind.fromDeg : null, gustMph: fin(c.wind.gustMph) ? c.wind.gustMph : null }))
    : null;

  // feels like: wind chill from the observed temperature and wind when both are live; otherwise the
  // NWS forecast "feels like" for this hour, shown only when it differs from the temperature
  let feels = null;
  if (temp?.kind === 'obs' && wind?.kind === 'obs') { const wc = windChillF(temp.v, wind.mph); if (wc != null && temp.v - wc >= 1) feels = { v: wc, kind: 'calc', where: 'wind chill from the shore reading' }; }
  else if (fin(g.feelsF) && fin(g.tempF) && Math.abs(g.feelsF - g.tempF) >= 2) feels = fc({ v: g.feelsF });

  // the airport report: used only when it is recent; its age shows past OLD_MIN.station
  const sa = station && station.t ? age(station.t, now) : null;
  const st = sa != null && sa <= STATION_MAX_MIN ? station : null;
  const where = stationInfo ? `${stationInfo.short} (${stationInfo.id}), ${stationInfo.km} km ${stationInfo.dir}` : (st?.id || 'NWS station');
  const fromStation = v => (v == null ? null : obsRec({ v, where, t: st.t }, OLD_MIN.station, now));

  const s0 = cond?.timeline?.[0] || {};
  const night = s0.daylight === false;
  const skyText0 = conditionText(fin(g.sky) ? g.sky : s0.sky, g.wx ?? s0.wx), skyFc = night ? nightWords(skyText0) : skyText0; // after dark: "Mostly clear"
  const sky = st?.text ? { ...fromStation(st.text), text: st.text, night } : skyFc ? { ...fc({ text: skyFc }), night } : null;

  // rain: the chance this hour and the highest in the next 24 h (forecast)
  let next = null;
  for (const x of cond?.timeline || []) {
    const ms = +x.t;
    if (ms <= +now || ms > +now + 24 * HOUR || !fin(x.pop)) continue;
    if (!next || x.pop > next.v) next = { v: x.pop, t: x.t };
  }
  const popNow = fin(g.pop) ? g.pop : fin(s0.pop) ? s0.pop : null;
  const rain = popNow != null || next ? fc({ v: popNow, thunder: fin(g.thunder) ? g.thunder : null, next }) : null;

  const P = cond?.pressure;
  const pressure = P && fin(P.hPa) && P.status !== 'missing'
    ? { ...obsRec({ v: P.hPa, trend: P.status === 'ok' ? P.trend : null, where: P.station ? `${P.station} (NOAA)` : shore, t: P.t }, OLD_MIN.shore, now), old: P.status === 'stale' || age(P.t, now) > OLD_MIN.shore }
    : null;
  const water = c.water && fin(c.water.f) ? obsRec({ v: c.water.f, where: c.water.where || shore, t: c.water.t || null }, OLD_MIN.water, now) : null;

  return {
    temp, feels, sky, wind, rain, pressure, water,
    dew: st ? fromStation(st.dewF) : null,
    vis: st ? fromStation(st.visMi) : null,
    sun: sunTimes(cond?.daylight, now),
    station: st ? { ...stationInfo, t: st.t, ageMin: sa } : null,
    stationStale: !!(station && !st),
  };
}

/** Inches of rain forecast within [from, to): each NWS block counts in proportion to its overlap. */
export function rainTotal(blocks, from, to) {
  if (!Array.isArray(blocks)) return null;
  let sum = 0, any = false;
  for (const b of blocks) {
    const a = Math.max(b.s, from), z = Math.min(b.e, to);
    if (!(z > a) || !fin(b.v) || !(b.e > b.s)) continue;
    any = true; sum += b.v * (z - a) / (b.e - b.s);
  }
  return any ? sum : null;
}
