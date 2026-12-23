// The Weather card, right after the Tide card, for the beach being viewed (always Now, like the camera —
// the Score card's selected time doesn't move it). Simple on the page; everything else opens over it:
//   • NWS alerts for the beach, when there are any — one line each, always visible; tap for the full text;
//   • the temperature, sky and feels-like — tap: the Forecast sheet (today hour by hour, then 7 days;
//     tap a day for its hours);
//   • ONE rain answer — tap: the Rain sheet (the next hour minute by minute when Apple Weather has it, the
//     next 24 hours by the hour, and NOAA radar centred on the beach — js/ui/wxradar.js, loaded only then);
//   • a small Details link — the station readings, what each value is (Observed / Forecast / Calculated),
//     and the sources.
// The rain answer: when Apple Weather's next-hour forecast is configured (api/nexthour.js), real and fresh,
// it leads in minutes ("Rain starting in 12 min", "No rain for the next hour"), with the Apple Weather mark
// and Apple's data-sources link. Otherwise it is the NWS *hourly* forecast in plain words and to the hour
// ("Rain possible from around 7 PM"): minutes are never derived from hourly chances or radar motion.
// Sheets open over the page (ui/sheet.js), so nothing on the page expands or moves, and closing one returns
// to the same scroll position.
// Launch stays light: the card draws only when it comes on screen (its space is reserved). Its small
// requests — the nearest NWS airport report, alerts and the next-hour forecast — go out a little earlier,
// once the camera is past connecting, so an alert doesn't arrive after the card is drawn and push it down.
import { weatherNow, nearestStation, rainTotal } from '../engine/wxnow.js';
import { hourlyWeather, dailyWeather, nextRainOutlook } from '../engine/wxdetail.js';
import { nwsStationLatest, nwsAlerts } from '../data/noaa.js';
import { NWS_OFFICES } from '../config/wxstations.js';
import { spots as SPOTS } from '../config/spots.js';
import { usableNextHour, nextHourText, minuteBars, barShare } from '../engine/nexthour.js';
import { createSheet } from './sheet.js';
import { wxIcon } from './wxicons.js';
import { esc, time } from './format.js';

const NY = 'America/New_York', MIN = 60e3, HOUR = 3600e3, REFETCH = 10 * MIN, NH_TTL = 4 * MIN;
const LEGAL = 'https://weatherkit.apple.com/legal-attribution.html';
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
 *  becomes possible (≥ 40 %) to the hour, never a minute. `chance` is the highest hourly chance. */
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
/** The card's second line for an NWS answer: the same words, with the highest hourly chance in them
 *  ("Highest 40% around 9 PM"), so one line says both when and how likely. */
export function rainSubLine(rain) {
  if (!rain || rain.chance == null) return rain?.sub || '';
  const p = `${Math.round(rain.chance)}%`;
  return rain.sub.replace(/^Highest around /, `Highest ${p} around `).replace(/^Highest chance (this|at that) hour$/, `${p} chance $1 hour`);
}
/** The NWS outlook as the second line under a next-hour answer (Apple says the next hour; this says the day). */
export function laterLine(rain) {
  if (!rain || rain.chance == null) return 'NWS hourly chances not available';
  if (rain.head === 'Rain unlikely') return 'Next 24 h: rain unlikely';
  if (rain.head === 'Low chance of rain') return `Next 24 h: low chance · ${rain.sub.charAt(0).toLowerCase()}${rain.sub.slice(1)}`;
  return `Next 24 h: ${rain.head.charAt(0).toLowerCase()}${rain.head.slice(1).replace(/ now$/, ' at times')}`;
}
/** How wet the answer is, for the drop beside it: dry · lo · md · hi. */
export function rainLevel({ minute = null, chance = null } = {}) {
  if (minute) return minute.kind === 'dry' ? 'dry' : 'hi';
  if (!fin(chance)) return 'dry';
  return chance >= 60 ? 'hi' : chance >= 40 ? 'md' : chance >= 20 ? 'lo' : 'dry';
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
const CHEV = '<svg class="wc-cv" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg>';
const DOWN = '<svg class="fd-cv" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';
const DROP = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.6C7.4 6.6 5 9.4 5 12.3a5 5 0 0 0 10 0c0-2.9-2.4-5.7-5-9.7z"/></svg>';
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
const appleMark = m => `<img class="wd-awl" src="${esc(m.logo?.x1 || '')}" srcset="${esc(m.logo?.x2 || '')} 2x, ${esc(m.logo?.x3 || '')} 3x" alt="Apple Weather" width="66" height="12">`;
const appleLink = m => `<a href="${esc(m.legal || LEGAL)}" target="_blank" rel="noopener">Other data sources</a>`;

export function createWeatherDashboard(el, { fetchStation = nwsStationLatest, fetchAlerts = nwsAlerts, fetchNextHour = nextHourFetch, sheet: injectedSheet = null } = {}) {
  let cond = null, failed = false, visible = false, soon = false, daySel = null;
  let spotNow = null, radar = null, radarP = null, nhOn = false, tempNow = null, ticker = 0;
  let sheet = injectedSheet, kind = null;  // the open sheet: 'forecast' | 'rain' | 'details' | 'alert:<id>' (null: none)
  const parts = new Map();                 // what each part of the open sheet last drew (redrawn only when it changes)
  const stn = { key: '', state: 'idle', data: null, at: 0 };
  // alerts are kept per beach (and fetched for every beach once the card is on screen), so switching
  // beaches shows that beach's alerts at once instead of the card growing a moment later
  const alrs = new Map(), alrOf = id => { if (!alrs.has(id)) alrs.set(id, { key: '', state: 'idle', data: null, at: 0 }); return alrs.get(id); };
  let prefetched = false;
  const nh = { key: '', state: 'idle', data: null, at: 0 };   // Apple next hour; nhOn once the server says it is configured

  // Only draw and fetch when the reader reaches Weather: it must not compete with the camera's first requests.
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

  // A refetch of the same key keeps the copy in hand until the new one lands (the minute answer doesn't
  // blink back to the hourly one every few minutes); a new key (another beach) starts empty.
  function load(box, key, fn, ttl = REFETCH) {
    if (box.key === key && (box.busy || Date.now() - box.at < ttl)) return;
    const keep = box.key === key && box.state === 'ok';
    Object.assign(box, { key, busy: true, at: Date.now() }, keep ? {} : { state: 'loading', data: null });
    const done = (state, data) => {
      if (box.key !== key) return;
      Object.assign(box, { busy: false, state, data });
      if (box === nh && data?.configured) nhOn = true;
      if (cond && (key === cond.spot.id || key.startsWith(cond.spot.id + '|'))) paint();   // another beach's alerts: kept for later
    };
    Promise.resolve().then(fn).then(d => done(d ? 'ok' : 'none', d || null), e => { console.warn('weather card:', e?.message || e); done('error', null); });
  }
  function want() {
    if (!(visible || soon) || !cond) return;
    const sp = cond.spot, info = nearestStation(sp.lat, sp.lon);
    if (info) load(stn, `${sp.id}|${info.id}`, () => fetchStation(info.id));
    load(alrOf(sp.id), sp.id, () => fetchAlerts(sp.lat, sp.lon));
    if (visible && !prefetched) prefetchAlerts();
    load(nh, sp.id, () => fetchNextHour(sp.id), NH_TTL);
    if (!ticker && typeof setInterval === 'function') {
      ticker = setInterval(tick, 30e3);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    }
  }
  // the other beaches' alerts, one at a time when the browser is idle (each a small NWS request)
  function prefetchAlerts() {
    prefetched = true;
    const idle = () => new Promise(r => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 3000 }) : setTimeout(r, 500)));
    (async () => { for (const sp of SPOTS) { if (alrOf(sp.id).state !== 'idle') continue; await idle(); load(alrOf(sp.id), sp.id, () => fetchAlerts(sp.lat, sp.lon)); } })();
  }
  // Every 30 s while Weather is on screen: the minute answer counts down in place (no redraw of the card),
  // and a copy older than 4 min is fetched again (its arrival redraws).
  function tick() {
    if (!visible || document.hidden || !cond || !nhOn) return;
    if (Date.now() - nh.at >= NH_TTL) want();
    const r = rainParts(rainRows()), set = (sel, v, html = false) => { const n = el.querySelector(sel); if (n && (html ? n.innerHTML : n.textContent) !== v) n[html ? 'innerHTML' : 'textContent'] = v; };
    set('.wc-rain .wc-tx strong', r.head); set('.wc-rain .wc-tx small', r.sub); set('.wc-src', r.attr, true);
    const drop = el.querySelector('.wc-rain .wc-drop'); if (drop) drop.dataset.lvl = r.level;
    if (sheet?.isOpen && kind === 'rain') paintSheet();
  }

  function render(c, { error = false, spot = null } = {}) {
    if (c?.spot?.id !== cond?.spot?.id) daySel = null;
    cond = c || null; failed = !c && error; spotNow = c?.spot || spot || spotNow;
    want(); paint();
  }

  // ---------- the card ----------
  function paint() {
    if (!visible) return;
    el.innerHTML = cond ? cardHTML() : waitHTML();
    if (sheet?.isOpen) paintSheet();
  }
  // loading / unavailable: the same rows at the same heights, nothing to tap yet
  function waitHTML() {
    const msg = failed ? '<span class="wc-na">Weather temporarily unavailable</span>' : '<span class="ps-load" role="status" aria-label="Loading weather"></span>';
    return `<div class="wc wc-wait"><header class="wd-gh"><h3>Weather</h3></header>`
      + `<div class="wc-row wc-now"><span class="wc-ic"></span><span class="wc-tx">${msg}</span></div>`
      + '<div class="wc-row wc-rain" aria-hidden="true"><span class="wc-ic"></span><span class="wc-tx"></span></div>'
      + '<footer class="wc-foot"><span class="wc-src"></span></footer></div>';
  }
  function cardHTML() {
    const W = nowData(), t = W.temp, sky = W.sky;
    tempNow = t ? t.v : null;
    const r = rainParts(rainRows()), feels = W.feels ? W.feels.v : t?.v;
    const note = !t ? '' : t.kind !== 'obs' ? ' <i class="wd-tag fc">Forecast</i>' : t.old ? ' <i class="wd-tag old">Old reading</i>' : '';
    return `<div class="wc"><header class="wd-gh"><h3>Weather</h3></header>${alertsHTML()}`
      + `<button type="button" class="wc-row wc-now" data-wd-open="forecast" aria-haspopup="dialog">`
      + `<span class="wc-ic" aria-hidden="true">${wxIcon(sky?.text || null, sky?.night)}</span><b class="wc-temp">${t ? deg(t.v) : '–'}</b>`
      + `<span class="wc-tx"><strong>${esc(sky?.text || 'Sky not available')}</strong><small>${fin(feels) ? `Feels like ${deg(feels)}` : 'Temperature not available'}${note}</small></span>`
      + `<span class="sr-only">. Opens today's hourly and the 7-day forecast.</span>${CHEV}</button>`
      + `<button type="button" class="wc-row wc-rain" data-wd-open="rain" aria-haspopup="dialog">`
      + `<span class="wc-ic wc-drop" data-lvl="${r.level}" aria-hidden="true">${DROP}</span>`
      + `<span class="wc-tx"><strong>${esc(r.head)}</strong><small>${esc(r.sub)}</small></span>`
      + `<span class="sr-only">. Opens the rain forecast and radar.</span>${CHEV}</button>`
      + `<footer class="wc-foot"><span class="wc-src">${r.attr}</span><button type="button" class="wc-more" data-wd-open="details" aria-haspopup="dialog" aria-label="Details: station readings and sources">Details${CHEV}</button></footer></div>`;
  }
  function nowData() {
    const sp = cond.spot, info = nearestStation(sp.lat, sp.lon);
    const station = stn.key === `${sp.id}|${info?.id}` && stn.state === 'ok' ? stn.data : null;
    return weatherNow(cond, { station, stationInfo: info, now: new Date() });   // reading ages as of this moment
  }

  // the next 24 forecast hours from the start of this one (this hour's chance is the first bar)
  function rainRows() {
    const from = Math.floor(+cond.now / HOUR) * HOUR;
    return hourlyWeather(cond.timeline, from, from + 25 * HOUR, { gridAt: cond.gridAt, forecastOnly: true }).slice(0, 24);
  }
  // What the rain answer says now: Apple's next hour first when it is in hand and fresh (the NWS day as
  // the second line when the hour is dry), else the NWS hourly answer.
  function rainParts(rows) {
    const rain = rainSummary(rows, +cond.now), now = Date.now();
    const m = nh.key === cond.spot.id && nh.state === 'ok' ? usableNextHour(nh.data, now) : null;
    const tx = m ? nextHourText(m, now, { tempF: tempNow, clock: t => time(new Date(t)) }) : null;
    return {
      rain, m, tx, now,
      head: tx ? tx.head : rain.head,
      sub: tx ? (tx.kind === 'dry' ? laterLine(rain) : tx.sub) : rainSubLine(rain),
      level: rainLevel({ minute: tx, chance: rain.chance }),
      attr: m ? `${appleMark(m)} · ${appleLink(m)}` : '<span class="wc-nws">NWS forecast</span>',
    };
  }

  // ---- alerts: one line each on the card; the full text opens in a sheet ----
  function activeAlerts() {
    const alr = cond ? alrOf(cond.spot.id) : null;
    if (!alr || alr.state !== 'ok' || !alr.data?.length) return [];
    const now = Date.now();
    return alr.data.filter(a => !a.ends || +a.ends > now);
  }
  const alertId = a => String(a.id || a.event);
  const alertWhen = a => {
    const now = Date.now(), until = a.ends ? `until ${whenFmt.format(a.ends)}` : '', from = a.onset && +a.onset > now ? `from ${whenFmt.format(a.onset)}` : '';
    return [from, until].filter(Boolean).join(' ');
  };
  function alertsHTML() {
    const list = activeAlerts();
    if (!list.length) return '';
    return `<div class="wc-alerts">${list.map(a => `<button type="button" class="wc-al sev-${esc(String(a.severity || '').toLowerCase())}" data-wd-alert="${esc(alertId(a))}" aria-haspopup="dialog">`
      + `<span class="wd-al-i" aria-hidden="true">!</span><b>${esc(a.event)}</b><span class="wd-al-w">${esc(alertWhen(a))}</span>${CHEV}</button>`).join('')}</div>`;
  }
  function alertParts(id) {
    const a = activeAlerts().find(x => alertId(x) === id) || (alrOf(cond.spot.id).data || []).find(x => alertId(x) === id);
    if (!a) return [['alert', '<p class="wd-wait">This alert has ended.</p>']];
    return [['alert', `<div class="wd-alx">${a.headline && a.headline.trim().toLowerCase() !== a.event.trim().toLowerCase() ? `<p class="wd-al-h">${esc(a.headline)}</p>` : ''}`
      + `${a.description ? `<p>${esc(a.description).replace(/\n\n+/g, '</p><p>').replace(/\n/g, ' ')}</p>` : ''}`
      + `${a.instruction ? `<p class="wd-al-x">${esc(a.instruction).replace(/\n+/g, ' ')}</p>` : ''}<p class="wd-al-s">${esc(a.sender || 'National Weather Service')}</p></div>`]];
  }

  // ---------- sheets ----------
  function ensureSheet() {
    if (sheet) return sheet;
    sheet = createSheet({ cls: 'sheet-wx' });
    sheet.on('close', () => { radar?.hide(); });
    sheet.on('closed', () => { kind = null; parts.clear(); delete sheet.body.dataset.keys; sheet.body.innerHTML = ''; });
    sheet.body.addEventListener('click', e => {
      const d = e.target.closest('[data-day]');
      if (d) { daySel = daySel === d.dataset.day ? null : d.dataset.day; paintSheet(); }
    });
    return sheet;
  }
  function openSheet(k, from) {
    if (!cond) return;
    const s = ensureSheet(), name = cond.spot.fullName || cond.spot.name;
    if (s.isOpen && kind === k) return;
    kind = k; parts.clear(); delete s.body.dataset.keys; s.body.innerHTML = '';
    const isAlert = k.startsWith('alert:'), a = isAlert ? activeAlerts().find(x => alertId(x) === k.slice(6)) : null;
    const titles = { forecast: ['Forecast', name], rain: ['Rain', name], details: ['Weather details', name] };
    const [t, sub] = a ? [a.event, alertWhen(a)] : titles[k] || ['Weather', name];
    const sel = isAlert ? `[data-wd-alert="${CSS.escape(k.slice(6))}"]` : `[data-wd-open="${k}"]`;
    s.el.dataset.kind = isAlert ? 'alert' : k;
    s.open(from, { title: t, sub, anchor: el, focus: () => el.querySelector(sel) });
    paintSheet();
  }
  /** Draw the open sheet part by part: a part is replaced only when its content changed, and its hour
   *  strips keep their sideways scroll when it is. The radar part is placed once and then left alone. */
  function paintSheet() {
    if (!sheet?.isOpen || !kind || !cond) return;
    const list = kind === 'forecast' ? forecastParts() : kind === 'rain' ? rainSheetParts() : kind === 'details' ? detailParts() : alertParts(kind.slice(6));
    const body = sheet.body, keys = list.map(([k]) => k).join('|');
    if (body.dataset.keys !== keys) { body.innerHTML = list.map(([k]) => `<div class="sh-part" data-part="${k}"></div>`).join(''); body.dataset.keys = keys; parts.clear(); }
    for (const [k, html] of list) {
      if (parts.get(k) === html || (k === 'radar' && parts.has(k))) continue;
      const box = body.querySelector(`[data-part="${k}"]`);
      const scroll = [...box.querySelectorAll('.wd-scr')].map(s => [s.dataset.k, s.scrollLeft]);
      box.innerHTML = html; parts.set(k, html);
      for (const [sk, x] of scroll) { const s = box.querySelector(`.wd-scr[data-k="${CSS.escape(sk || '')}"]`); if (s) s.scrollLeft = x; }
    }
    if (kind === 'rain') placeRadar();
  }

  // ---- Forecast: today hour by hour, then 7 days (a day opens its hours under it) ----
  function forecastParts() {
    const now = +cond.now, opt = { gridAt: cond.gridAt, forecastOnly: true };
    const next = hourlyWeather(cond.timeline, now, now + 24 * HOUR, opt);
    const today = next.filter((r, i) => dayKey(r.t) === dayKey(now) || i < 12);   // late in the day it runs on into the night
    const title = today.every(r => dayKey(r.t) === dayKey(now)) ? 'Today' : `Next ${today.length} hours`;
    const days = dailyWeather(cond.timeline, { rain: cond.gridInfo?.rain || null });
    return [
      ['today', `<section class="fs-sec" aria-label="${esc(title)}, hour by hour"><h3 class="fs-h">${esc(title)}</h3>${stripHTML(today, 'today')}</section>`],
      ['days', days.length ? `<section class="fs-sec" aria-label="7-day forecast"><h3 class="fs-h">7 days<span>Tap a day for its hours</span></h3>${daysHTML(days)}</section>` : ''],
      ['note', `<p class="wd-note">${esc(officeName())} forecast for this beach · Delaware time · rain chance shown from 10%</p>`],
    ];
  }
  /** Hour columns: time, sky (with the rain chance under it), temperature. Scrolls sideways. */
  function stripHTML(rows, k) {
    if (!rows.length) return '<p class="wd-wait">No hourly forecast for these hours.</p>';
    const now = +cond.now;
    const cols = rows.map((r, i) => {
      const mid = hourOf(r.t) === 0 && i > 0, first = i === 0 && +r.t <= now;   // a day's own hours start at 12a; a new day inside a strip shows its name
      const label = first ? 'Now' : mid ? dowFmt.format(new Date(r.t)) : hr(r.t);
      const words = [first ? 'This hour' : mid ? `${longFmt.format(new Date(r.t))}, midnight` : hourFmt.format(new Date(r.t)), r.cond || '', fin(r.tempF) ? `${Math.round(r.tempF)} degrees` : '', fin(r.pop) && r.pop >= 10 ? `rain chance ${Math.round(r.pop)}%` : ''].filter(Boolean).join(', ');
      const rain = fin(r.pop) && r.pop >= 10 ? `<span class="fh-rn${r.pop >= 30 ? ' wet' : ''}">${pct(r.pop)}</span>` : '';
      return `<div class="fh-col${r.night ? ' nt' : ''}${mid ? ' mid' : ''}" role="listitem" aria-label="${esc(words)}"><span class="fh-h">${label}</span><span class="fh-i">${wxIcon(r.cond, r.night)}${rain}</span><b class="fh-t">${deg(r.tempF)}</b></div>`;
    }).join('');
    return `<div class="wd-scr fh-scr" data-k="${esc(k)}" tabindex="0" aria-label="Hour by hour — scroll sideways"><div class="fh-cols" role="list">${cols}</div></div>`;
  }
  function daysHTML(days) {
    const his = days.map(d => d.hiF).filter(fin), los = days.map(d => (d.hours > 1 && fin(d.loF) ? d.loF : d.hiF)).filter(fin);
    const top = Math.max(...his), bottom = Math.min(...los), span = top - bottom || 1;
    return `<div class="fd-list">${days.map(d => {
      const name = d.today ? 'Today' : dowFmt.format(new Date(d.t)), on = daySel === d.key, id = `fd-${d.key.replace(/\W+/g, '-')}`;
      const lo = d.hours > 1 && fin(d.loF) ? d.loF : d.hiF;
      const rain = d.pop && d.pop.v >= 20 ? pct(d.pop.v) : '';
      const words = [d.today ? 'Rest of today' : longFmt.format(new Date(d.t)), d.cond || '', fin(d.hiF) ? `high ${Math.round(d.hiF)}${fin(lo) && Math.round(lo) !== Math.round(d.hiF) ? `, low ${Math.round(lo)}` : ''}` : '', d.pop ? `rain chance up to ${Math.round(d.pop.v)}%` : ''].filter(Boolean).join(', ');
      const l = fin(lo) ? (lo - bottom) / span : 0, h = fin(d.hiF) ? (d.hiF - bottom) / span : 1;
      return `<div class="fd-item${on ? ' on' : ''}"><button type="button" class="fd-row" data-day="${esc(d.key)}" aria-expanded="${on}" aria-controls="${id}" aria-label="${esc(words)}">`
        + `<span class="fd-dn">${name}</span><span class="fd-ic">${wxIcon(d.cond, d.night)}</span><span class="fd-c">${esc(d.cond || '')}</span>`
        + `<span class="fd-rn">${rain}</span><span class="fd-lo">${fin(lo) && Math.round(lo) !== Math.round(d.hiF) ? deg(lo) : ''}</span>`
        + `<span class="fd-bar" aria-hidden="true"><i style="left:${Math.round(l * 100)}%;right:${Math.round((1 - h) * 100)}%"></i></span><span class="fd-hi">${deg(d.hiF)}</span>${DOWN}</button>`
        + `<div class="fd-hours" id="${id}" role="region" aria-label="${esc(name)}, hour by hour"${on ? '' : ' hidden'}>${on ? stripHTML(dayHours(d), d.key) : ''}</div></div>`;
    }).join('')}</div>`;
  }
  function dayHours(d) {
    const now = +cond.now, from = d.today ? now : +d.t;
    return hourlyWeather(cond.timeline, from, from + 26 * HOUR, { gridAt: cond.gridAt, forecastOnly: true }).filter(r => dayKey(r.t) === d.key);
  }

  // ---- Rain: the answer, the next hour (Apple, when real data is in), the next 24 hours, radar ----
  function rainSheetParts() {
    const rows = rainRows(), r = rainParts(rows);
    const d = nh.key === cond.spot.id ? nh.data : null;
    const note = r.m ? '' : !nhOn ? 'Times are to the nearest hour (National Weather Service hourly forecast).'
      : nh.state === 'loading' ? 'Checking for a minute-by-minute forecast…'
        : d?.reason === 'not-offered' ? 'No minute-by-minute forecast for this beach — times are to the nearest hour.'
          : 'Minute-by-minute forecast not available right now — times are to the nearest hour.';
    const answer = `<div class="rs-ans"><span class="wc-ic wc-drop" data-lvl="${r.level}">${DROP}</span><div><strong>${esc(r.head)}</strong><span>${esc(r.sub)}</span></div></div>${note ? `<p class="rs-note">${esc(note)}</p>` : ''}`;
    const rain = cond.gridInfo?.rain, total = rain ? rainTotal(rain, +cond.now, +cond.now + 24 * HOUR) : null;
    return [
      ['answer', answer],
      ['minute', r.m ? minuteHTML(r.m, r.tx, r.now) : ''],
      ['hours', `<section class="fs-sec"><h3 class="fs-h">Next 24 hours<span>${fin(total) && total >= 0.01 ? `NWS amount ≈ ${inches(total)}` : 'Chance of rain by hour'}</span></h3>${timelineHTML(rows)}</section>`],
      ['radar', `<section class="fs-sec"><h3 class="fs-h">Radar<span>Observed · centred on ${esc(cond.spot.name)}</span></h3>${RADAR_SLOT}</section>`],
      ['src', `<p class="wd-note">${r.m ? 'Next hour: Apple Weather · ' : ''}Hourly chances: ${esc(officeName())} · Radar: NOAA/NWS MRMS via NOAA nowCOAST — observed scans; nothing here moves the radar forward to predict.</p>`],
    ];
  }
  // The next hour minute by minute, from Apple Weather: bar height is intensity (light below the first
  // line, moderate to the second, heavy above), its strength the chance.
  function minuteHTML(m, tx, now) {
    const bars = minuteBars(m, now).map(b => (b.mm == null ? '<i class="na"></i>'
      : `<i style="--h:${Math.round(barShare(b.mm) * 100)}%;--o:${(0.35 + 0.65 * Math.max(0, Math.min(1, b.chance ?? 1))).toFixed(2)}"></i>`)).join('');
    const read = Date.parse(nh.data?.readTime);
    const words = `${tx.head}. ${tx.sub ? tx.sub + '. ' : ''}Minute by minute from Apple Weather.`;
    return `<section class="fs-sec"><h3 class="fs-h">Next hour<span>${fin(read) ? `as of ${time(new Date(read))}` : 'minute by minute'}</span></h3>`
      + `<div class="wd-nh"><div class="wd-nhc" role="img" aria-label="${esc(words)}"><div class="wd-nhb">${bars}</div>`
      + `${tx.kind === 'dry' ? '<span class="wd-nhm">No precipitation expected</span>' : ''}<span class="wd-nhl" aria-hidden="true"><span>heavy</span><span>moderate</span></span></div>`
      + '<div class="wd-nhx" aria-hidden="true"><span>Now</span><span>15 min</span><span>30 min</span><span>45 min</span></div></div>'
      + `<p class="rs-attr">${appleMark(m)} · ${appleLink(m)}</p></section>`;
  }
  // 24 bars, one per hour: the NWS chance of rain (⚡ where thunder is 10 % or more), the highest labelled.
  function timelineHTML(rows) {
    const now = +cond.now;
    if (!rows.some(r => fin(r.pop))) return '<div class="wd-tl wd-tl-na">No hourly rain chances from the NWS right now</div>';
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
    return `<div class="wd-tl"><div class="wd-tlb" role="list" aria-label="Chance of rain by hour, next 24 hours">${bars}</div><div class="wd-tlx" aria-hidden="true">${ticks}</div></div>`;
  }
  // The radar keeps one element across repaints and sheets (its picture, scan and playback survive);
  // it is created — and its code fetched — the first time the Rain sheet opens.
  function placeRadar() {
    const slot = sheet?.body.querySelector('.wd-radar-slot');
    if (!sheet?.isOpen || kind !== 'rain' || !spotNow) { radar?.hide(); return; }
    if (radar) { if (slot) slot.replaceWith(radar.el); radar.show(spotNow); return; }
    (radarP ||= import('./wxradar.js').then(m => (radar = m.createRainRadar())))
      .then(() => { if (sheet?.isOpen && kind === 'rain') placeRadar(); }, e => { console.warn('radar:', e?.message || e); radarP = null; });
  }

  // ---- Details: the readings (each tagged Observed / Forecast / Calculated) and the sources ----
  function detailParts() {
    const W = nowData(), sp = cond.spot, info = nearestStation(sp.lat, sp.lon);
    return [['now', nowHTML(W, info)], ['src', footHTML(W, info)]];
  }
  function nowHTML(W, info) {
    const stWait = stn.state === 'loading' || stn.state === 'idle';
    const stWhy = stWait ? 'Loading the airport report…' : W.stationStale ? `${info?.id || 'Airport'}: no report in the last 3 h` : `${info?.short || 'Airport station'}: not available`;
    const sky = W.sky, t = W.temp;
    const feelsSub = !W.feels ? 'About the same as the temperature' : W.feels.kind === 'calc' ? `Wind chill · ${esc(W.feels.where)}` : 'NWS forecast for this hour';
    // wind is the Score card's (with the reading it scores); rain — this hour and the next 24 — is the Rain sheet's
    const tiles = [
      t ? tile('Temperature', t, deg(t.v), source(t)) : none('Temperature', 'No recent reading'),
      t ? tile('Feels like', W.feels || { kind: t.kind === 'obs' ? 'calc' : 'fcst' }, deg(W.feels ? W.feels.v : t.v), feelsSub) : none('Feels like', 'No temperature'),
      sky ? tile('Sky', sky, `${wxIcon(sky.text || null, sky.night)}<span>${esc(sky.text || '–')}</span>`, source(sky), 'wd-sk wd-wide') : none('Sky', stWhy, 'wd-wide'),
      W.pressure ? tile('Pressure', W.pressure, `${Math.round(W.pressure.v)}<small>hPa</small>${W.pressure.trend ? `<span class="wd-gu">${TREND[W.pressure.trend] || ''}</span>` : ''}`, source(W.pressure)) : none('Pressure', 'No recent reading'),
      W.water ? tile('Water', W.water, deg(W.water.v), source(W.water)) : none('Water', 'No recent reading'),
      W.dew ? tile('Dew point', W.dew, deg(W.dew.v), source(W.dew)) : none('Dew point', W.station ? `${info.id}: not reported` : stWhy),
      W.vis ? tile('Visibility', W.vis, `${W.vis.v >= 9.95 ? '10+' : W.vis.v < 1 ? W.vis.v.toFixed(1) : Math.round(W.vis.v)}<small>mi</small>`, source(W.vis)) : none('Visibility', W.station ? `${info.id}: not reported` : stWhy),
      W.sun ? tile('Sun', { kind: 'calc' }, `<span class="wd-sun">Sunrise ${time(W.sun.rise)}</span><span class="wd-sun">Sunset ${time(W.sun.set)}</span>`, W.sun.tomorrow ? 'Tomorrow · for this beach' : 'Today · for this beach', 'wd-wide') : '',
    ];
    return `<section class="wd-now" aria-label="Readings now"><div class="wd-grid">${tiles.join('')}</div></section>`;
  }
  const officeName = () => { const gi = cond.gridInfo || {}; return gi.office ? NWS_OFFICES[gi.office] || `NWS ${gi.office}` : 'National Weather Service'; };
  // only the stations that supplied a value shown above (by station); when none did, say so
  function observedLine(W, info, src) {
    const by = new Map(), add = (name, f) => { if (!by.has(name)) by.set(name, []); by.get(name).push(f); };
    const shore = src.obsName || 'NOAA';
    if (W.temp?.kind === 'obs') add(shore, 'temperature');
    if (W.pressure?.kind === 'obs') add(cond.pressure?.station || shore, 'pressure');
    const air = [W.sky?.kind === 'obs' && 'sky', W.dew && 'dew point', W.vis && 'visibility'].filter(Boolean);
    const list = [
      ...[...by].map(([name, f]) => `${esc(name)} NOAA tide station (${f.join(', ')})`),
      W.water?.kind === 'obs' && `${esc(W.water.where)} (water)`,
      info && air.length && `NWS station ${esc(info.id)}, ${esc(info.short)}, ${info.km} km ${info.dir} of the beach (${air.join(', ')} — not the beach temperature)`,
    ].filter(Boolean);
    return list.length ? `<b>Observed</b> ${list.join(' · ')}.` : '<b>Observed</b> no recent station readings; the values above are from the NWS forecast.';
  }
  function footHTML(W, info) {
    const gi = cond.gridInfo || {}, src = cond.spot.sources || {};
    const alr = alrOf(cond.spot.id);
    const al = alr.state === 'loading' || alr.state === 'idle' ? 'checking NWS alerts…'
      : alr.state === 'error' ? 'NWS alerts could not be checked' : activeAlerts().length ? `NWS alerts · checked ${time(new Date(alr.at))}` : `no active NWS alerts · checked ${time(new Date(alr.at))}`;
    const d = nh.key === cond.spot.id ? nh.data : null, m = nh.state === 'ok' ? usableNextHour(d, Date.now()) : null;
    const read = Date.parse(d?.readTime);
    const minute = m ? `${appleMark(m)} next-hour forecast${fin(read) ? `, as of ${time(new Date(read))}` : ''} · ${appleLink(m)}.`
      : !nhOn ? 'not set up — rain times are to the nearest hour.' : d?.reason === 'not-offered' ? 'Apple Weather has none for this beach — rain times are to the nearest hour.' : 'not available right now — rain times are to the nearest hour.';
    const lines = [
      `<b>Forecast</b> ${esc(officeName())} gridpoint forecast for this beach${gi.updated ? `, issued ${whenFmt.format(gi.updated)}` : ''}.`,
      observedLine(W, info, src),
      `<b>Minute by minute</b> ${minute}`,
      `<b>Alerts</b> ${al}. <b>Sun</b> calculated for this beach. <b>Radar</b> NOAA/NWS MRMS via NOAA nowCOAST.`,
    ];
    return `<footer class="wd-foot"><h3 class="fs-h">Sources</h3>${lines.map(l => `<p>${l}</p>`).join('')}</footer>`;
  }

  el.addEventListener('click', e => {
    const o = e.target.closest('[data-wd-open]');
    if (o) { openSheet(o.dataset.wdOpen, o); return; }
    const a = e.target.closest('[data-wd-alert]');
    if (a) openSheet(`alert:${a.dataset.wdAlert}`, a);
  });

  return {
    render,
    get visible() { return visible; },
    get sheet() { return sheet; },
    get kind() { return kind; },
    open: k => openSheet(k, el.querySelector(`[data-wd-open="${k}"]`)),
  };
}
