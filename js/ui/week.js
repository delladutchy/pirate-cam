// The Score card's day chips. Only the days the forecast covers are shown; a day without a complete
// forecast says so (–), never guessed. Logic lives in engine/week.js; this only draws it and reports taps.
import { esc, time, short, compass } from './format.js';
import { conditionText } from '../engine/weather.js';
import { wxGlyph } from './wxicons.js';

const DOW = d => d.toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' });

/** Weather at a moment as plain words ("56° · Partly sunny · rain 30%") — the accessible text.
 *  Missing parts are left out, never guessed. */
export function weatherLine(s) {
  if (!s) return '';
  const bits = [];
  if (Number.isFinite(s.airF)) bits.push(`${Math.round(s.airF)}°`);
  const c = conditionText(s.sky, s.wx);
  if (c) bits.push(c);
  if (Number.isFinite(s.pop) && s.pop >= 20) bits.push(`rain ${Math.round(s.pop)}%`);
  return bits.join(' · ');
}

/** The same weather drawn as one compact row: "[symbol] 58° 94%". The condition word is shown
 *  only when there's no symbol for it (unknown category). */
export function weatherHTML(s) {
  if (!s) return '';
  const c = conditionText(s.sky, s.wx);
  const t = Number.isFinite(s.airF) ? `<span class="wk-temp">${Math.round(s.airF)}°</span>` : '';
  const pop = Number.isFinite(s.pop) && s.pop >= 20 ? `<span class="wk-pop">${Math.round(s.pop)}%</span>` : '';
  if (!t && !c) return '';
  const g = c ? wxGlyph(c) : '';
  return `${g || (c ? `<span class="wk-cond">${esc(c)}</span>` : '')}${t}${pop}`;
}

// ---------------- day chips (inside the Score card's forecast) ----------------
// One small tile per forecast day for the beach being viewed: the day, its best score (same tones as
// everywhere) and its date; the waves, wind and best window at that time are in its spoken label and shown
// on the card once it is picked. Six days, on the Score card and in the Score sheet. Tapping a tile selects
// that day's best time, which moves the score, the maps and Ocean Metrics with it (app.js setTime).
const cmp = compass;
/** "7–10a", "11a–2p" — the session window, compact, to whole hours (start down, end up). */
export function windowText(a, b) {
  const H = 3600e3, a0 = new Date(Math.floor(+a / H) * H), b0 = new Date(Math.ceil(+b / H) * H);
  const p = d => { const s = short(d); return { h: s.slice(0, -1), m: s.slice(-1) }; };
  const x = p(a0), y = p(b0);
  return x.m === y.m ? `${x.h}–${y.h}${y.m}` : `${x.h}${x.m}–${y.h}${y.m}`;
}

/** How many days the rows show: the Score card's and the Score sheet's. */
export const WEEK_DAYS = 6;

export function createDayCards(el, { onPick }) {
  el.addEventListener('click', e => { const b = e.target.closest('[data-wday]'); if (b && !b.disabled) onPick(+b.dataset.wday); });
  /** outlook: spotOutlook() or null; sel: selected day index; live: Now is selected; unrated: the beach has no Skim profile */
  function render(outlook, { pending = false, sel = null, live = false, unrated = false } = {}) {
    // still loading: quiet placeholder tiles of the final size (nothing jumps when the week arrives)
    if (pending && !outlook?.days?.some(d => d.best)) { el.innerHTML = '<span class="sr-only" role="status">Loading the week…</span>' + '<span class="pd-day pd-skel" aria-hidden="true"></span>'.repeat(WEEK_DAYS); return; }
    if (!outlook) { el.innerHTML = `<p class="na pd-msg">${unrated ? 'No Skim days for this beach yet: it isn\'t rated.' : 'No forecast for this beach right now.'}</p>`; return; }
    let last = outlook.days.length - 1;
    while (last > 0 && !outlook.days[last].best) last--;
    const top = outlook.top;
    // today (unless its skim hours are over) and the days after it, up to the last with a forecast: six at most
    const shown = outlook.days.map((d, i) => i).filter(i => i <= last && !(i === 0 && outlook.todayOver && !outlook.days[0].best)).slice(0, WEEK_DAYS);
    el.innerHTML = shown.map(i => {
      const d = outlook.days[i];
      const label = i === 0 ? 'Today' : DOW(d.day.start), date = `<span class="pd-dt">${esc(d.day.sub)}</span>`, said = `${d.day.long}, ${d.day.sub}`;
      const on = sel === i ? ' on' : '';
      const b = d.best;
      if (!b) return `<button type="button" class="pd-day none${on}" data-wday="${i}" disabled aria-label="${esc(said)}: ${pending ? 'loading' : 'no complete forecast yet'}"><span class="pd-dn">${label}</span><b class="pd-sc">${pending ? '…' : '–'}</b>${date}</button>`;
      const s = b.sample || {}, w = s.wind, wv = s.waves;
      const low = s.confidence === 'low', isTop = top && top.dayIndex === i;
      const win = b.w.start && b.w.end ? windowText(b.w.start, b.w.end) : short(b.w.bestT);
      const aria = `${said}: best ${b.w.bestScore.toFixed(1)} ${b.w.label}, ${win}; waves ${wv?.ft?.toFixed(1) ?? 'unknown'} feet; wind ${w ? `${Math.round(w.mph)} miles per hour from ${cmp(w.fromDeg)}` : 'unknown'}${low ? '; lower confidence' : ''}${isTop ? '; best day this week' : ''}`;
      return `<button type="button" class="pd-day tone-${b.w.tone}${on}${low ? ' low' : ''}${isTop ? ' top' : ''}" data-wday="${i}" aria-label="${esc(aria)}" aria-pressed="${sel === i}" title="Best ${esc(win)}">`
        + `<span class="pd-dn">${label}${isTop ? '<i class="pd-star" aria-hidden="true">★</i>' : ''}</span>`
        + `<b class="pd-sc">${b.w.bestScore.toFixed(1)}</b>${date}</button>`;
    }).join('');
    mark(sel, live);
  }
  /** highlight the selected day (and keep it in view) without rebuilding */
  function mark(sel, live) {
    for (const b of el.querySelectorAll('.pd-day')) { const on = +b.dataset.wday === sel; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    const onEl = el.querySelector('.pd-day.on');
    if (onEl) { const l = onEl.offsetLeft - el.offsetLeft, r = l + onEl.offsetWidth; if (l < el.scrollLeft) el.scrollTo({ left: l - 12, behavior: 'smooth' }); else if (r > el.scrollLeft + el.clientWidth) el.scrollTo({ left: r - el.clientWidth + 12, behavior: 'smooth' }); }
  }
  return { render, mark };
}
