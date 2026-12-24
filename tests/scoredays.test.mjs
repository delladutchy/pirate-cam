// The Score card's days: under the score and the best time, the next six days' best scores, each with its date.
// (They replaced the card's three-day graph of 24 Dec 2026; the Score sheet's own Week graph keeps its dated labels.)
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createDayGraph, dayLabelFor } from '../js/ui/daygraph.js';
import { createDayCards, WEEK_DAYS } from '../js/ui/week.js';
import { forecastDays } from '../js/engine/days.js';

const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const HOUR = 3600e3, Q = 15 * 60e3;

// ---------- the day tiles ----------
const fakeRow = () => ({ innerHTML: '', addEventListener() {}, querySelectorAll: () => [], querySelector: () => null });
/** A spotOutlook()-shaped week from `nowIso`: scores[i] is day i's best (null: no complete forecast). */
function week(nowIso, scores, { todayOver = false, top = 2 } = {}) {
  const days = forecastDays([], new Date(nowIso), 7);
  return {
    days: days.map((day, i) => ({ day, best: scores[i] == null ? null : { spot: { id: 'dewey' }, sample: {}, w: {
      bestScore: scores[i], label: 'GOOD', tone: 'good', bestT: new Date(+day.start + 12 * HOUR), start: new Date(+day.start + 11 * HOUR), end: new Date(+day.start + 13 * HOUR) } } })),
    top: { dayIndex: top }, todayOver, single: true,
  };
}
const tiles = html => [...html.matchAll(/<button[^>]*class="pd-day[^"]*"[^>]*data-wday="(\d)"[^>]*>([\s\S]*?)<\/button>/g)]
  .map(m => ({ i: +m[1], text: m[2].replace(/<i[^>]*>★<\/i>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }));

test('six days: in the evening, tomorrow and the five after it, each with its weekday, best score and date', () => {
  assert.equal(WEEK_DAYS, 6);
  const el = fakeRow(), c = createDayCards(el, { onPick() {} });
  c.render(week('2026-12-24T23:00:00Z', [null, 1.0, 8.8, 9.2, 3.2, 9.0, 4.1], { todayOver: true }));   // Thursday 6 PM in Delaware
  assert.deepEqual(tiles(el.innerHTML).map(t => t.text), ['Fri 1.0 Dec 25', 'Sat 8.8 Dec 26', 'Sun 9.2 Dec 27', 'Mon 3.2 Dec 28', 'Tue 9.0 Dec 29', 'Wed 4.1 Dec 30']);
});

test('six days during the day: today and the next five; a seventh day is left out', () => {
  const el = fakeRow(), c = createDayCards(el, { onPick() {} });
  c.render(week('2026-12-24T15:00:00Z', [3.0, 1.0, 8.8, 9.2, 3.2, 9.0, 4.1]));   // Thursday 10 AM
  const T = tiles(el.innerHTML);
  assert.deepEqual(T.map(t => t.i), [0, 1, 2, 3, 4, 5]);
  assert.equal(T[0].text, 'Today 3.0 Dec 24');
  assert.match(el.innerHTML, /aria-label="Tomorrow, Dec 25: best 1\.0/);   // spoken with the date too
});

test('a day without a complete forecast still shows its day and date, with a dash, never a guessed score', () => {
  const el = fakeRow(), c = createDayCards(el, { onPick() {} });
  c.render(week('2026-12-24T15:00:00Z', [3.0, 1.0, null, 9.2, 3.2, 9.0]));
  const sat = tiles(el.innerHTML).find(t => t.i === 2);
  assert.equal(sat.text, 'Sat – Dec 26');
  assert.match(el.innerHTML, /data-wday="2" disabled/);
});

test('while the forecast loads, six quiet tiles of the final size hold the row', () => {
  const el = fakeRow(), c = createDayCards(el, { onPick() {} });
  c.render(null, { pending: true });
  assert.equal((el.innerHTML.match(/class="pd-day pd-skel"/g) || []).length, 6);
});

test('a beach without a Skim profile says it is not rated, instead of "no forecast"', () => {
  const el = fakeRow(), c = createDayCards(el, { onPick() {} });
  c.render(null, { unrated: true });
  assert.match(el.innerHTML, /No Skim days for this beach yet: it isn't rated\./);   // the card above already says "Not rated yet"
  assert.doesNotMatch(el.innerHTML, /No forecast/);
});

test('the page: the days sit in the Score card under the score and best time, one row of six, its height reserved', () => {
  const html = src('index.html'), css = src('css/app.css'), app = src('js/app.js');
  const card = html.slice(html.indexOf('id="scorePanel"'), html.indexOf('id="tidePanel"'));
  assert.match(card, /id="pcSel"[\s\S]*<div class="pd-row sx-days" id="cardDays" role="group" aria-label="[^"]+"><\/div>/);
  assert.doesNotMatch(html, /id="cardGraph"/, 'the three-day graph is gone from the card');
  const rule = css.match(/\.scorebox \.pd-row\.sx-days\{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /display:grid/); assert.match(rule, /grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(rule, /height:(\d+)px/, 'a fixed height: nothing moves when the days arrive');
  const h = +rule.match(/height:(\d+)px/)[1];
  const tile = css.match(/\.scorebox \.sx-days \.pd-day\{([^}]*)\}/)?.[1] || '';
  assert.match(tile, new RegExp(`height:${h}px`)); assert.match(tile, /z-index:2/);   // above the card's own button
  assert.match(tile, /touch-action:manipulation/, 'a swipe that starts on a day still scrolls the page');
  // one outlook, two rows: the card's and the Score sheet's, the same six across
  assert.match(html.slice(html.indexOf('id="scoreDetail"')), /<div class="pd-row sx-days" id="pcDays"/);
  assert.match(app, /createDayCards\(\$\('#cardDays'\), \{ onPick: pickWeekDay \}\)/);
  assert.match(app, /cardDays\.render\(outlook, /); assert.match(app, /cardDays\.mark\(/);
  assert.doesNotMatch(app, /cardGraph|drawCard|scheduleCard/);
  assert.doesNotMatch(src('js/ui/daygraph.js'), /compact|COMPACT_H|spanStart/);
});

// ---------- the Score sheet's graph (kept from 24 Dec) ----------
function fixture(nowIso, peak = 8) {
  const now = new Date(nowIso), t0 = Math.floor(+now / Q) * Q, timeline = [];
  for (let t = t0; t < t0 + 4 * 24 * HOUR; t += Q) {
    const etH = ((new Date(t).getUTCHours() - 5 + 24) % 24) + new Date(t).getUTCMinutes() / 60;
    const day = etH >= 7 && etH < 17;
    timeline.push({ t: new Date(t), score: +(1 + (peak - 1) * Math.max(0, Math.sin(Math.PI * (etH - 6) / 12)) ** 2).toFixed(2), skimmable: day, daylight: day });
  }
  const days = forecastDays(timeline, now);
  for (const d of days) d.view = { start: new Date(d.index === 0 ? Math.max(+d.start, Math.floor(+now / HOUR) * HOUR) : +d.start), end: d.end };
  return { now, timeline, days, cond: { now, timeline, daylight: [], skim: [], spot: { profile: {} }, score: {}, dayWindows: [] } };
}
function fakeEl(width = 342) {
  const stub = () => ({ style: {}, classList: { toggle() {} }, querySelector: () => stub(), setAttribute() {}, getBoundingClientRect: () => ({ left: 0, width }) });
  return { clientWidth: width, innerHTML: '', addEventListener() {}, querySelectorAll: () => [], querySelector: () => stub() };
}
const labels = html => [...html.matchAll(/<text x="([\d.]+)"[^>]*class="[^"]*dg-dayl[^"]*"[^>]*>([\s\S]*?)<\/text>/g)].map(m => ({ x: +m[1], text: m[2].replace(/<[^>]+>/g, '') }));

test('graph day labels say the weekday and the date when there is room, and shorten rather than collide', () => {
  const fri = { index: 1, label: 'Fri', sub: 'Dec 25' }, today = { index: 0, label: 'Today', sub: 'Dec 24' };
  assert.equal(dayLabelFor(fri, 120), 'Fri Dec 25');
  assert.equal(dayLabelFor(today, 120), 'Today Dec 24');
  assert.equal(dayLabelFor(fri, 50), 'Fri 25');
  assert.equal(dayLabelFor(today, 50), 'Today');
  assert.equal(dayLabelFor(fri, 28), 'Fri');
  assert.equal(dayLabelFor(fri, 12), '');
});

test('the Week graph in the Score sheet names its days with dates', () => {
  const { cond, days } = fixture('2026-12-24T11:00:00Z');
  const el = fakeEl(342), g = createDayGraph(el, { onPick() {} });
  g.render(cond, days[0], null, { start: days[0].view.start, end: days[3].end }, { days });
  const L = labels(el.innerHTML);
  assert.equal(L.length, 4);
  assert.match(L[0].text, /^Today/);
  L.slice(1).forEach((l, i) => assert.match(l.text, new RegExp(`\\b${25 + i}$`), l.text));
  assert.match(el.innerHTML, /role="slider"/);
});

test('a beach without a Skim profile says so once on the sheet graph, without a "No data" label on top of it', () => {
  const { cond, days } = fixture('2026-12-24T11:00:00Z');
  const unrated = { ...cond, score: { reason: 'not-configured' }, timeline: cond.timeline.map(s => ({ ...s, score: null })) };
  const el = fakeEl(342), g = createDayGraph(el, { onPick() {} });
  g.render(unrated, days[0], null, { start: days[0].view.start, end: days[2].end }, { days });
  assert.equal((el.innerHTML.match(/class="dg-note"/g) || []).length, 1);
  assert.match(el.innerHTML, />Not rated yet</);
  assert.doesNotMatch(el.innerHTML, />No data</);
});

test('the old card-graph test file is gone with the graph', () => assert.ok(!existsSync(new URL('./scoregraph.test.mjs', import.meta.url))));
