// The Score card's own forecast graph: the next three days under the score and the best time, always on the page.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDayGraph, spanStart, dayLabelFor, COMPACT_H } from '../js/ui/daygraph.js';
import { forecastDays } from '../js/engine/days.js';

const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const HOUR = 3600e3, Q = 15 * 60e3;

// a stand-in element: what createDayGraph reads and writes
function fakeEl(width = 342) {
  const stub = () => ({ style: {}, classList: { toggle() {} }, querySelector: () => stub(), setAttribute() {}, getBoundingClientRect: () => ({ left: 0, width }) });
  return { clientWidth: width, innerHTML: '', addEventListener() {}, querySelectorAll: () => [], querySelector: () => stub() };
}
// Delaware forecast from `now` for four days: day hours 7 AM–5 PM (ET = UTC−5 in December), peaking at noon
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
const labels = html => [...html.matchAll(/<text[^>]*class="[^"]*dg-dayl[^"]*"[^>]*x="([\d.]+)"[^>]*>([\s\S]*?)<\/text>|<text[^>]*x="([\d.]+)"[^>]*class="[^"]*dg-dayl[^"]*"[^>]*>([\s\S]*?)<\/text>/g)]
  .map(m => ({ x: +(m[1] ?? m[3]), text: (m[2] ?? m[4]).replace(/<[^>]+>/g, '') }));
const seps = html => [...html.matchAll(/<line x1="([\d.]+)"[^>]*class="dg-daysep"/g)].map(m => +m[1]);

test('the card graph spans three days: from the day it opens on, moving only when the chosen day leaves them', () => {
  // home = the day the card opens on (today, or tomorrow once today's skim hours are over)
  for (const i of [0, 1, 2]) assert.equal(spanStart(0, i, 7), 0, `day ${i}`);
  assert.equal(spanStart(0, 3, 7), 2);   // a later day: it is shown in the middle of the three
  assert.equal(spanStart(0, 6, 7), 4);   // never past the end of the forecast
  for (const i of [1, 2, 3]) assert.equal(spanStart(1, i, 7), 1, `evening, day ${i}`);
  assert.equal(spanStart(1, 0, 7), 0);   // "Now" asked for in the evening: today is shown
  assert.equal(spanStart(0, 1, 2), 0);   // fewer than three forecast days
});

test('day labels say the weekday and the date when there is room, and shorten rather than collide', () => {
  const fri = { index: 1, label: 'Fri', sub: 'Dec 25' }, today = { index: 0, label: 'Today', sub: 'Dec 24' };
  assert.equal(dayLabelFor(fri, 120), 'Fri Dec 25');
  assert.equal(dayLabelFor(today, 120), 'Today Dec 24');
  assert.equal(dayLabelFor(fri, 50), 'Fri 25');
  assert.equal(dayLabelFor(today, 50), 'Today');
  assert.equal(dayLabelFor(fri, 28), 'Fri');
  assert.equal(dayLabelFor(fri, 12), '');
});

test('the card graph: compact, fixed height, a 0–10 scale, each day named with its date under its own hours', () => {
  const { cond, days } = fixture('2026-12-24T11:00:00Z');   // 6 AM in Delaware
  const el = fakeEl(342), g = createDayGraph(el, { compact: true });
  g.render(cond, days[0], null, { start: days[0].view.start, end: days[2].end }, { days });
  const svg = el.innerHTML;
  assert.match(svg, new RegExp(`<svg class="daygraph[^"]*"[^>]* height="${COMPACT_H}"`));
  assert.ok(COMPACT_H <= 100, 'compact on a phone');
  assert.match(svg, /<svg[^>]*aria-hidden="true"/);           // the card's own button speaks for it
  assert.doesNotMatch(svg, /role="slider"|tabindex/);
  assert.doesNotMatch(svg, /dg-ymax|dg-bestlbl/);              // no axis numbers or words inside a glance
  const L = labels(svg), S = seps(svg);
  assert.deepEqual(L.map(l => l.text), ['Today Dec 24', 'Fri Dec 25', 'Sat Dec 26']);
  assert.equal(S.length, 2);
  assert.ok(L[0].x < S[0] && S[0] < L[1].x && L[1].x < S[1] && S[1] < L[2].x, 'each label sits between its own day lines');
});

test('the card graph keeps one scale: a poor stretch stays low instead of filling the graph', () => {
  const { cond, days } = fixture('2026-12-24T11:00:00Z', 2.5);
  const el = fakeEl(342), g = createDayGraph(el, { compact: true });
  g.render(cond, days[0], null, { start: days[0].view.start, end: days[2].end }, { days });
  const ys = [...el.innerHTML.matchAll(/<polyline points="([^"]+)"/g)].flatMap(m => m[1].split(' ').map(p => +p.split(',')[1]));
  assert.ok(Math.min(...ys) > COMPACT_H / 2, `2.5 out of 10 sits in the lower half (top of the line at ${Math.min(...ys)})`);
});

test('the Week graph in the Score sheet names its days with dates too', () => {
  const { cond, days } = fixture('2026-12-24T11:00:00Z');
  const el = fakeEl(342), g = createDayGraph(el, { onPick() {} });
  g.render(cond, days[0], null, { start: days[0].view.start, end: days[3].end }, { days });
  const L = labels(el.innerHTML);
  assert.equal(L.length, 4);
  assert.match(L[0].text, /^Today/);                            // today starts at the current hour: its date only when it fits
  L.slice(1).forEach((l, i) => assert.match(l.text, new RegExp(`\\b${25 + i}$`), l.text));
  assert.match(el.innerHTML, /role="slider"/);                  // the sheet's graph is still the one you drag
});

test('the page: the graph sits in the Score card under the score and best time, its height reserved before it is drawn', () => {
  const html = src('index.html'), css = src('css/app.css'), app = src('js/app.js');
  const card = html.slice(html.indexOf('id="scorePanel"'), html.indexOf('id="tidePanel"'));
  assert.match(card, /id="pcSel"[\s\S]*<div class="sx-graph" id="cardGraph" aria-hidden="true"><\/div>/);
  assert.match(css, new RegExp(`\\.sx-graph\\{[^}]*height:${COMPACT_H}px`));
  assert.match(app, /createDayGraph\(\$\('#cardGraph'\), \{ compact: true \}\)/);
  // drawn whether or not the sheet is open, but only once launch work is done (never ahead of the camera)
  assert.match(app, /function drawCard\(/);
  assert.match(app, /requestIdleCallback\(drawCard/);
  // …after the camera has started: its page loaded (Angelcam, YouTube) or its stream playing (Inlet), or a few seconds at most
  assert.match(app, /attributeFilter: \['data-cam-state'\]/);
  assert.match(app, /\/\^\(loaded\|playing\)\$\/\.test\(\$\('#media'\)\.dataset\.camState/);
  // a tap on the graph opens the details at the time tapped
  assert.match(app, /cardGraph\.timeAt\(e\.clientX\)/);
});

test('the card graph keeps the curve and the time marker clear of the card edges', () => {
  const { cond, days } = fixture('2026-12-24T11:00:00Z');
  const el = fakeEl(342), g = createDayGraph(el, { compact: true });
  g.render(cond, days[0], null, { start: days[0].view.start, end: days[2].end }, { days });
  const xs = [...el.innerHTML.matchAll(/<polyline points="([^"]+)"/g)].flatMap(m => m[1].split(' ').map(p => +p.split(',')[0]));
  assert.ok(Math.min(...xs) >= 7 && Math.max(...xs) <= 342 - 7, `curve from ${Math.min(...xs)} to ${Math.max(...xs)} (the marker's dot is 6 px wide each side)`);
});

test('a beach without a Skim profile says so once on the graph, without a "No data" label on top of it', () => {
  const { cond, days } = fixture('2026-12-24T11:00:00Z');
  const unrated = { ...cond, score: { reason: 'not-configured' }, timeline: cond.timeline.map(s => ({ ...s, score: null })) };
  for (const compact of [true, false]) {
    const el = fakeEl(342), g = createDayGraph(el, { compact, onPick() {} });
    g.render(unrated, days[0], null, { start: days[0].view.start, end: days[2].end }, { days });
    assert.equal((el.innerHTML.match(/class="dg-note"/g) || []).length, 1, `${compact ? 'card' : 'sheet'}: one note`);
    assert.match(el.innerHTML, />Not rated yet</);
    assert.doesNotMatch(el.innerHTML, />No data</);
  }
});
