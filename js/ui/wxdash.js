// The Weather section, right after the Tide card, for the beach being viewed (always Now, like the
// camera — the Score card's selected time doesn't move it). The page's one place for weather:
//   1. NWS alerts for the beach, when there are any;
//   2. the current temperature and conditions (with feels-like), tagged Observed / Forecast;
//   3. the rain outlook. When Apple Weather's next-hour forecast is configured (api/nexthour.js) and fresh,
//      it leads in minutes ("Rain starting in 12 min", "No rain for the next hour"), with the Apple Weather
//      mark and Apple's data-sources link. Otherwise — and always for the next 24 hours — it is the NWS
//      *hourly* forecast in plain words and to the hour ("Rain possible from around 7 PM"): minutes are
//      never derived from hourly chances or radar motion. Tapping it opens the next hour minute by minute
//      (when configured), the hour-by-hour chances and NOAA radar centred on the beach (js/ui/wxradar.js,
//      loaded only then), with the scan's own time;
//   4. on tap: Hourly, 7 days, or Station (every reading tagged Observed with its station and time,
//      "old" past a limit, or Calculated, plus sources). One of those at a time; a forecast is never
//      shown as a station reading.
// Launch stays light: the section draws only when it comes on screen (its space is reserved). Its small
// requests — the nearest NWS airport report, alerts and the next-hour forecast — go out a little earlier,
// once the camera is past connecting, so an alert doesn't arrive after the card is drawn and push it down.
import { weatherNow, nearestStation, rainTotal } from '../engine/wxnow.js';
import { hourlyWeather, dailyWeather, nextRainOutlook } from '../engine/wxdetail.js';
import { nwsStationLatest, nwsAlerts } from '../data/noaa.js';
import { NWS_OFFICES } from '../config/wxstations.js';
import { usableNextHour, nextHourText, minuteBars, barShare } from '../engine/nexthour.js';
import { wxIcon } from './wxicons.js';
import { compass, esc, time } from './format.js';

const NY = 'America/New_York', MIN = 60e3, HOUR = 3600e3, REFETCH = 10 * MIN, NH_TTL = 4 * MIN;
const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric' });
const h24Fmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric', hourCycle: 'h23' });
const hourOf = t => +h24Fmt.format(new Date(t)) % 24;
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
/** The plain-language rain answer from the next 24 NWS hourly chances (rows of hourlyWeather): when rain
 *  becomes possible (≥ 40 %) to the hour, never a minute. `chance` is the highest hourly chance (the ring),
 *  so the second line says when, not the number again. */
export function rainSummary(rows, now) {
  const { first, peak } = nextRainOutlook(rows);
  if (!peak) return { chance: null, head: 'Rain outlook not available', sub: 'No NWS hourly rain chances right now' };
  const at = t => aroundHour(t, now), after = (a, b) => +a.t > +b.t;
  if (first) {
    const nowish = +first.t <= +now, likely = rows.find(r => fin(r.pop) && r.pop >= 60 && +r.t >= +first.t);
    const head = nowish ? `Rain ${first.pop >= 60 ? 'likely' : 'possible'} now` : `Rain ${first.pop >= 60 ? 'likely' : 'possible'} from around ${at(first.t)}`;
    const sub = likely && after(likely, first) ? `Likely by around ${at(likely.t)}`
      : after(peak, first) ? `Highest around ${at(peak.t)}` : nowish ? 'Highest chance this hour' : 'Highest chance at that hour';
    return { chance: peak.pop, head, sub };
  }
  if (Math.round(peak.pop) >= 20) return { chance: peak.pop, head: 'Low chance of rain', sub: `Highest around ${at(peak.t)}` };
  return { chance: peak.pop, head: 'Rain unlikely', sub: `Through ${at(+rows.at(-1).t + HOUR)}` };
}
/** The NWS outlook as the second line under a next-hour answer (Apple says the next hour; this says the day). */
export function laterLine(rain) {
  if (!rain || rain.chance == null) return 'NWS hourly chances not available';
  if (rain.head === 'Rain unlikely') return 'Next 24 h: rain unlikely';
  if (rain.head === 'Low chance of rain') return `Next 24 h: low chance · ${rain.sub.charAt(0).toLowerCase()}${rain.sub.slice(1)}`;
  return `Next 24 h: ${rain.head.charAt(0).toLowerCase()}${rain.head.slice(1).replace(/ now$/, ' at times')}`;
}
/** Minute forecast fetch: the JSON body whatever the status (an error answer still says configured or not). */
async function nextHourFetch(id) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`/api/nexthour?spot=${encodeURIComponent(id)}`, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    const j = await r.json().catch(() => null);
    if (!j || typeof j.configured !== 'boolean') throw new Error(`next hour HTTP ${r.status}`);
    return j;
  } finally { clearTimeout(timer); }
}
const RADAR_ICON = '<svg class="wd-ri" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.3"/><circle cx="8" cy="8" r="3.3"/><path d="M8 8 12.5 3.5"/></svg>';
const CHEV = '<svg class="wd-cv" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';
// the radar's footprint while its code loads (same classes, so the same size: nothing moves when it lands)
const RADAR_SLOT = '<div class="wd-radar-slot"><div class="wr"><div class="wr-box"></div><div class="wr-ctl"></div><p class="wr-leg"></p></div></div>';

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

export function createWeatherDashboard(el, { fetchStation = nwsStationLatest, fetchAlerts = nwsAlerts, fetchNextHour = nextHourFetch } = {}) {
  let cond = null, failed = false, visible = false, soon = false, daySel = null, view = null; // view: null (closed) | 'hours' | 'days' | 'station'
  let spotNow = null, rainOpen = false, radar = null, radarP = null, nhOn = false, tempNow = null, ticker = 0;
  const stn = { key: '', state: 'idle', data: null, at: 0 }, alr = { key: '', state: 'idle', data: null, at: 0 };
  const nh = { key: '', state: 'idle', data: null, at: 0 };   // Apple next hour; nhOn once the server says it is configured

  // Only draw and fetch when the reader reaches Weather. Moving it higher on the page must not
  // compete with the camera's first requests or start a heavy dashboard on launch.
  if (typeof IntersectionObserver === 'function') {
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { visible = true; io.disconnect(); want(); paint(); } });
    io.observe(el);
  } else visible = true;
  // Fetch (not draw) when Weather is within a screen of view and the camera is past connecting (at most
  // 8 s): the alerts are then in hand when the card draws, instead of pushing it down a moment later.
  const cameraSettled = () => new Promise(res => {
    const t0 = Date.now(), check = () => { const s = document.getElementById('media')?.dataset.camState; if ((s && s !== 'connecting') || Date.now() - t0 > 8000) res(); else setTimeout(check, 400); };
    check();
  });
  if (typeof IntersectionObserver === 'function') {
    const near = new IntersectionObserver(es => { if (!es.some(e => e.isIntersecting)) return; near.disconnect(); cameraSettled().then(() => { soon = true; want(); }); }, { rootMargin: '0px 0px 100% 0px' });
    near.observe(el);
  }

  // A refetch of the same key keeps the copy in hand until the new one lands (the minute forecast's text
  // doesn't blink back to the hourly one every few minutes); a new key (another beach) starts empty.
  function load(box, key, fn, ttl = REFETCH) {
    if (box.key === key && (box.busy || Date.now() - box.at < ttl)) return;
    const keep = box.key === key && box.state === 'ok';
    Object.assign(box, { key, busy: true, at: Date.now() }, keep ? {} : { state: 'loading', data: null });
    const done = (state, data) => { if (box.key !== key) return; Object.assign(box, { busy: false, state, data }); if (box === nh && data?.configured) nhOn = true; paint(); };
    Promise.resolve().then(fn).then(d => done(d ? 'ok' : 'none', d || null), e => { console.warn('weather section:', e?.message || e); done('error', null); });
  }
  function want() {
    if (!(visible || soon) || !cond) return;
    const sp = cond.spot, info = nearestStation(sp.lat, sp.lon);
    if (info) load(stn, `${sp.id}|${info.id}`, () => fetchStation(info.id));
    load(alr, sp.id, () => fetchAlerts(sp.lat, sp.lon));
    load(nh, sp.id, () => fetchNextHour(sp.id), NH_TTL);
    if (!ticker && typeof setInterval === 'function') {
      ticker = setInterval(tick, 30e3);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    }
  }
  // Every 30 s while Weather is on screen: the minute answer counts down in place (no redraw of the card),
  // and a copy older than 4 min is fetched again (its arrival redraws).
  function tick() {
    if (!visible || document.hidden || !cond || !nhOn) return;
    if (Date.now() - nh.at >= NH_TTL) want();
    const btn = el.querySelector('.wd-rbtn:not(:disabled)'); if (!btn) return;
    const r = rainParts(rainRows()), set = (sel, v, html = false) => { const n = el.querySelector(sel); if (n && (html ? n.innerHTML : n.textContent) !== v) n[html ? 'innerHTML' : 'textContent'] = v; };
    set('.wd-rk', r.kicker); set('.wd-rtx strong', r.head); set('.wd-rtx small', r.sub); set('.wd-rsrc', r.src, true);
    const box = el.querySelector('.wd-nh');
    if (box && rainOpen) { const t = document.createElement('div'); t.innerHTML = r.minute; if (t.firstElementChild && box.outerHTML !== t.firstElementChild.outerHTML) box.replaceWith(t.firstElementChild); }
  }

  function render(c, { error = false, spot = null } = {}) {
    if (c?.spot?.id !== cond?.spot?.id) daySel = null;
    cond = c || null; failed = !c && error; spotNow = c?.spot || spot || spotNow;
    want(); paint();
  }

  const TABS = [['hours', 'Hourly'], ['days', '7 days'], ['station', 'Station']];
  function paint() {
    if (!visible) return;
    if (!cond) {
      el.innerHTML = `<section class="wd-glance wd-glance-wait" aria-label="Weather"><header class="wd-gh"><h3>Weather</h3></header>`
        + `<div class="wd-glance-now"><p class="wd-wait">${failed ? 'Weather temporarily unavailable' : '<span class="ps-load" role="status" aria-label="Loading weather"></span>'}</p></div>`
        + `<p class="wd-glance-source"></p>${rainHTML(null)}${tabsHTML(true)}</section>`;
      placeRadar();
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
    placeRadar();
  }
  // The radar keeps one element across repaints (its picture, scan and playback survive new data);
  // it is created — and its code fetched — the first time the rain outlook is opened.
  function placeRadar() {
    const slot = el.querySelector('.wd-radar-slot');
    if (!rainOpen || !slot || !spotNow) { radar?.hide(); return; }
    if (radar) { slot.replaceWith(radar.el); radar.show(spotNow); return; }
    (radarP ||= import('./wxradar.js').then(m => (radar = m.createRainRadar())))
      .then(() => { if (rainOpen) placeRadar(); }, e => { console.warn('radar:', e?.message || e); radarP = null; });
  }
  // Hourly · 7 days · Readings: each opens its view under the card; the open one closes it again
  const tabsHTML = (off = false) => `<div class="wd-tabs" role="group" aria-label="Weather details">${TABS.map(([key, label]) => `<button type="button" data-wd-view="${key}" aria-controls="wdDetails" aria-expanded="${view === key}"${off ? ' disabled' : ''}>${label}<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg></button>`).join('')}</div>`;

  // the next 24 forecast hours from the start of this one (this hour's chance is the first bar)
  function rainRows() {
    const from = Math.floor(+cond.now / HOUR) * HOUR;
    return hourlyWeather(cond.timeline, from, from + 25 * HOUR, { gridAt: cond.gridAt, forecastOnly: true }).slice(0, 24);
  }
  // What the rain outlook says now: Apple's next hour first when it is in hand and fresh (the NWS day as
  // the second line), else the NWS hourly answer. Used to draw the card and, every 30 s, to update its text.
  function rainParts(rows) {
    const wait = !rows, rain = wait ? null : rainSummary(rows, +cond.now), now = Date.now();
    const m = !wait && nh.key === cond.spot.id && nh.state === 'ok' ? usableNextHour(nh.data, now) : null;
    const tx = m ? nextHourText(m, now, { tempF: tempNow, clock: t => time(new Date(t)) }) : null;
    return {
      wait, rain, m, tx,
      kicker: m ? 'Rain · next hour and 24 hours' : 'Rain · next 24 hours',
      head: wait ? '' : tx ? tx.head : rain.head,
      sub: wait ? '' : tx ? (tx.kind === 'dry' ? laterLine(rain) : tx.sub) : rain.sub,
      src: m ? `<img class="wd-awl" src="${esc(m.logo?.x1 || '')}" srcset="${esc(m.logo?.x2 || '')} 2x, ${esc(m.logo?.x3 || '')} 3x" alt="Apple Weather" width="66" height="12"> next hour · `
          + `<a href="${esc(m.legal || 'https://weatherkit.apple.com/legal-attribution.html')}" target="_blank" rel="noopener">Other data sources</a> · <span class="wd-src-t">NWS hourly for 24 h</span>`
        : 'NWS hourly forecast · times to the nearest hour',
      minute: rainOpen && nhOn ? minuteHTML(m, tx, now) : '',
    };
  }
  // The rain outlook: the answer (a button — it opens the next hour, the hourly chances and radar in
  // place), then the source. Loading (rows null) draws the same footprint, open or closed.
  function rainHTML(rows) {
    const r = rainParts(rows), { wait, rain } = r;
    const chance = !rain || rain.chance == null ? 0 : Math.max(0, Math.min(100, Math.round(rain.chance)));
    const ring = !rain || rain.chance == null ? '–' : `${chance}%`;
    return `<div class="wd-rain${rainOpen ? ' open' : ''}"><h4 class="wd-rk">${r.kicker}</h4>`
      + `<button type="button" class="wd-rbtn" aria-expanded="${rainOpen}" aria-controls="wdRain"${wait ? ' disabled' : ''}>`
      + `<span class="wd-ring" aria-hidden="true" style="--chance:${chance}%"><b>${ring}</b></span>`
      + `<span class="wd-rtx"><strong>${esc(r.head)}</strong><small>${esc(r.sub)}</small>`
      + `${rain?.chance != null ? `<span class="sr-only">. Highest hourly chance in the next 24 hours ${chance}%.</span>` : ''}</span>`
      + `<span class="wd-rgo">${RADAR_ICON}<span>Radar</span>${CHEV}</span></button>`
      + `<div id="wdRain" class="wd-rx" role="region" aria-label="${nhOn ? 'Next hour, hourly rain chances and radar' : 'Hourly rain chances and radar'}"${rainOpen ? '' : ' hidden'}>${rainOpen ? r.minute + timelineHTML(rows) + RADAR_SLOT : ''}</div>`
      + `<p class="wd-rsrc">${r.src}</p></div>`;
  }
  // The next hour minute by minute, from Apple Weather: bar height is intensity (light below the first
  // line, moderate to the second, heavy above), its strength the chance. Same footprint loading or not.
  function minuteHTML(m, tx, now) {
    const head = right => `<div class="wd-tlh"><span>Next hour · minute by minute</span><span>${right}</span></div>`;
    const ticks = '<div class="wd-nhx" aria-hidden="true"><span>Now</span><span>15 min</span><span>30 min</span><span>45 min</span></div>';
    if (!m) {
      const d = nh.key === cond.spot.id ? nh.data : null;
      const why = nh.key !== cond.spot.id || nh.state === 'loading' ? 'Loading the minute forecast…'
        : d?.reason === 'not-offered' ? 'No minute forecast for this beach' : 'Minute forecast not available right now';
      return `<div class="wd-nh">${head('')}<div class="wd-nhc wd-nhc-na"><div class="wd-nhb"></div><span class="wd-nhm">${why}</span></div>${ticks}</div>`;
    }
    const bars = minuteBars(m, now).map(b => (b.mm == null ? '<i class="na"></i>'
      : `<i style="--h:${Math.round(barShare(b.mm) * 100)}%;--o:${(0.35 + 0.65 * Math.max(0, Math.min(1, b.chance ?? 1))).toFixed(2)}"></i>`)).join('');
    const read = Date.parse(nh.data.readTime);
    const words = `${tx.head}. ${tx.sub ? tx.sub + '. ' : ''}Minute by minute from Apple Weather.`;
    return `<div class="wd-nh">${head(Number.isFinite(read) ? `as of ${time(new Date(read))}` : '')}<div class="wd-nhc" role="img" aria-label="${esc(words)}"><div class="wd-nhb">${bars}</div>`
      + `${tx.kind === 'dry' ? '<span class="wd-nhm">No precipitation expected</span>' : ''}<span class="wd-nhl" aria-hidden="true"><span>heavy</span><span>moderate</span></span></div>${ticks}</div>`;
  }
  // 24 bars, one per hour: the NWS chance of rain (⚡ where thunder is 10 % or more), the highest labelled,
  // and the NWS amount for the 24 hours when it gives one.
  function timelineHTML(rows) {
    const head = amt => `<div class="wd-tlh"><span>Chance of rain by hour</span><span>${amt}</span></div>`;
    if (!rows) return head('') + '<div class="wd-tl wd-tl-wait"></div>';
    const now = +cond.now, rain = cond.gridInfo?.rain, total = rain ? rainTotal(rain, now, now + 24 * HOUR) : null;
    const top = head(fin(total) && total >= 0.01 ? `NWS amount ≈ ${inches(total)}` : '');
    if (!rows.some(r => fin(r.pop))) return top + '<div class="wd-tl wd-tl-na">No hourly rain chances from the NWS right now</div>';
    const peak = rows.reduce((a, b) => (fin(b.pop) && (!a || b.pop > a.pop) ? b : a), null);
    const bars = rows.map(r => {
      const p = fin(r.pop) ? Math.round(r.pop) : null, th = r.thunder >= 10;
      const lvl = p == null ? 'na' : p >= 40 ? 'hi' : p >= 20 ? 'md' : 'lo';
      const mark = th ? '<b class="th">⚡</b>' : r === peak && p >= 10 ? `<b>${p}%</b>` : '';
      const when = +r.t <= now ? 'This hour' : aroundHour(r.t, now);
      return `<i class="${lvl}" role="listitem" style="--p:${p ?? 0}%" aria-label="${esc(`${when}: ${p == null ? 'no chance given' : `${p}% chance of rain`}${th ? `, thunder ${Math.round(r.thunder)}%` : ''}`)}">${mark}</i>`;
    }).join('');
    const ticks = rows.map((r, i) => {
      const h = hourOf(r.t);
      const lbl = i === 0 ? (+r.t <= now ? 'Now' : hr(r.t)) : h % 6 === 0 && i >= 3 && i <= rows.length - 3 ? (h === 0 ? dowFmt.format(new Date(r.t)) : hr(r.t)) : '';
      return lbl ? `<span style="grid-column:${i + 1}">${lbl}</span>` : '';
    }).join('');
    return top + `<div class="wd-tl"><div class="wd-tlb" role="list" aria-label="Chance of rain by hour, next 24 hours">${bars}</div><div class="wd-tlx" aria-hidden="true">${ticks}</div></div>`;
  }

  function glanceHTML(W) {
    const t = W.temp, sky = W.sky;
    tempNow = t ? t.v : null;
    const temp = t ? deg(t.v) : '–';
    return `<section class="wd-glance" aria-label="Weather now"><header class="wd-gh"><h3>Weather</h3></header>${alertsHTML()}
      <div class="wd-glance-now"><span class="wd-hi">${wxIcon(sky?.text || null, sky?.night)}</span><b class="wd-temp">${temp}</b><span class="wd-glance-sky">${esc(sky?.text || 'Sky not available')}<small>${W.feels ? `Feels like ${deg(W.feels.v)} ${W.feels.kind === 'calc' ? '(wind chill)' : '(forecast)'}` : ''}</small></span></div>
      <p class="wd-glance-source">${t ? `${tag(t)}<span class="wd-src-t">Temperature · ${source(t)}</span>` : 'No recent temperature reading'}</p>
      ${rainHTML(rainRows())}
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
    // wind is the Score card's (with the reading it scores); rain — this hour and the next 24 — is the rain outlook's
    const tiles = [
      W.pressure ? tile('Pressure', W.pressure, `${Math.round(W.pressure.v)}<small>hPa</small>${W.pressure.trend ? `<span class="wd-gu">${TREND[W.pressure.trend] || ''}</span>` : ''}`, source(W.pressure)) : none('Pressure', 'No recent reading'),
      W.water ? tile('Water', W.water, deg(W.water.v), source(W.water)) : none('Water', 'No recent reading'),
      W.dew ? tile('Dew point', W.dew, deg(W.dew.v), source(W.dew)) : none('Dew point', W.station ? `${info.id}: not reported` : stWhy),
      W.vis ? tile('Visibility', W.vis, `${W.vis.v >= 9.95 ? '10+' : W.vis.v < 1 ? W.vis.v.toFixed(1) : Math.round(W.vis.v)}<small>mi</small>`, source(W.vis)) : none('Visibility', W.station ? `${info.id}: not reported` : stWhy),
      W.sun ? tile('Sun', { kind: 'calc' }, `<span class="wd-sun">Sunrise ${time(W.sun.rise)}</span><span class="wd-sun">Sunset ${time(W.sun.set)}</span>`, W.sun.tomorrow ? 'Tomorrow · for this beach' : 'Today · for this beach', 'wd-wide') : '',
    ];
    return `<section class="wd-now" aria-label="Station readings"><div class="wd-grid">${tiles.join('')}</div><p class="wd-hs">${sky ? `${tag(sky)} Sky · ${source(sky)}` : `Sky · ${esc(stWhy)}`}</p></section>`;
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
      const feels = fin(r.feelsF) && fin(r.tempF) && Math.abs(r.feelsF - r.tempF) >= 3 ? `feels ${deg(r.feelsF)}` : '';
      const rain = fin(r.pop) && r.pop >= 10 ? `<svg class="wd-dp" viewBox="0 0 10 12" aria-hidden="true"><path d="M5 1C3.4 3.6 2 5.4 2 7.3a3 3 0 0 0 6 0C8 5.4 6.6 3.6 5 1z"/></svg>${pct(r.pop)}` : '';
      return `<div class="wd-col${r.night ? ' nt' : ''}${mid ? ' mid' : ''}" role="listitem" aria-label="${esc(words)}">`
        + `<span class="wd-h">${label}</span><span class="wd-i">${wxIcon(r.cond, r.night)}${rain || r.thunder >= 10 ? `<span class="wd-rn${r.pop >= 30 ? ' wet' : ''}">${rain}${r.thunder >= 10 ? '<i>⚡</i>' : ''}</span>` : ''}</span>`
        + `<b class="wd-tp">${deg(r.tempF)}</b><span class="wd-fl">${feels}</span>`
        + `<span class="wd-wd">${arrow}${fin(r.windMph) ? (r.windMph < 1 ? 'Calm' : `${fin(r.windFromDeg) ? compass(r.windFromDeg) : ''} ${Math.round(r.windMph)}`) : '–'}</span><span class="wd-gs">${fin(r.gustMph) && !(r.windMph >= r.gustMph) ? `gust ${Math.round(r.gustMph)}` : ''}</span></div>`;
    }).join('');
    const back = daySel ? '<button type="button" class="wd-back" data-wd="next24">Next 24 h</button>' : '';
    return `<section class="wd-hours" aria-label="Hourly forecast"><header class="wd-sh"><h4>${esc(title)}</h4><i class="wd-tag fc">Forecast</i>${back}</header>`
      + (rows.length ? `<div class="wd-strip"><div class="wd-scr" tabindex="0" aria-label="Hour by hour — scroll sideways"><div class="wd-cols" role="list">${cols}</div></div></div>`
        : '<p class="wd-wait">No hourly forecast for these hours.</p>')
      + '<p class="wd-note">Rain chance shown from 10% · "feels" when it differs by 3° or more · wind and gusts in mph, arrows point where the wind blows · Delaware time</p></section>';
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
    if (e.target.closest('.wd-rbtn')) { rainOpen = !rainOpen; paint(); el.querySelector('.wd-rbtn')?.focus({ preventScroll: true }); return; }
    const tab = e.target.closest('[data-wd-view]');
    if (tab) { view = view === tab.dataset.wdView ? null : tab.dataset.wdView; paint(); el.querySelector(`[data-wd-view="${tab.dataset.wdView}"]`)?.focus({ preventScroll: true }); return; }
    const d = e.target.closest('[data-day]');
    if (d) { daySel = d.dataset.day; view = 'hours'; paint(); el.querySelector('[data-wd-view="hours"]')?.focus({ preventScroll: true }); return; }
    if (e.target.closest('[data-wd="next24"]')) { daySel = null; paint(); }
  });

  return { render, get visible() { return visible; } };
}
