// The Weather card, right after the Tide card, for the beach being viewed (always Now, like the camera —
// the Score card's selected time doesn't move it). Simple on the page; everything else opens over it:
//   • the temperature, sky and feels-like — tap: the Forecast sheet (today hour by hour, then 7 days;
//     tap a day for its hours);
//   • ONE rain answer — tap: the Rain sheet (the next hour as a minute-by-minute circle when Apple Weather
//     has real data, else the next 24 hours by the hour; a Radar button opens NOAA radar centred on the
//     beach in the same sheet — js/ui/wxradar.js, loaded only then);
//   • NWS alerts for the beach, when there are any — a pill in the card's heading; tap for the full text;
//   • a small Details link — the station readings, what each value is (Observed / Forecast / Calculated),
//     and the sources.
// The card has ONE size in every state (loading, unavailable, alerts or none, Apple or NWS), and it is
// built once: new data only changes the words inside its buttons, so nothing on the page moves, a finger
// on a button never has it replaced under it, and nothing blinks on a refresh or a return to the app.
// The rain answer: when Apple Weather's next-hour forecast is configured (api/nexthour.js), real and fresh,
// it leads in minutes ("Rain starting in 12 min", "No rain for the next hour"), with the Apple Weather mark
// and Apple's data-sources link. Otherwise it is the NWS *hourly* forecast in plain words and to the hour
// ("Rain possible from around 7 PM"): minutes are never derived from hourly chances or radar motion.
// Sheets open over the page (ui/sheet.js), so nothing on the page expands or moves, and closing one returns
// to the same scroll position.
// Launch stays light: the card draws only when it comes on screen (its space is reserved). Its small
// requests — the nearest NWS airport report, alerts and the next-hour forecast — go out a little earlier,
// once the camera is past connecting, so an alert doesn't arrive after the card is drawn and push it down.
import { weatherNow, nearestStation, rainTotal, alertBrief } from '../engine/wxnow.js';
import { hourlyWeather, dailyWeather, nextRainOutlook } from '../engine/wxdetail.js';
import { nwsStationLatest, nwsAlerts } from '../data/noaa.js';
import { NWS_OFFICES } from '../config/wxstations.js';
import { spots as SPOTS } from '../config/spots.js';
import { usableNextHour, nextHourText, minuteBars, barShare } from '../engine/nexthour.js';
import { createSheet } from './sheet.js';
import { wxIcon } from './wxicons.js';
import { esc, time } from './format.js';
import { reducedMotion } from './motion.js';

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
// ---- the next-hour circle (Apple Weather minutes only) ----
const RC = { c: 170, r0: 86, len: 42 };
const KIND_C = { rain: '#6cb8ff', drizzle: '#6cb8ff', snow: '#e9eef8', sleet: '#b7a4ff', hail: '#b7a4ff', mixed: '#b7a4ff' };
/** The next hour as a circle: 12 o'clock is now, clockwise to an hour from now. One line per minute outward
 *  from the ring (longer = heavier; light · moderate · heavy at the dotted rings; fainter = less likely;
 *  colour = rain / snow / mixed), a dot for a dry minute, nothing where Apple gave no value. The bright arc
 *  runs from now to when the rain starts or stops, and the middle says how long that is — the same number
 *  as the words. `m` is usableNextHour(), `tx` nextHourText(). */
export function circleSVG(m, tx, now, label = '') {
  const { c, r0, len } = RC, base = r0 + 5;
  const xy = (deg, r) => { const a = (deg - 90) * Math.PI / 180; return [(c + r * Math.cos(a)).toFixed(1), (c + r * Math.sin(a)).toFixed(1)]; };
  const kindAt = t => m.periods.find(p => p.wet && t >= p.start && (p.end == null || t < p.end))?.kind || 'rain';
  let marks = '';
  minuteBars(m, now).forEach((b, i) => {
    if (!fin(b.mm)) return;
    const a = (i + 0.5) * 6;
    if (b.mm <= 0 || !barShare(b.mm)) { const [x, y] = xy(a, base); marks += `<circle class="rc-dry" cx="${x}" cy="${y}" r="1.3"/>`; return; }
    const [x1, y1] = xy(a, base), [x2, y2] = xy(a, base + 5 + len * barShare(b.mm));
    const o = 0.35 + 0.65 * Math.max(0, Math.min(1, b.chance ?? 1));
    marks += `<path d="M${x1} ${y1}L${x2} ${y2}" stroke="${KIND_C[kindAt(b.t)] || KIND_C.rain}" stroke-opacity="${o.toFixed(2)}"/>`;
  });
  const guides = [0.33, 0.66].map(f => `<circle class="rc-guide" cx="${c}" cy="${c}" r="${(base + 5 + len * f).toFixed(1)}"/>`).join('');
  // how long until it starts / stops: the number in the words ("in 11 min")
  const n = +(/\bin (\d+)\s*min/.exec(tx.head || '')?.[1] ?? NaN);
  const word = (tx.head || 'Rain').replace(/\s+(starting|possible|stopping|for the next hour)\b.*$/, '').toLowerCase();
  let arc = '', big, unit = '', cap;
  if (fin(n) && tx.kind !== 'dry' && tx.kind !== 'continuing') {
    const deg = Math.min(359, Math.max(3, n * 6)), [ex, ey] = xy(deg, r0), [sx, sy] = xy(0, r0);
    arc = `<path class="rc-arc" d="M${sx} ${sy}A${r0} ${r0} 0 ${deg > 180 ? 1 : 0} 1 ${ex} ${ey}"/><circle class="rc-end" cx="${ex}" cy="${ey}" r="4"/>`;
    big = String(n); unit = 'min';
    cap = tx.kind === 'stopping' ? 'until it stops' : /possible/.test(tx.head) ? `until ${word} is possible` : `until ${word} starts`;
  } else if (tx.kind === 'continuing') { big = word.charAt(0).toUpperCase() + word.slice(1); cap = 'all of the next hour'; }
  else { big = 'Dry'; cap = 'for the next hour'; }
  const [nx1, ny1] = xy(0, r0 - 8), [nx2, ny2] = xy(0, r0 + 3);
  const lbl = (deg, t) => { const [x, y] = xy(deg, 154); return `<text class="rc-lbl" x="${x}" y="${y}">${t}</text>`; };
  return `<svg class="rc" viewBox="0 0 340 340" role="img" aria-label="${esc(label || `${tx.head}. ${tx.sub || ''}`)}">`
    + `<circle class="rc-track" cx="${c}" cy="${c}" r="${r0}"/>${guides}<g class="rc-min">${marks}</g>${arc}`
    + `<path class="rc-now" d="M${nx1} ${ny1}L${nx2} ${ny2}"/>`
    + `${lbl(0, 'Now')}${lbl(90, '15 min')}${lbl(180, '30 min')}${lbl(270, '45 min')}`
    + `<text class="rc-big${big.length > 3 ? ' w' : ''}" x="${c}" y="${c + 6}">${esc(big)}${unit ? `<tspan class="rc-unit" dx="4">${unit}</tspan>` : ''}</text>`
    + `<text class="rc-cap" x="${c}" y="${c + 34}">${esc(cap)}</text></svg>`;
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
// the end of the Forecast, Rain and Radar views: where their data comes from is one tap away (Details, with Back)
const SRC_LINK = `<button type="button" class="sh-srclink" data-wd-view="details">Sources &amp; readings${'<svg class="wc-cv" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg>'}</button>`;
const RADAR_IC = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12 18.4 5.6"/><circle class="dot" cx="15.5" cy="9" r="1.6"/></svg>';
// The card: one fixed frame. Heading (with the alert pill's slot), the two rows, the footer.
const CARD = '<div class="wc wc-wait"><header class="wd-gh wc-head"><h3>Weather</h3><span class="wc-alslot"></span></header>'
  + '<button type="button" class="wc-row wc-now" data-wd-open="forecast" aria-haspopup="dialog" disabled></button>'
  + '<button type="button" class="wc-row wc-rain" data-wd-open="rain" aria-haspopup="dialog" disabled></button>'
  + `<footer class="wc-foot"><span class="wc-src"></span><button type="button" class="wc-more" data-wd-open="details" aria-haspopup="dialog" aria-label="Details: station readings and sources" disabled>Details${CHEV}</button></footer></div>`;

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
  // nhOn: the server said Apple's next hour is set up (remembered, so a later visit waits for it briefly
  // instead of showing the hourly answer and then swapping it for the minute one)
  const NH_KEY = 'pv:nhOn', remember = v => { try { if (v) localStorage.setItem(NH_KEY, '1'); else localStorage.removeItem(NH_KEY); } catch {} };
  let spotNow = null, radar = null, radarP = null, tempNow = null, ticker = 0, nhWait = 0;
  let nhOn = (() => { try { return localStorage.getItem(NH_KEY) === '1'; } catch { return false; } })();
  let sheet = injectedSheet, kind = null;  // the open sheet's view: 'forecast' | 'rain' | 'radar' | 'details' | 'alerts' (null: none)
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
      if (box === nh && data && typeof data.configured === 'boolean' && data.configured !== nhOn) { nhOn = data.configured; remember(nhOn); }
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
    if (!visible || document.hidden || !cond) return;
    if (nhOn && Date.now() - nh.at >= NH_TTL) want();
    paint();   // only what changed (a minute countdown, an alert that ended)
  }

  function render(c, { error = false, spot = null } = {}) {
    if (c?.spot?.id !== cond?.spot?.id) daySel = null;
    cond = c || null; failed = !c && error; spotNow = c?.spot || spot || spotNow;
    want(); paint();
  }

  // ---------- the card ----------
  // Built once (CARD); then each piece's contents are replaced only when they change. The buttons stay the
  // same elements: they can't be tapped until there is something to open, and their contents ignore
  // touches (CSS), so a tap always lands on the button itself even if its words change under the finger.
  const drawn = new Map();
  function put(sel, html) {
    if (drawn.get(sel) === html) return;
    const n = el.querySelector(sel); if (!n) return;
    n.innerHTML = html; drawn.set(sel, html);
  }
  function paint() {
    if (!visible) return;
    if (!el.querySelector(':scope > .wc')) { el.innerHTML = CARD; drawn.clear(); }
    const ready = !!cond;
    for (const b of el.querySelectorAll('.wc button[data-wd-open]')) if (b.disabled === ready) b.disabled = !ready;
    el.firstElementChild.classList.toggle('wc-wait', !ready);
    if (!ready) {
      put('.wc-now', failed ? '<span class="wc-tx"><span class="wc-na">Weather temporarily unavailable</span></span>' : '<span class="wc-tx"><span class="ps-load" role="status" aria-label="Loading weather"></span></span>');
      put('.wc-rain', ''); put('.wc-alslot', ''); el.querySelector('.wc-src').classList.add('off');
      return;
    }
    const W = nowData(), r = rainParts(rainRows());
    put('.wc-alslot', alertPillHTML());
    put('.wc-now', nowRowHTML(W));
    // Apple's answer for this beach on its way: a quiet placeholder for up to 2.5 s rather than the hourly
    // answer and then a different one a moment later
    const waiting = !r.m && nhOn && nh.key === cond.spot.id && nh.state === 'loading' && Date.now() - nh.at < 2500;
    if (waiting && !nhWait) nhWait = setTimeout(() => { nhWait = 0; paint(); }, 2600);
    put('.wc-rain', waiting ? `<span class="wc-ic wc-drop" data-lvl="dry" aria-hidden="true">${DROP}</span><span class="wc-tx"><span class="ps-load" role="status" aria-label="Checking the next hour"></span></span>` : rainRowHTML(r));
    // Apple's mark wherever its data is shown (its link is in Rain and Details); drawn once, then shown or hidden
    const src = el.querySelector('.wc-src');
    if (r.m && !src.firstElementChild) src.innerHTML = appleMark(r.m);
    src.classList.toggle('off', !r.m);
    if (sheet?.isOpen) paintSheet();
  }
  function nowRowHTML(W) {
    const t = W.temp, sky = W.sky, feels = W.feels ? W.feels.v : t?.v;
    tempNow = t ? t.v : null;
    const note = !t ? '' : t.kind !== 'obs' ? ' <i class="wd-tag fc">Forecast</i>' : t.old ? ' <i class="wd-tag old">Old reading</i>' : '';
    return `<span class="wc-ic" aria-hidden="true">${wxIcon(sky?.text || null, sky?.night)}</span><b class="wc-temp">${t ? deg(t.v) : '–'}</b>`
      + `<span class="wc-tx"><strong>${esc(sky?.text || 'Sky not available')}</strong><small>${fin(feels) ? `Feels like ${deg(feels)}` : 'Temperature not available'}${note}</small></span>`
      + `<span class="sr-only">. Opens today's hourly and the 7-day forecast.</span>${CHEV}`;
  }
  function rainRowHTML(r) {
    return `<span class="wc-ic wc-drop" data-lvl="${r.level}" aria-hidden="true">${DROP}</span>`
      + `<span class="wc-tx"><strong>${esc(r.head)}</strong><small>${esc(r.sub)}</small></span>`
      + `<span class="sr-only">. Opens the rain forecast and radar.</span>${CHEV}`;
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
  // "In effect now until Thu 5:00 PM", "Thu 7:00 AM to Thu 7:00 PM" (NWS times, Delaware time)
  const alertSpan = a => {
    const now = Date.now(), on = a.onset && +a.onset > now ? whenFmt.format(a.onset) : null, end = a.ends ? whenFmt.format(a.ends) : null;
    return on && end ? `${on} to ${end}` : on ? `From ${on}` : end ? `In effect now, until ${end}` : '';
  };
  // the most severe first (NWS order), its name in the pill, "+1" for each other one; tap: all of them
  function alertPillHTML() {
    const list = activeAlerts();
    if (!list.length) return '';
    const a = list[0], more = list.length - 1;
    const words = `Weather alert: ${a.event}${more ? `, and ${more} more` : ''}. Opens the alert text.`;
    return `<button type="button" class="wc-al sev-${esc(String(a.severity || '').toLowerCase())}" data-wd-open="alerts" aria-haspopup="dialog" aria-label="${esc(words)}">`
      + `<span class="wd-al-i" aria-hidden="true">!</span><b>${esc(a.event)}</b>${more ? `<span class="wc-al-n">+${more}</span>` : ''}${CHEV}</button>`;
  }
  function alertsTitle() {
    const list = activeAlerts(), name = cond.spot.fullName || cond.spot.name;
    return list.length === 1 ? [list[0].event, name] : ['Weather alerts', list.length ? `${list.length} for ${name}` : name];   // the timing is the alert's first line
  }
  function alertParts() {
    const list = activeAlerts();
    if (!list.length) return [['none', '<p class="wd-wait">No active NWS alerts for this beach now.</p>']];
    const one = list.length === 1;
    return list.map((a, i) => {
      const b = alertBrief(a), span = alertSpan(a), when = span || b.when;
      const full = `${a.headline && a.headline.trim().toLowerCase() !== a.event.trim().toLowerCase() ? `<p class="wd-al-h">${esc(a.headline)}</p>` : ''}`
        + `${a.description ? `<p>${esc(a.description).replace(/\n\n+/g, '</p><p>').replace(/\n/g, ' ')}</p>` : ''}`
        + `${a.instruction ? `<p class="wd-al-x">${esc(a.instruction).replace(/\n+/g, ' ')}</p>` : ''}<p class="wd-al-s">${esc(a.sender || 'National Weather Service')}</p>`;
      return [`a${i}`, `<section class="fs-sec wd-alx">${one ? '' : `<h3 class="fs-h">${esc(a.event)}</h3>`}`
        + `<div class="al-brief sev-${esc(String(a.severity || '').toLowerCase())}">${b.hazard ? `<p class="al-hz">${esc(b.hazard)}</p>` : ''}${when ? `<p class="al-when"><b>When</b>${esc(when)}</p>` : ''}</div>`
        + (b.hazard || when ? `<details class="al-full"><summary>Full NWS alert${DOWN}</summary><div class="al-txt">${full}</div></details>` : `<div class="al-txt">${full}</div>`) + '</section>'];
    });
  }

  // ---------- sheets ----------
  function ensureSheet() {
    if (sheet) return sheet;
    sheet = createSheet({ cls: 'sheet-wx' });
    sheet.on('close', () => { radar?.hide(); });
    sheet.on('closed', () => { kind = null; parts.clear(); delete sheet.body.dataset.keys; sheet.body.innerHTML = ''; });
    sheet.body.addEventListener('click', e => {
      const d = e.target.closest('[data-day]');
      if (d) { daySel = daySel === d.dataset.day ? null : d.dataset.day; paintSheet(); revealDay(); return; }
      const v = e.target.closest('[data-wd-view]');
      if (v) openSheet(v.dataset.wdView, null, { back: kind });
    });
    return sheet;
  }
  /** Open a view: over the page, or in place of the one already open (Rain → Radar, with Back). */
  function openSheet(k, from = null, { back = null } = {}) {
    if (!cond) return;
    const s = ensureSheet(), name = cond.spot.fullName || cond.spot.name;
    if (s.isOpen && kind === k) return;
    if (k === 'radar') back = 'rain';
    s.settle();                        // a close still sliding away finishes first (its reset must not undo this)
    kind = k; parts.clear(); delete s.body.dataset.keys; s.body.innerHTML = '';
    const titles = { forecast: ['Forecast', name], rain: ['Rain', name], radar: ['Radar', `Around ${name} · observed`], details: ['Weather details', name] };
    const [t, sub] = k === 'alerts' ? alertsTitle() : titles[k] || ['Weather', name];
    s.el.dataset.kind = k;
    const BACKS = { rain: 'Back to Rain', forecast: 'Back to Forecast', radar: 'Back to Radar' };
    s.setBack(back && BACKS[back] ? () => openSheet(back) : null, BACKS[back] || 'Back');
    if (s.isOpen) s.show({ title: t, sub });
    else s.open(from, { title: t, sub, anchor: el, focus: () => el.querySelector(`[data-wd-open="${k === 'radar' ? 'rain' : k}"]`) });
    paintSheet();
  }
  // a day's hours just opened: bring them into view inside the sheet (never by scrolling the page)
  function revealDay() {
    const b = sheet?.body, box = b?.querySelector('.fd-hours:not([hidden])');
    if (!box) return;
    const r = box.getBoundingClientRect(), br = b.getBoundingClientRect(), over = r.bottom - br.bottom + 12;
    if (over > 0) b.scrollTo({ top: b.scrollTop + over, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }
  /** Draw the open sheet part by part: a part is replaced only when its content changed, and its hour
   *  strips keep their sideways scroll when it is. The radar part is placed once and then left alone. */
  function paintSheet() {
    if (!sheet?.isOpen || !kind || !cond) return;
    const list = kind === 'forecast' ? forecastParts() : kind === 'rain' ? rainSheetParts() : kind === 'radar' ? radarParts() : kind === 'details' ? detailParts() : alertParts();
    const body = sheet.body, keys = list.map(([k]) => k).join('|');
    if (body.dataset.keys !== keys) { body.innerHTML = list.map(([k]) => `<div class="sh-part" data-part="${k}"></div>`).join(''); body.dataset.keys = keys; parts.clear(); }
    for (const [k, html] of list) {
      if (parts.get(k) === html || (k === 'radar' && parts.has(k))) continue;
      const box = body.querySelector(`[data-part="${k}"]`);
      const scroll = [...box.querySelectorAll('.wd-scr')].map(s => [s.dataset.k, s.scrollLeft]);
      box.innerHTML = html; parts.set(k, html);
      for (const [sk, x] of scroll) { const s = box.querySelector(`.wd-scr[data-k="${CSS.escape(sk || '')}"]`); if (s) s.scrollLeft = x; }
    }
    placeRadar();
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
      ['src', SRC_LINK],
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

  // ---- Rain: the answer; the next hour as a circle (only with real Apple minutes) or the next 24 hours
  //      by the hour; a Radar button (the radar opens in this sheet, with Back) ----
  function rainSheetParts() {
    const rows = rainRows(), r = rainParts(rows);
    const d = nh.key === cond.spot.id ? nh.data : null, checking = !r.m && nhOn && nh.state === 'loading';
    const note = r.m ? '' : !nhOn ? 'Times are to the nearest hour (National Weather Service hourly forecast).'
      : checking ? 'Checking for a minute-by-minute forecast…'
        : d?.reason === 'not-offered' ? 'No minute-by-minute forecast for this beach — times are to the nearest hour.'
          : 'Minute-by-minute forecast not available right now — times are to the nearest hour.';
    const answer = `<div class="rs-ans"><span class="wc-ic wc-drop" data-lvl="${r.level}" aria-hidden="true">${DROP}</span><div><strong>${esc(r.head)}</strong><span>${esc(r.sub)}</span></div></div>${note ? `<p class="rs-note">${esc(note)}</p>` : ''}`;
    const rain = cond.gridInfo?.rain, total = rain ? rainTotal(rain, +cond.now, +cond.now + 24 * HOUR) : null;
    const hours = `<section class="fs-sec"><h3 class="fs-h">${r.m ? 'Next 24 hours' : 'Next 24 hours, by the hour'}<span>${fin(total) && total >= 0.01 ? `NWS amount ≈ ${inches(total)}` : 'NWS chance of rain'}</span></h3>${timelineHTML(rows)}</section>`;
    const radarBtn = `<button type="button" class="rs-radar" data-wd-view="radar"><span class="rs-radar-i">${RADAR_IC}</span>`
      + `<span class="rs-radar-tx"><strong>Radar</strong><small>Observed rain and snow around ${esc(cond.spot.name)}</small></span>${CHEV}</button>`;
    return [
      ['answer', answer],
      // while Apple's answer is on its way the circle's place is kept, so the sheet doesn't shift when it lands
      ['minute', r.m ? circleSection(r.m, r.tx, r.now) : checking ? '<section class="fs-sec rs-min"><div class="rc-wait" aria-hidden="true"></div></section>' : ''],
      ...(r.m ? [['radarbtn', radarBtn], ['hours', hours]] : [['hours', hours], ['radarbtn', radarBtn]]),
      ['src', SRC_LINK],
    ];
  }
  // The next hour from Apple Weather as a circle: 12 o'clock is now and it runs clockwise to an hour from now.
  // One line per minute, outward from the ring — longer is heavier (light · moderate · heavy at the dotted
  // rings), fainter is less likely; a dot is a dry minute. The bright arc runs from now to when it starts
  // or stops; the middle says how long that is.
  function circleSection(m, tx, now) {
    const read = Date.parse(nh.data?.readTime);
    const words = `Next hour, minute by minute: ${tx.head}${tx.sub ? `. ${tx.sub}` : ''}. From Apple Weather.`;
    return `<section class="fs-sec rs-min"><h3 class="fs-h">Next hour<span>${fin(read) ? `minute by minute · as of ${time(new Date(read))}` : 'minute by minute'}</span></h3>`
      + `<div class="rc-box">${circleSVG(m, tx, now, words)}</div>`
      + '<p class="rs-leg">One line per minute · longer is heavier · a dot is dry</p>'
      + `<p class="rs-attr">${appleMark(m)} · ${appleLink(m)}</p></section>`;
  }
  function radarParts() {
    return [
      ['radar', RADAR_SLOT],
      ['note', '<p class="wd-note">Observed scans only: radar shows where rain and snow are, it doesn\'t forecast where they go.</p>'],
      ['src', SRC_LINK],
    ];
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
    if (!sheet?.isOpen || kind !== 'radar' || !spotNow) { radar?.hide(); return; }
    if (radar) { if (slot) slot.replaceWith(radar.el); radar.show(spotNow); return; }
    (radarP ||= import('./wxradar.js').then(m => (radar = m.createRainRadar())))
      .then(() => { if (sheet?.isOpen && kind === 'radar') placeRadar(); }, e => { console.warn('radar:', e?.message || e); radarP = null; });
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
      `<b>Forecast</b> ${esc(officeName())} gridpoint forecast for this beach${gi.updated ? `, issued ${whenFmt.format(gi.updated)}` : ''}; hourly rain chances from 10% are shown. All times are Delaware time.`,
      observedLine(W, info, src),
      `<b>Minute by minute</b> ${minute}`,
      `<b>Alerts</b> ${al}. <b>Sun</b> calculated for this beach. <b>Radar</b> NOAA/NWS MRMS via NOAA nowCOAST.`,
    ];
    return `<footer class="wd-foot"><h3 class="fs-h">Sources</h3>${lines.map(l => `<p>${l}</p>`).join('')}</footer>`;
  }

  el.addEventListener('click', e => {
    const o = e.target.closest('[data-wd-open]');
    if (o && !o.disabled) openSheet(o.dataset.wdOpen, o);
  });

  return {
    render,
    get visible() { return visible; },
    get sheet() { return sheet; },
    get kind() { return kind; },
    open: k => openSheet(k, el.querySelector(`[data-wd-open="${k}"]`)),
  };
}
