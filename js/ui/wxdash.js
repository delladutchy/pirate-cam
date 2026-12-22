// The Weather section, right after the Tide card, for the beach being viewed (always Now, like the
// camera — the Score card's selected time doesn't move it). The page's one place for weather:
//   1. NWS alerts for the beach, when there are any;
//   2. the current temperature and conditions (with feels-like), tagged Observed / Forecast;
//   3. a plainly labelled rain outlook for the next 24 hours from the NWS *hourly* forecast — to the
//      hour ("from around 7 PM"), never a minute countdown;
//   4. on tap: Hourly, 7 days, or Readings (every reading tagged Observed with its station and time,
//      "old" past a limit, Forecast or Calculated, plus sources). One detail view at a time; a forecast
//      is never shown as a station reading.
// Launch stays light: the section draws only when it comes on screen (its space is reserved), and only
// then fetches the two things the page doesn't already have — the nearest NWS airport report and alerts.
import { weatherNow, nearestStation } from '../engine/wxnow.js';
import { hourlyWeather, dailyWeather, nextRainOutlook } from '../engine/wxdetail.js';
import { nwsStationLatest, nwsAlerts } from '../data/noaa.js';
import { NWS_OFFICES } from '../config/wxstations.js';
import { wxIcon } from './wxicons.js';
import { compass, esc, time } from './format.js';

const NY = 'America/New_York', MIN = 60e3, HOUR = 3600e3, REFETCH = 10 * MIN;
const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric' });
const dowFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'short' });
const longFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'long', month: 'short', day: 'numeric' });
const whenFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'short', hour: 'numeric', minute: '2-digit' });
const fin = Number.isFinite;
const deg = v => (fin(v) ? `${Math.round(v)}°` : '–');
const pct = v => (fin(v) ? `${Math.round(v)}%` : '–');
const hr = t => hourFmt.format(new Date(t)).replace(' AM', 'a').replace(' PM', 'p'); // 7a
const ago = m => (m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min ` : ''}ago`);
const inches = v => (v >= 0.995 ? `${v.toFixed(1)}″` : `${v.toFixed(2)}″`);
const dayKey = t => new Date(t).toLocaleDateString('en-US', { timeZone: NY });
/** "7 PM", "7 PM tomorrow", "7 PM Wed" — an hour, never minutes (the NWS grid is hourly). */
export function aroundHour(t, now) {
  const h = hourFmt.format(new Date(t));
  if (dayKey(t) === dayKey(now)) return h;
  return dayKey(t) === dayKey(+now + 24 * HOUR) ? `${h} tomorrow` : `${h} ${dowFmt.format(new Date(t))}`;
}
const TREND = { rising: '↗ rising', 'rising-rapidly': '⇈ rising fast', falling: '↘ falling', 'falling-rapidly': '⇊ falling fast', steady: '→ steady' };

/** The tag that says what a value is. */
function tag(r) {
  if (!r) return '';
  if (r.kind === 'obs') return r.old ? '<i class="wd-tag old">Old reading</i>' : '<i class="wd-tag obs">Observed</i>';
  if (r.kind === 'calc') return '<i class="wd-tag calc">Calculated</i>';
  return '<i class="wd-tag fc">Forecast</i>';
}
/** Where a value comes from, and when. */
function source(r) {
  if (!r) return '';
  const nb = x => `<span class="wd-nb">${x}</span>`;   // "10:30 PM", "50 min ago" never split across lines
  if (r.kind === 'obs') return `${esc(r.where)}${r.t ? ` · ${nb(time(new Date(r.t)))}` : ''}${r.ageMin != null && (r.old || r.ageMin >= 20) ? ` · ${nb(ago(r.ageMin))}` : ''}`;
  if (r.kind === 'calc') return esc(r.where);
  return 'NWS forecast for this hour';
}
const tile = (k, r, value, sub, cls = '') => `<div class="wd-t${cls ? ' ' + cls : ''}"><div class="wd-k"><span>${k}</span>${tag(r)}</div><div class="wd-v">${value}</div><div class="wd-s">${sub}</div></div>`;
const none = (k, why, cls = '') => `<div class="wd-t wd-na${cls ? ' ' + cls : ''}"><div class="wd-k"><span>${k}</span></div><div class="wd-v">–</div><div class="wd-s">${esc(why)}</div></div>`;

export function createWeatherDashboard(el, { fetchStation = nwsStationLatest, fetchAlerts = nwsAlerts } = {}) {
  let cond = null, failed = false, visible = false, daySel = null, view = null; // view: null (closed) | 'hours' | 'days' | 'station'
  const stn = { key: '', state: 'idle', data: null, at: 0 }, alr = { key: '', state: 'idle', data: null, at: 0 };

  // Only draw and fetch when the reader reaches Weather. Moving it higher on the page must not
  // compete with the camera's first requests or start a heavy dashboard on launch.
  if (typeof IntersectionObserver === 'function') {
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { visible = true; io.disconnect(); want(); paint(); } });
    io.observe(el);
  } else visible = true;

  function load(box, key, fn) {
    if (box.key === key && (box.state === 'loading' || Date.now() - box.at < REFETCH)) return;
    Object.assign(box, { key, state: 'loading', data: null, at: Date.now() });
    Promise.resolve().then(fn).then(d => { if (box.key !== key) return; box.state = d ? 'ok' : 'none'; box.data = d || null; paint(); },
      e => { if (box.key !== key) return; console.warn('weather section:', e?.message || e); box.state = 'error'; box.data = null; paint(); });
  }
  function want() {
    if (!visible || !cond) return;
    const sp = cond.spot, info = nearestStation(sp.lat, sp.lon);
    if (info) load(stn, `${sp.id}|${info.id}`, () => fetchStation(info.id));
    load(alr, sp.id, () => fetchAlerts(sp.lat, sp.lon));
  }

  function render(c, { error = false } = {}) {
    if (c?.spot?.id !== cond?.spot?.id) daySel = null;
    cond = c || null; failed = !c && error;
    want(); paint();
  }

  const TABS = [['hours', 'Hourly'], ['days', '7 days'], ['station', 'Readings']];
  function paint() {
    if (!visible) return;
    if (!cond) {
      el.innerHTML = `<section class="wd-glance wd-glance-wait" aria-label="Weather"><header class="wd-gh"><h3>Weather</h3></header>`
        + `<div class="wd-glance-now"><p class="wd-wait">${failed ? 'Weather temporarily unavailable' : '<span class="ps-load" role="status" aria-label="Loading weather"></span>'}</p></div>`
        + `<p class="wd-glance-source"></p><div class="wd-rain"></div>${tabsHTML(true)}</section>`;
      return;
    }
    const sp = cond.spot, info = nearestStation(sp.lat, sp.lon);
    const station = stn.key === `${sp.id}|${info?.id}` && stn.state === 'ok' ? stn.data : null;
    const W = weatherNow(cond, { station, stationInfo: info, now: new Date() });   // reading ages as of this moment
    // a repaint (new data, the airport report or alerts arriving) keeps the hour strip's scroll and open alerts
    const keep = { x: el.querySelector('.wd-scr')?.scrollLeft || 0, hours: el.querySelector('.wd-hours h4')?.textContent, open: new Set([...el.querySelectorAll('.wd-al[open]')].map(d => d.dataset.id)) };
    el.innerHTML = glanceHTML(W)
      + `<div id="wdDetails" class="wd-details" role="region" aria-label="${view ? TABS.find(x => x[0] === view)[1] + ' weather' : 'Weather details'}"${view ? '' : ' hidden'}>${view === 'hours' ? hoursHTML() : view === 'days' ? daysHTML() : view === 'station' ? nowHTML(W, info) + footHTML(W, info) : ''}</div>`;
    const scr = el.querySelector('.wd-scr');
    if (scr && keep.x && el.querySelector('.wd-hours h4')?.textContent === keep.hours) scr.scrollLeft = keep.x;
    for (const d of el.querySelectorAll('.wd-al')) if (keep.open.has(d.dataset.id)) d.open = true;
  }
  // Hourly · 7 days · Readings: each opens its view under the card; the open one closes it again
  const tabsHTML = (off = false) => `<div class="wd-tabs" role="group" aria-label="Weather details">${TABS.map(([key, label]) => `<button type="button" data-wd-view="${key}" aria-controls="wdDetails" aria-expanded="${view === key}"${off ? ' disabled' : ''}>${label}<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg></button>`).join('')}</div>`;

  // The NWS grid is hourly: this says roughly which HOUR rain becomes possible ("from around 7 PM"),
  // never a minute — a minute-by-minute countdown would need a separate nowcast feed.
  function rainOutlook() {
    const now = +cond.now;
    const rows = hourlyWeather(cond.timeline, now, now + 24 * HOUR, { gridAt: cond.gridAt, forecastOnly: true });
    const { first, peak } = nextRainOutlook(rows);
    if (!peak) return { chance: null, head: 'Rain outlook not available', sub: 'No NWS hourly rain chances right now' };
    const p = Math.round(peak.pop);
    if (first) return { chance: peak.pop, head: `Rain possible from around ${aroundHour(first.t, now)}`, sub: p > Math.round(first.pop) ? `Chance up to ${p}% around ${aroundHour(peak.t, now)}` : `${p}% chance` };
    if (p >= 20) return { chance: peak.pop, head: 'Low chance of rain', sub: `Up to ${p}% around ${aroundHour(peak.t, now)}` };
    return { chance: peak.pop, head: 'Rain unlikely', sub: `Highest hourly chance ${p}%` };
  }

  function glanceHTML(W) {
    const t = W.temp, sky = W.sky, rain = rainOutlook();
    const chance = rain.chance == null ? 0 : Math.max(0, Math.min(100, Math.round(rain.chance)));
    const temp = t ? deg(t.v) : '–';
    return `<section class="wd-glance" aria-label="Weather now"><header class="wd-gh"><h3>Weather</h3></header>${alertsHTML()}
      <div class="wd-glance-now"><span class="wd-hi">${wxIcon(sky?.text || null, sky?.night)}</span><b class="wd-temp">${temp}</b><span class="wd-glance-sky">${esc(sky?.text || 'Sky not available')}<small>${W.feels ? `Feels like ${deg(W.feels.v)} ${W.feels.kind === 'calc' ? '(wind chill)' : '(forecast)'}` : ''}</small></span></div>
      <p class="wd-glance-source">${t ? `${tag(t)} Temperature · ${source(t)}` : 'No recent temperature reading'}</p>
      <div class="wd-rain"><h4 class="wd-rk">Rain · next 24 hours</h4>
        <div class="wd-rrow"><div class="wd-ring" role="img" aria-label="${rain.chance == null ? 'Rain chance not available' : `Highest hourly rain chance in the next 24 hours: ${chance}%`}" style="--chance:${chance}%"><b>${rain.chance == null ? '–' : chance + '%'}</b></div>`
      + `<div class="wd-rtx"><strong>${esc(rain.head)}</strong><small>${esc(rain.sub)}</small></div></div>
        <p class="wd-rsrc">NWS hourly forecast · times to the nearest hour</p></div>
      ${tabsHTML()}
    </section>`;
  }

  // ---- alerts ----
  function alertsHTML() {
    if (alr.key !== cond.spot.id || alr.state !== 'ok' || !alr.data?.length) return '';
    const now = Date.now();
    const list = alr.data.filter(a => !a.ends || +a.ends > now);
    if (!list.length) return '';
    return `<div class="wd-alerts">${list.map(a => {
      const until = a.ends ? `until ${whenFmt.format(a.ends)}` : '';
      const from = a.onset && +a.onset > now ? `from ${whenFmt.format(a.onset)}` : '';
      return `<details class="wd-al sev-${esc(a.severity.toLowerCase())}" data-id="${esc(a.id || a.event)}"><summary><span class="wd-al-i" aria-hidden="true">!</span><b>${esc(a.event)}</b><span class="wd-al-w">${esc([from, until].filter(Boolean).join(' '))}</span></summary>`
        + `<div class="wd-al-b">${a.headline && a.headline.trim().toLowerCase() !== a.event.trim().toLowerCase() ? `<p class="wd-al-h">${esc(a.headline)}</p>` : ''}${a.description ? `<p>${esc(a.description).replace(/\n\n+/g, '</p><p>').replace(/\n/g, ' ')}</p>` : ''}`
        + `${a.instruction ? `<p class="wd-al-x">${esc(a.instruction).replace(/\n+/g, ' ')}</p>` : ''}<p class="wd-al-s">${esc(a.sender || 'National Weather Service')}</p></div></details>`;
    }).join('')}</div>`;
  }

  // ---- now ----
  function nowHTML(W, info) {
    const stWait = stn.state === 'loading' || stn.state === 'idle';
    const stWhy = stWait ? 'Loading the airport report…' : W.stationStale ? `${info?.id || 'Airport'}: no report in the last 3 h` : `${info?.short || 'Airport station'}: not available`;
    const sky = W.sky;
    // wind is the Score card's (with the reading it scores); the next 24 h of rain is the outlook above
    const tiles = [
      W.rain ? tile('Rain', W.rain, `${pct(W.rain.v)}<small>this hour</small>`, W.rain.thunder >= 10 ? `Thunder ${pct(W.rain.thunder)} · NWS forecast` : 'NWS forecast for this hour') : none('Rain', 'Forecast not available'),
      W.pressure ? tile('Pressure', W.pressure, `${Math.round(W.pressure.v)}<small>hPa</small>${W.pressure.trend ? `<span class="wd-gu">${TREND[W.pressure.trend] || ''}</span>` : ''}`, source(W.pressure)) : none('Pressure', 'No recent reading'),
      W.water ? tile('Water', W.water, deg(W.water.v), source(W.water)) : none('Water', 'No recent reading'),
      W.dew ? tile('Dew point', W.dew, deg(W.dew.v), source(W.dew)) : none('Dew point', W.station ? `${info.id}: not reported` : stWhy),
      W.vis ? tile('Visibility', W.vis, `${W.vis.v >= 9.95 ? '10+' : W.vis.v < 1 ? W.vis.v.toFixed(1) : Math.round(W.vis.v)}<small>mi</small>`, source(W.vis)) : none('Visibility', W.station ? `${info.id}: not reported` : stWhy),
      W.sun ? tile('Sun', { kind: 'calc' }, `<span class="wd-sun">Sunrise ${time(W.sun.rise)}</span><span class="wd-sun">Sunset ${time(W.sun.set)}</span>`, W.sun.tomorrow ? 'Tomorrow · for this beach' : 'Today · for this beach', 'wd-wide') : '',
    ];
    return `<section class="wd-now" aria-label="Weather details"><div class="wd-grid">${tiles.join('')}</div><p class="wd-hs">${sky ? `${tag(sky)} Sky · ${source(sky)}` : `Sky · ${esc(stWhy)}`}</p></section>`;
  }

  // ---- hour by hour ----
  function hoursHTML() {
    const now = +cond.now, opt = { gridAt: cond.gridAt, forecastOnly: true };
    const day = daySel ? dailyWeather(cond.timeline).find(d => d.key === daySel) : null;
    if (day) {   // a day chosen in the 7-day list: its hours (today: what is left of it)
      const from = day.today ? now : +day.t;
      return stripHTML(hourlyWeather(cond.timeline, from, from + 26 * HOUR, opt).filter(r => dayKey(r.t) === day.key), day.today ? 'Rest of today' : longFmt.format(new Date(day.t)));
    }
    return stripHTML(hourlyWeather(cond.timeline, now, now + 24 * HOUR, opt), 'Next 24 hours');
  }
  function stripHTML(rows, title) {
    const cols = rows.map(r => {
      const mid = hourFmt.format(new Date(r.t)) === '12 AM';
      const label = mid ? dowFmt.format(new Date(r.t)) : hr(r.t);
      const arrow = fin(r.windFromDeg) && r.windMph >= 1 ? `<svg class="wd-ar" viewBox="0 0 12 12" aria-hidden="true" style="transform:rotate(${Math.round(r.windFromDeg + 180)}deg)"><path d="M6 1.5 9.5 10 6 8.2 2.5 10Z"/></svg>` : '';
      const words = [mid ? longFmt.format(new Date(r.t)) + ' midnight' : hourFmt.format(new Date(r.t)), r.cond || '', fin(r.tempF) ? `${Math.round(r.tempF)} degrees` : '', fin(r.feelsF) ? `feels like ${Math.round(r.feelsF)}` : '',
        fin(r.pop) ? `rain chance ${Math.round(r.pop)}%` : '', fin(r.windMph) ? (r.windMph < 1 ? 'wind calm' : `wind ${fin(r.windFromDeg) ? compass(r.windFromDeg) + ' ' : ''}${Math.round(r.windMph)} mph`) : '', fin(r.gustMph) ? `gusts ${Math.round(r.gustMph)}` : ''].filter(Boolean).join(', ');
      return `<div class="wd-col${r.night ? ' nt' : ''}${mid ? ' mid' : ''}" role="listitem" aria-label="${esc(words)}">`
        + `<span class="wd-h">${label}</span><span class="wd-i">${wxIcon(r.cond, r.night)}</span><b class="wd-tp">${deg(r.tempF)}</b>`
        + `<span class="wd-fl">${deg(r.feelsF)}</span><span class="wd-rn${r.pop >= 30 ? ' wet' : ''}">${pct(r.pop)}${r.thunder >= 10 ? '<i>⚡</i>' : ''}</span>`
        + `<span class="wd-wd">${arrow}${fin(r.windMph) ? (r.windMph < 1 ? 'Calm' : `${fin(r.windFromDeg) ? compass(r.windFromDeg) : ''} ${Math.round(r.windMph)}`) : '–'}</span><span class="wd-gs">${fin(r.gustMph) ? Math.round(r.gustMph) : '–'}</span></div>`;
    }).join('');
    const back = daySel ? '<button type="button" class="wd-back" data-wd="next24">Next 24 h</button>' : '';
    return `<section class="wd-hours" aria-label="Hourly forecast"><header class="wd-sh"><h4>${esc(title)}</h4><i class="wd-tag fc">Forecast</i>${back}</header>`
      + (rows.length ? `<div class="wd-strip"><div class="wd-lbl" aria-hidden="true"><span></span><span></span><span>Temp</span><span>Feels</span><span>Rain</span><span>Wind</span><span>Gust</span></div>`
        + `<div class="wd-scr" tabindex="0" aria-label="Hour by hour — scroll sideways"><div class="wd-cols" role="list">${cols}</div></div></div>`
        : '<p class="wd-wait">No hourly forecast for these hours.</p>')
      + '<p class="wd-note">Wind and gusts in mph · arrows point where the wind blows · Delaware time</p></section>';
  }

  // ---- 7 days ----
  function daysHTML() {
    const days = dailyWeather(cond.timeline, { rain: cond.gridInfo?.rain || null });
    if (!days.length) return '';
    const rows = days.map(d => {
      const name = d.today ? 'Today' : dowFmt.format(new Date(d.t)), on = daySel === d.key;
      const th = d.thunder >= 10, rainWhen = d.pop && d.pop.v >= 20 ? hr(d.pop.t) : '';
      const amt = fin(d.rainIn) && d.rainIn >= 0.01 ? inches(d.rainIn) : '';
      const words = [d.today ? 'Rest of today' : longFmt.format(new Date(d.t)), d.cond || '', fin(d.hiF) ? `high ${Math.round(d.hiF)}, low ${Math.round(d.loF)}` : '',
        d.pop ? `rain chance up to ${Math.round(d.pop.v)}%${rainWhen ? ' around ' + rainWhen : ''}` : '', amt ? `about ${d.rainIn.toFixed(2)} inches of rain` : '', th ? `thunder up to ${Math.round(d.thunder)}%` : '',
        d.windMax != null ? `wind ${Math.round(d.windMin)} to ${Math.round(d.windMax)} mph${fin(d.windFromDeg) ? ' from ' + compass(d.windFromDeg) : ''}` : '', d.gust ? `gusts to ${Math.round(d.gust.v)}` : '', on ? 'shown hour by hour above' : 'tap for hour by hour'].filter(Boolean).join(', ');
      return `<button type="button" class="wd-d${on ? ' on' : ''}" data-day="${esc(d.key)}" aria-pressed="${on}" aria-label="${esc(words)}">`
        + `<span class="wd-dn">${name}</span><span class="wd-di">${wxIcon(d.cond, d.night)}<span class="wd-dc">${esc(d.cond || '')}</span></span>`
        + `<span class="wd-dt">${deg(d.hiF)}${d.hours > 1 && fin(d.loF) && Math.round(d.loF) !== Math.round(d.hiF) ? `<i>${deg(d.loF)}</i>` : '<i></i>'}</span>`
        + `<span class="wd-dr${d.pop && d.pop.v >= 30 ? ' wet' : ''}"><span>${d.pop ? pct(d.pop.v) : '–'}${th ? '<i>⚡</i>' : ''}</span><small>${[rainWhen, amt].filter(Boolean).join(' · ')}</small></span>`
        + `<span class="wd-dw">${d.windMax == null ? '–' : `${fin(d.windFromDeg) && d.windMax >= 1 ? compass(d.windFromDeg) + ' ' : ''}${Math.round(d.windMin) === Math.round(d.windMax) ? Math.round(d.windMax) : `${Math.round(d.windMin)}–${Math.round(d.windMax)}`}`}<small>${d.gust ? `gusts ${Math.round(d.gust.v)}` : ''}</small></span></button>`;
    }).join('');
    return `<section class="wd-days" aria-label="7-day forecast"><header class="wd-sh"><h4>7 days</h4><i class="wd-tag fc">Forecast</i></header>`
      + '<div class="wd-dh" aria-hidden="true"><span>Day</span><span>Sky</span><span>Hi <i>Lo</i></span><span>Rain</span><span>Wind <i>mph</i></span></div>'
      + `<div class="wd-dl">${rows}</div><p class="wd-note">Tap a day for its hours · rain: the day's highest chance, when, and the NWS amount · wind: lowest–highest, from the direction at its strongest</p></section>`;
  }

  // ---- sources ----
  // only the stations that supplied a value shown above (by station); when none did, say so
  function observedLine(W, info, src) {
    const by = new Map(), add = (name, f) => { if (!by.has(name)) by.set(name, []); by.get(name).push(f); };
    const shore = src.obsName || 'NOAA';
    if (W.temp?.kind === 'obs') add(shore, 'temperature');
    if (W.pressure?.kind === 'obs') add(cond.pressure?.station || shore, 'pressure');
    const air = [W.sky?.kind === 'obs' && 'sky', W.dew && 'dew point', W.vis && 'visibility'].filter(Boolean);
    const parts = [
      ...[...by].map(([name, f]) => `${esc(name)} NOAA tide station (${f.join(', ')})`),
      W.water?.kind === 'obs' && `${esc(W.water.where)} (water)`,
      info && air.length && `NWS station ${esc(info.id)}, ${esc(info.short)}, ${info.km} km ${info.dir} of the beach (${air.join(', ')} — not the beach temperature)`,
    ].filter(Boolean);
    return parts.length ? `<b>Observed</b> ${parts.join(' · ')}.` : '<b>Observed</b> no recent station readings; the values above are from the NWS forecast.';
  }

  function footHTML(W, info) {
    const gi = cond.gridInfo || {}, src = cond.spot.sources || {};
    const office = gi.office ? NWS_OFFICES[gi.office] || `NWS ${gi.office}` : 'National Weather Service';
    const al = alr.key !== cond.spot.id || alr.state === 'loading' || alr.state === 'idle' ? 'checking NWS alerts…'
      : alr.state === 'error' ? 'NWS alerts could not be checked' : alr.data?.length ? `NWS alerts · checked ${time(new Date(alr.at))}` : `no active NWS alerts · checked ${time(new Date(alr.at))}`;
    const lines = [
      `<b>Forecast</b> ${esc(office)} gridpoint forecast for this beach${gi.updated ? `, issued ${whenFmt.format(gi.updated)}` : ''}.`,
      observedLine(W, info, src),
      `<b>Alerts</b> ${al}. <b>Sun</b> calculated for this beach.`,
    ];
    return `<footer class="wd-foot">${lines.map(l => `<p>${l}</p>`).join('')}</footer>`;
  }

  el.addEventListener('click', e => {
    const tab = e.target.closest('[data-wd-view]');
    if (tab) { view = view === tab.dataset.wdView ? null : tab.dataset.wdView; paint(); el.querySelector(`[data-wd-view="${tab.dataset.wdView}"]`)?.focus({ preventScroll: true }); return; }
    const d = e.target.closest('[data-day]');
    if (d) { daySel = d.dataset.day; view = 'hours'; paint(); el.querySelector('[data-wd-view="hours"]')?.focus({ preventScroll: true }); return; }
    if (e.target.closest('[data-wd="next24"]')) { daySel = null; paint(); }
  });

  return { render, get visible() { return visible; } };
}
