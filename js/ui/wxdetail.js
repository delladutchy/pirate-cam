// The two weather detail views, drawn from engine/wxdetail.js (NWS forecast already loaded; nothing
// fetched, nothing filled in — a missing value shows as "–"):
//  · hourlyHTML — under PirateCast's weather row: hour by hour for the day being viewed (Now first),
//    each row a button that selects that time;
//  · dailyHTML — in the Weather card at the bottom: day by day over the whole forecast.
// Times are Delaware time, like everywhere on the page.
import { compass, esc } from './format.js';
import { wxIcon } from './wxicons.js';

const NY = 'America/New_York';
const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric' });
const dowFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'short' });
const dateFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'long', month: 'short', day: 'numeric' });
const hr = t => hourFmt.format(new Date(t)); // "7 AM"
const deg = v => (v == null ? '–' : `${Math.round(v)}°`);
const pct = v => (v == null ? '–' : `${Math.round(v)}%`);
const mph = v => (v == null ? '–' : String(Math.round(v)));
const windText = (v, from) => (v == null ? '–' : v < 1 ? 'Calm' : `${from != null ? compass(from) + ' ' : ''}${Math.round(v)}`);
const TH = 10; // thunder chance worth a mark (%)

/** The row nearest the selected time (null = Now) that is not after it. */
function selectedIndex(rows, selT) {
  if (!selT) return rows.findIndex(r => r.now);
  let k = -1;
  rows.forEach((r, i) => { if (+r.t <= +selT + 60e3) k = i; });
  return k;
}

export function hourlyHTML(rows, { selT = null, dayTitle = '' } = {}) {
  if (!rows.length) return '<p class="wxd-none">No hourly forecast for these hours.</p>';
  const on = selectedIndex(rows, selT);
  const body = rows.map((r, i) => {
    const th = r.thunder != null && r.thunder >= TH;
    const words = [r.now ? 'Now' : hr(r.t), r.cond || 'weather not available', r.tempF != null ? `${Math.round(r.tempF)} degrees` : '',
      r.pop != null ? `rain chance ${Math.round(r.pop)}%` : '', th ? `thunder ${Math.round(r.thunder)}%` : '',
      r.windMph != null ? (r.windMph < 1 ? 'wind calm' : `wind ${r.windFromDeg != null ? 'from ' + compass(r.windFromDeg) + ' ' : ''}${Math.round(r.windMph)} miles per hour`) : '',
      r.gustMph != null ? `gusts ${Math.round(r.gustMph)}` : ''].filter(Boolean).join(', ');
    return `<button type="button" class="wxd-r${r.night ? ' nt' : ''}${i === on ? ' on' : ''}" data-t="${+r.t}"${r.now ? ' data-now' : ''} aria-label="${esc(words)}" aria-pressed="${i === on}">`
      + `<span class="wxd-t">${r.now ? 'Now' : hr(r.t)}</span>`
      + `<span class="wxd-c">${wxIcon(r.cond, r.night)}<span class="wxd-cw">${esc(r.cond || '')}</span></span>`
      + `<span class="wxd-n">${deg(r.tempF)}</span>`
      + `<span class="wxd-n wxd-p${r.pop != null && r.pop >= 30 ? ' wet' : ''}">${pct(r.pop)}${th ? `<i class="wxd-th" title="Thunder ${Math.round(r.thunder)}%">⚡</i>` : ''}</span>`
      + `<span class="wxd-n wxd-w">${windText(r.windMph, r.windFromDeg)}</span>`
      + `<span class="wxd-n wxd-g">${mph(r.gustMph)}</span></button>`;
  }).join('');
  return `<p class="wxd-title">${esc(dayTitle)}<span>Hourly · Delaware time</span></p>`
    + '<div class="wxd-head" aria-hidden="true"><span>Time</span><span>Sky</span><span>Temp</span><span>Rain</span><span>Wind <i>mph</i></span><span>Gusts</span></div>'
    + `<div class="wxd-rows">${body}</div>`
    + '<p class="wxd-src">NWS forecast for this beach · Now: latest readings · tap an hour to see it on PirateCast</p>';
}

export function dailyHTML(days) {
  if (!days.length) return '<p class="wxd-none">No forecast available.</p>';
  const body = days.map(d => {
    const name = d.today ? 'Today' : dowFmt.format(new Date(d.t));
    const th = d.thunder != null && d.thunder >= TH;
    const rainWhen = d.pop && d.pop.v >= 20 ? hr(d.pop.t) : '';
    const words = [d.today ? 'Rest of today' : dateFmt.format(new Date(d.t)), d.cond || '', d.hiF != null ? `high ${Math.round(d.hiF)}, low ${Math.round(d.loF)}` : '',
      d.pop ? `rain chance up to ${Math.round(d.pop.v)}%${rainWhen ? ' around ' + rainWhen : ''}` : '', th ? `thunder up to ${Math.round(d.thunder)}%` : '',
      d.windMax != null ? `wind ${Math.round(d.windMin)} to ${Math.round(d.windMax)} miles per hour${d.windFromDeg != null ? ' from ' + compass(d.windFromDeg) : ''}` : '',
      d.gust ? `gusts to ${Math.round(d.gust.v)}` : ''].filter(Boolean).join(', ');
    return `<div class="wxd-d" role="listitem" aria-label="${esc(words)}">`
      + `<span class="wxd-t">${name}</span>`
      + `<span class="wxd-c">${wxIcon(d.cond, d.night)}<span class="wxd-cw">${esc(d.cond || '')}</span></span>`
      + `<span class="wxd-n wxd-hl">${deg(d.hiF)}<i>${deg(d.loF)}</i></span>`
      + `<span class="wxd-n wxd-p${d.pop && d.pop.v >= 30 ? ' wet' : ''}"><span>${d.pop ? pct(d.pop.v) : '–'}${th ? '<i class="wxd-th">⚡</i>' : ''}</span>${rainWhen ? `<small>${rainWhen}</small>` : ''}</span>`
      + `<span class="wxd-n wxd-w">${d.windMax == null ? '–' : `${d.windFromDeg != null && d.windMax >= 1 ? compass(d.windFromDeg) + ' ' : ''}${Math.round(d.windMin)}–${Math.round(d.windMax)}`}</span>`
      + `<span class="wxd-n wxd-g">${d.gust ? mph(d.gust.v) : '–'}</span></div>`;
  }).join('');
  return '<div class="wxd-head wxd-dhead" aria-hidden="true"><span>Day</span><span>Sky</span><span>Hi <i>Lo</i></span><span>Rain</span><span>Wind <i>mph</i></span><span>Gusts</span></div>'
    + `<div class="wxd-rows" role="list" aria-label="Daily forecast">${body}</div>`
    + '<p class="wxd-src">NWS forecast for this beach · rain: the day\'s highest chance and when · wind: lowest–highest, from the direction at its strongest · Today: the rest of the day</p>';
}
