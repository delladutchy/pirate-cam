// PirateCast — the selected day's (or 5 days') Pirate Score or wave graph (Delaware time; today
// from the current hour): one continuous line through day and night. Night (outside 1 h before
// sunrise → 1 h after sunset) keeps its real score, drawn muted on a darker ground with a small
// moon; sunrise and sunset are marked. Only genuinely missing forecast data leaves a gap, marked
// "No data". A draggable marker and (optionally) a slim time-aligned weather row underneath. Holds no selection
// of its own: it draws the app's shared selected time and reports picks.
// - Color follows the existing score labels: ≥ 7 (GOOD and above) green, 5–6.9 (MAYBE/DECENT)
//   amber, < 5 (POOR) muted red.
// - Time already past and time without forecast data are shown as such — never filled in.
// - Drag (mouse or finger) or tap anywhere on the graph; ← → keys step 15 min / 1 h.
import { hour, short, time } from './format.js';
import { conditionText } from '../engine/weather.js';
import { windowQuality } from '../engine/recommend.js';
import { surfaceQuality, SURFACE } from '../engine/surface.js';
import { wxIcon } from './wxicons.js';
import { RATING_SCALE } from '../engine/contract.js';
const MIN_GOOD = RATING_SCALE.find(r => r.rating === 'good').min, MIN_FAIR = RATING_SCALE.find(r => r.rating === 'fair').min;

const HOUR = 3600e3;
// green = GOOD or better, amber = FAIR, red = POOR — the one rating scale (engine/contract.js)
export const band = s => (s >= MIN_GOOD ? 'g' : s >= MIN_FAIR ? 'a' : 'r');

/** Whole hours inside [a, b] for the weather row, spaced so cells never crowd: every hour when
 *  there is room, else every 2, 3, 4 or 6 h on matching clock hours (8, 10, 12… / 9, 12, 15…).
 *  With `has(t)` (is there forecast weather at t?), only hours with data are used — late in the
 *  day, when few hours remain, every remaining hour is shown rather than none. */
export function weatherHours(a, b, width, has = null) {
  const span = (b - a) / HOUR, pxh = width / Math.max(1, span);
  const all = [];
  for (let t = Math.ceil(a / HOUR) * HOUR; t < b; t += HOUR) all.push(t); // the end (next midnight) belongs to the next day
  const avail = has ? all.filter(has) : all;
  let step = [1, 2, 3, 4, 6, 12, 24].find(k => k * pxh >= 46) || 24;
  if (pxh < 92 && step < 2 && span > 4) step = 2; // the old rule: hourly only with ~92 px per hour
  if (step > 1 && has && avail.length && (avail.at(-1) - avail[0]) / HOUR * pxh < 3 * 92) step = 1; // a short stretch left: every hour
  if (step === 1) return avail;
  const hr = t => +new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(t));
  return avail.filter(t => (step === 24 ? hr(t) === 12 : hr(t) % step === 0)); // daily: noon
}

/** Weather for one forecast hour from the spot's own timeline (nearest 15-min sample at that
 *  hour). Missing values stay missing. */
export function weatherAt(timeline, t) {
  const s = timeline.find(x => Math.abs(x.t - t) < 8 * 60e3);
  if (!s) return null;
  const night = s.daylight === false, c = conditionText(s.sky, s.wx);
  return {
    t: new Date(t), night,
    temp: Number.isFinite(s.airF) ? Math.round(s.airF) : null,
    cond: night && c ? c.replace(/Sunny/, 'Clear') : c,
    pop: Number.isFinite(s.pop) ? Math.round(s.pop) : null,
  };
}

// fills fade downward, like the Ocean Metrics charts (one gradient per score band / surface colour)
const GRAD = (id, c, a = 0.42) => `<linearGradient id="dgf-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity="${a}"/><stop offset="1" stop-color="${c}" stop-opacity="0.03"/></linearGradient>`;
const GRADS = `<defs>${GRAD('g', '#6fcf97')}${GRAD('a', '#e3b35b')}${GRAD('r', '#c4776b')}${GRAD('c', '#6fcf97', 0.55)}${GRAD('f', '#5aa7e0', 0.55)}${GRAD('x', '#c4776b', 0.55)}${GRAD('n', '#7d8790', 0.45)}</defs>`;

/** The Score card's graph height (CSS reserves the same in .sx-graph, so drawing it never moves the page). */
export const COMPACT_H = 92;

/** The first of the `n` days the card graph shows. `home` is the day the card opens on (today, or tomorrow once
 *  today's skim hours are over), `i` the chosen time's day: the span stays put while that day is inside it, and
 *  otherwise shows it in the middle; never past the end of the forecast (`len` days). */
export function spanStart(home, i, len, n = 3) {
  const last = Math.max(0, len - n);
  if (i < home) return Math.min(i, last);
  if (i <= home + n - 1) return Math.min(home, last);
  return Math.max(0, Math.min(i - 1, last));
}

/** A day's label under its stretch of a multi-day graph, `px` wide: weekday and date ("Fri Dec 25") when they fit,
 *  then "Fri 25", then "Fri" — today is "Today Dec 24", else "Today" — and nothing rather than a collision. */
export function dayLabelFor(d, px) {
  const num = String(d.sub || '').split(' ').pop();
  const forms = d.index === 0 ? [`${d.label} ${d.sub}`, d.label] : [`${d.label} ${d.sub}`, `${d.label} ${num}`, d.label];
  return forms.find(f => f.length * 5.4 + 6 <= px) || '';   // ~5.4 px a character at the graph's 10–11 px type
}

/** opts.compact: the Score card's glance — fixed height, a fixed 0–10 scale, no axis numbers or words, not a
 *  control of its own (the card is one button: app.js maps a tap to a time with timeAt). */
export function createDayGraph(el, { onPick, compact = false } = {}) {
  let geo = null, drag = null;

  /** opts.mode: 'score' (Pirate Score) | 'waves' (NWPS wave height, coloured by estimated
   *  surface quality). range may be one day or several (5 Days). */
  function render(cond, day, selT, range, opts = {}) {
    const mode = opts.mode === 'waves' ? 'waves' : 'score';
    const W = Math.max(compact ? 200 : 300, Math.round(el.clientWidth || 640)), H = compact ? COMPACT_H : W < 500 ? 170 : 196; // ~150 px of graph on a phone
    const padL = compact ? 8 : opts.mode === 'waves' ? 24 : 18, padR = compact ? 8 : 2,   // the card: room for the marker's dot at either end
      top = compact ? 4 : 12, bottom = compact ? 20 : 18, base = H - bottom;
    if (!range) {
      el.innerHTML = `<p class="na">No forecast hours on this day.</p>`;
      geo = null; return;
    }
    const t0 = range.start.getTime(), t1 = range.end.getTime(), span = t1 - t0, multi = span > 36 * HOUR;
    const X = t => padL + (t - t0) / span * (W - padL - padR);
    const pts = cond.timeline.filter(s => s.t >= range.start && s.t < range.end);
    const nowMs = cond.now.getTime();
    const suns = (cond.daylight || []).filter(r => r.sunset.getTime() >= t0 && r.sunrise.getTime() <= t1);
    const usefuls = (cond.skim || []).filter(r => r.end.getTime() >= t0 && r.start.getTime() <= t1); // day hours (the rest is night)
    const scored = s => s.score != null; // every hour with data, day or night
    const isNight = s => s.skimmable === false;
    // The vertical scale fits what is shown (labelled, always from 0), so small days aren't a flat line
    // along the bottom: Pirate Score 0–4 at least (up to 0–10); waves 0–1.5 ft at least.
    const wv = s => (s.waves && Number.isFinite(s.waves.ft) ? s.waves.ft : null);
    const top0 = Math.max(0, ...pts.map(mode === 'waves' ? wv : s => (scored(s) ? s.score : null)).filter(v => v != null));
    const nice = v => (v <= 3 ? Math.ceil(v * 2) / 2 : Math.ceil(v));
    const wMax = Math.max(1.5, nice(top0 * 1.3));
    const sMax = Math.min(10, Math.max(4, 2 * Math.ceil((top0 + 1.5) / 2)));   // even: 4, 6, 8 or 10
    const yMax = mode === 'waves' ? wMax : compact ? 10 : sMax;   // the card: one scale, so a poor stretch stays low
    const Y = v => top + (1 - Math.min(v, yMax) / yMax) * (base - top);
    const face = cond.spot.profile?.shoreFacingDeg ?? null;
    const surf = s => surfaceQuality(face, s.wind, s.waves)?.cls || 'none';

    const what = mode === 'waves' ? 'Nearshore wave height (NOAA NWPS), coloured by estimated surface quality' : 'Pirate Score, 0 to 10; night is shaded';
    let svg = compact ? `<svg class="daygraph dg-compact" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true" focusable="false">`
      : `<svg class="daygraph${mode === 'waves' ? ' waves' : ''}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="slider" tabindex="0" aria-label="${what} — drag or use arrow keys to choose any time">`;
    svg += GRADS;
    svg += `<rect x="${padL}" y="${top}" width="${W - padL - padR}" height="${base - top}" class="dg-day"/>`;
    // night (outside the PirateCast day hours): a darker ground and a small moon — the line goes on
    const nights = [];
    const night = (a, b) => { const x0 = X(Math.max(t0, a)), x1 = X(Math.min(t1, b)); if (x1 > x0 + 0.5) { svg += `<rect x="${x0}" y="${top}" width="${x1 - x0}" height="${base - top}" class="dg-night"/>`; nights.push([x0, x1]); } };
    let cur = t0;
    for (const u of usefuls) { night(cur, u.start.getTime()); cur = Math.max(cur, u.end.getTime()); }
    night(cur, t1);
    // sunrise and sunset: a faint line and a small label each (labels on a single day only)
    for (const sun of suns) for (const [t, k] of [[sun.sunrise, 'sunrise'], [sun.sunset, 'sunset']]) {
      if (t.getTime() < t0 || t.getTime() > t1) continue;
      const x = X(t.getTime());
      svg += `<line x1="${x}" x2="${x}" y1="${top}" y2="${base}" class="dg-sun"/>` + (multi ? '' : `<text x="${x + (k === 'sunrise' ? 3 : -3)}" y="${base - 4}" class="dg-suntxt" text-anchor="${k === 'sunrise' ? 'start' : 'end'}" aria-label="${k} ${time(t)}">${k === 'sunrise' ? '↑' : '↓'}${short(t)}</text>`);
    }
    // quiet guides: score 5 and 7, or a few wave heights
    const guides = mode === 'waves'
      ? [0.5, 1, 2, 3, 4, 6, 8, 10, 12, 15, 20].filter(v => v < wMax - 0.01).filter((v, i, a) => a.length <= 3 || v >= 1 && v % 2 === 0).slice(-3)
      : sMax >= 8 ? [MIN_FAIR, MIN_GOOD] : [2, 4, 6].filter(v => v < sMax);
    for (const v of compact ? [MIN_FAIR, MIN_GOOD] : guides) svg += `<line x1="${padL}" x2="${W - padR}" y1="${Y(v)}" y2="${Y(v)}" class="dg-guide major"/>` + (compact ? '' : `<text x="${padL - (Number.isInteger(v) ? 4 : 2)}" y="${Y(v) + 3.5}" class="dg-axis" text-anchor="end">${v}${mode === 'waves' ? '′' : ''}</text>`);
    // the top of the scale, so a stretched small day is never mistaken for a big one (the card's scale is always 0–10)
    if (!compact) svg += `<text x="${padL - 4}" y="${top + 7}" class="dg-axis dg-ymax" text-anchor="end">${yMax}${mode === 'waves' ? '′' : ''}</text>`;
    // past (today)
    if (nowMs > t0) { const a = X(Math.min(nowMs, t1)); svg += `<rect x="${padL}" y="${top}" width="${a - padL}" height="${base - top}" class="dg-past"/>`; }
    // genuinely missing forecast data (not night): shaded and labelled, never filled in
    const val = mode === 'waves' ? wv : s => (scored(s) ? s.score : null);
    const has = t => pts.some(x => Math.abs(x.t - t) < 8 * 60e3 && val(x) != null);
    const from = Math.max(t0, Math.ceil((nowMs - 15 * 60e3) / 9e5) * 9e5);
    let gapA = null;
    const gap = (a, b) => {
      if (b - a < 30 * 60e3) return;
      const x0 = X(a), x1 = X(Math.min(b, t1));
      svg += `<rect x="${x0}" y="${top}" width="${x1 - x0}" height="${base - top}" class="dg-nodata"/>`;
      if (x1 - x0 > 54 && !cond._pending?.length && cond.score?.reason !== 'not-configured') svg +=   // an unrated beach says so once, below
        `<text x="${(x0 + x1) / 2}" y="${(top + base) / 2 + 4}" class="dg-note" text-anchor="middle">No data</text>`;
    };
    for (let t = from; t <= t1; t += 9e5) { const ok = t < t1 && has(t); if (!ok && gapA == null) gapA = t; else if (ok && gapA != null) { gap(gapA, t); gapA = null; } }
    if (gapA != null) gap(gapA, t1);
    if (mode === 'score') {
      if (cond.score.reason === 'not-configured') svg += `<text x="${W / 2}" y="${(top + base) / 2}" class="dg-note" text-anchor="middle">Not rated yet</text>`;
      // each day's best window: "BEST" only when it is actually good; weaker days say what they are,
      // poor days get no band at all (on 5 Days: bands only, no words)
      const days = multi ? (opts.days || []).filter(d => d.end > range.start && d.start < range.end) : [day];
      for (const d of days) {
        const w = cond.dayWindows?.[d.index], q = windowQuality(w);
        if (!(w && w.start && q && q !== 'poor')) continue;
        const a = X(Math.max(w.start.getTime(), t0)), b = X(Math.min(w.end.getTime(), t1));
        const good = q === 'good' || q === 'decent', txt = good ? 'BEST' : 'BEST AVAILABLE';
        svg += `<rect x="${a}" y="${top}" width="${Math.max(2, b - a)}" height="${base - top}" class="dg-best${good ? '' : ' weak'}"/>`;
        if (!multi && !compact) { const c = (a + b) / 2, half = good ? 16 : 40; svg += `<text x="${Math.min(Math.max(c, padL + half), W - padR - half)}" y="${top + 10}" class="dg-bestlbl${good ? '' : ' weak'}" text-anchor="middle">${txt}</text>`; }
      }
    }
    // the curve: filled columns + line per 15-min segment, muted at night; gaps only where there is no value
    const cls0 = mode === 'waves' ? (p, q) => 'sf-' + (p.c === q.c ? p.c : p.c === 'none' ? q.c : p.c) : (p, q) => 'dg-' + band((p.v + q.v) / 2);
    const cls = (p, q) => cls0(p, q) + (p.n && q.n ? ' dn' : '');
    let seg = [];
    // each run of same-coloured steps is ONE filled shape (no seams between 15-min slices)
    const flush = () => {
      let i = 0;
      while (i < seg.length - 1) {
        const c = cls(seg[i], seg[i + 1]);
        let j = i + 1;
        while (j < seg.length - 1 && cls(seg[j], seg[j + 1]) === c) j++;
        const run = seg.slice(i, j + 1).map(p => `${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`);
        svg += `<path d="M${X(seg[i].t).toFixed(1)},${base}L${run.join('L')}L${X(seg[j].t).toFixed(1)},${base}Z" class="dg-fill ${c}"/>`;
        svg += `<polyline points="${run.join(' ')}" class="dg-line ${c}"/>`;
        i = j;
      }
      seg = [];
    };
    for (const s of pts) { const v = val(s); if (v == null) flush(); else seg.push({ t: s.t.getTime(), v, n: isNight(s), c: mode === 'waves' ? surf(s) : null }); }
    flush();
    // a small moon in each night stretch wide enough for it
    for (const [x0, x1] of nights) if (x1 - x0 >= 20) svg += `<g class="dg-moon" transform="translate(${((x0 + x1) / 2 - 5).toFixed(1)},${top + 4})"><path d="M6.6 1.4a3.8 3.8 0 1 0 2 6A3.3 3.3 0 0 1 6.6 1.4z"/></g>`;
    // time axis: whole hours on one day; on 5 Days, the days themselves
    if (multi) {
      for (const d of (opts.days || []).filter(d => d.end > range.start && d.start < range.end)) {
        const x = X(d.start.getTime());
        if (d.start.getTime() > t0) svg += `<line x1="${x}" x2="${x}" y1="${top}" y2="${base}" class="dg-daysep"/>`;
        // the day and its date, centred under that day's own stretch, so every peak is plainly that day's
        const a = Math.max(t0, d.start.getTime()), b = Math.min(t1, d.end.getTime()), mid = X(a / 2 + b / 2);
        const txt = dayLabelFor(d, X(b) - X(a) - 4);
        if (txt) svg += `<text x="${mid.toFixed(1)}" y="${H - 6}" class="dg-axis dg-dayl${d.index === day.index ? ' dg-edge' : ''}" data-day="${d.index}" text-anchor="middle"><tspan class="dg-wk">${d.label}</tspan>${txt.slice(d.label.length)}</text>`;
      }
    } else {
      const pxh = (W - padL - padR) / (span / HOUR), hstep = [1, 2, 3, 4, 6].find(k => k * pxh >= 36) || 6;
      svg += `<text x="${padL}" y="${H - 6}" class="dg-axis dg-edge" text-anchor="start">${short(range.start)}</text>`;
      svg += `<text x="${W - padR}" y="${H - 6}" class="dg-axis dg-edge" text-anchor="end">${short(range.end)}</text>`;
      for (let t = Math.ceil(t0 / HOUR) * HOUR; t < t1; t += HOUR) {
        const x = X(t);
        if (x - padL < 34 || W - padR - x < 34) continue;
        const h = new Date(t);
        if (hstep > 1 && +new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(h) % hstep) continue;
        svg += `<text x="${x}" y="${H - 6}" class="dg-axis" text-anchor="middle">${hour(h)}</text>`;
      }
    }
    if (nowMs >= t0 && nowMs <= t1) svg += `<line x1="${X(nowMs)}" x2="${X(nowMs)}" y1="${top}" y2="${base}" class="dg-now"/>`; // the dashed line and the shaded past say "now"; no label
    svg += `<g class="dg-marker"><line y1="${top}" y2="${base}"/><g class="dg-dot"><circle r="6"/></g></g></svg>`;

    // time-aligned weather row (NWS forecast for this spot's grid cell) — left out with { weather: false }
    // when the page shows the weather once, in its own section
    const wx = opts.weather === false ? [] : weatherHours(t0, t1, W - padL - padR, t => !!weatherAt(cond.timeline, t)).map(t => weatherAt(cond.timeline, t)).filter(Boolean);
    const any = wx.some(x => x.temp != null || x.cond);
    const row = opts.weather === false ? '' : !any ? '<div class="dg-wx none">Weather forecast not available for these hours</div>'
      : `<div class="dg-wx" aria-label="Weather by hour"><span class="wx-k" aria-hidden="true">Weather</span>${wx.map(x => {
        const pct = X(x.t.getTime()) / W * 100;
        const pop = x.pop != null && x.pop >= 10 ? `${x.pop}%` : '';
        const words = [x.cond || 'Weather not available', x.temp != null ? `${x.temp}°` : '', pop ? `rain ${pop}` : ''].filter(Boolean).join(', ');
        // symbol · temperature · rain chance; the NWS wording is the accessible name and tooltip
        return `<div class="wxc" style="left:${pct.toFixed(2)}%" data-t="${x.t.getTime()}" aria-label="${hour(x.t)}: ${words}">${wxIcon(x.cond, x.night)}<b>${x.temp != null ? x.temp + '°' : '–'}</b><span class="pp">${pop || '&nbsp;'}</span></div>`;
      }).join('')}</div>`;
    el.innerHTML = svg + row;
    // cells stay centred on their hour; one that would run past an edge is nudged just inside
    const rowW = el.clientWidth || W;
    for (const c of el.querySelectorAll('.wxc')) {
      const x = parseFloat(c.style.left) / 100 * rowW, half = c.offsetWidth / 2;
      const shift = x - half < 0 ? half - x : x + half > rowW ? rowW - x - half : 0;
      if (shift) c.style.transform = `translateX(calc(-50% + ${shift.toFixed(1)}px))`;
    }
    const valid = pts.filter(s => s.t.getTime() >= nowMs - 15 * 60e3);
    const firstPt = pts.length ? pts[0].t.getTime() : t0; // first 15-min step inside the window
    geo = { W, t0, t1, padL, padR, X, Y, base, pts, cond, val, mode, minT: Math.max(firstPt, nowMs), maxT: valid.length ? valid.at(-1).t.getTime() : firstPt };
    place(selT, true);
  }

  function place(selT, instant = false, day = null) {
    if (!geo) return;
    if (day) for (const a of el.querySelectorAll('.dg-dayl')) a.classList.toggle('dg-edge', +a.dataset.day === day.index); // 5 Days: the selected day's label
    const m = el.querySelector('.dg-marker');
    const t = (selT || geo.cond.now).getTime();
    const inRange = t >= geo.t0 && t <= geo.t1;
    // highlight the weather cell nearest the selected time. Cells are 1 h or 2 h apart and span the
    // graph, so a selection inside the graph always has one; an exact tie (3:30 between 3 PM and
    // 4 PM) goes to the earlier hour, whose forecast covers it
    let on = null, best = Infinity;
    for (const c of el.querySelectorAll('.wxc')) { const d = Math.abs(+c.dataset.t - t); if (d < best) { best = d; on = c; } }
    for (const c of el.querySelectorAll('.wxc')) c.classList.toggle('on', inRange && c === on);
    if (!inRange) { m.style.display = 'none'; return; }
    m.style.display = '';
    let near = null, d = Infinity;
    for (const s of geo.pts) { const x = Math.abs(s.t - t); if (x < d) { d = x; near = s; } }
    const v = near ? geo.val(near) : null, ok = v != null;
    const y = ok ? geo.Y(v) : geo.base;
    m.classList.toggle('instant', instant || !!drag);
    m.style.transform = `translateX(${geo.X(t)}px)`;
    m.querySelector('.dg-dot').style.transform = `translateY(${y}px)`;
    m.querySelector('.dg-dot').style.opacity = ok ? 1 : 0;
    el.querySelector('svg.daygraph').setAttribute('aria-valuetext', `${time(new Date(t))}${near && near.skimmable === false ? ', night' : ''}${!ok ? (geo.mode === 'waves' ? ', no wave forecast' : ', no score') : geo.mode === 'waves' ? `, waves ${v.toFixed(1)} feet${(() => { const q = surfaceQuality(geo.cond.spot.profile?.shoreFacingDeg ?? null, near.wind, near.waves); return q ? ', ' + SURFACE[q.cls].label.toLowerCase() + ' (estimated)' : ''; })()}` : ', Pirate Score ' + v.toFixed(1)}`);
  }

  const timeAt = clientX => {
    const r = el.querySelector('svg.daygraph').getBoundingClientRect();
    const x = (clientX - r.left) * (geo.W / r.width);
    const t = geo.t0 + (x - geo.padL) / (geo.W - geo.padL - geo.padR) * (geo.t1 - geo.t0);
    return new Date(Math.min(geo.maxT, Math.max(geo.minT, Math.round(t / 9e5) * 9e5)));
  };
  if (compact) return { render, place, timeAt: x => (geo ? timeAt(x) : null), get dragging() { return false; } };
  el.addEventListener('pointerdown', e => {
    if (!geo || !e.target.closest('svg.daygraph')) return;
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, active: e.pointerType === 'mouse' };
    if (drag.active) { el.querySelector('svg.daygraph').setPointerCapture(e.pointerId); onPick(timeAt(e.clientX), { dragging: true }); }
  });
  el.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.active) {
      const dx = Math.abs(e.clientX - drag.x0), dy = Math.abs(e.clientY - drag.y0);
      if (dx > 5 && dx > dy) { drag.active = true; el.querySelector('svg.daygraph').setPointerCapture(e.pointerId); } else return;
    }
    e.preventDefault();
    onPick(timeAt(e.clientX), { dragging: true });
  });
  let suppress = false;
  const end = e => { if (drag && e.pointerId === drag.id) { if (drag.active) { suppress = true; setTimeout(() => { suppress = false; }, 0); onPick(timeAt(e.clientX), { dragging: false }); } drag = null; } };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', () => { drag = null; });
  el.addEventListener('click', e => {
    if (!geo || suppress) return;
    const c = e.target.closest('.wxc');
    if (c) return onPick(new Date(Math.min(geo.maxT, Math.max(geo.minT, +c.dataset.t))), { dragging: false });
    if (e.target.closest('svg.daygraph')) onPick(timeAt(e.clientX), { dragging: false });
  });
  el.addEventListener('keydown', e => {
    if (!geo || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    onPick(null, { step: (e.shiftKey ? 1 : 0.25) * HOUR * (e.key === 'ArrowRight' ? 1 : -1) });
  });

  return { render, place, get dragging() { return !!drag?.active; } };
}
