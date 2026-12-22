// The Score card's words (ui/forecastbar.js) and the Weather section's rain timing (ui/wxdash.js).
import test from 'node:test'; import assert from 'node:assert/strict';
import { windowWords, bestText, dayWord, verdictWord } from '../js/ui/forecastbar.js';
import { aroundHour } from '../js/ui/wxdash.js';

const et = s => new Date(s); // ISO with offset
const NOW = et('2026-12-22T09:20:00-05:00');

test('best time: whole hours, AM/PM spelled out, and the day it is on', () => {
  assert.equal(windowWords(et('2026-12-22T07:00:00-05:00'), et('2026-12-22T10:00:00-05:00')), '7–10 AM');
  assert.equal(windowWords(et('2026-12-22T11:15:00-05:00'), et('2026-12-22T13:30:00-05:00')), '11 AM–2 PM');
  assert.equal(windowWords(et('2026-12-22T13:00:00-05:00'), et('2026-12-22T16:00:00-05:00')), '1–4 PM');
  assert.equal(dayWord(et('2026-12-22T15:00:00-05:00'), NOW), 'today');
  assert.equal(dayWord(et('2026-12-23T08:00:00-05:00'), NOW), 'tomorrow');
  assert.equal(dayWord(et('2026-12-25T08:00:00-05:00'), NOW), 'Fri');
  const w = { start: et('2026-12-23T07:00:00-05:00'), end: et('2026-12-23T10:00:00-05:00'), bestT: et('2026-12-23T08:00:00-05:00') };
  assert.equal(bestText(w, NOW, NOW), 'tomorrow 7–10 AM');
  // Now inside the window: "now until …" — a later time inside the same window names the window instead
  const live = { start: et('2026-12-22T08:00:00-05:00'), end: et('2026-12-22T11:00:00-05:00'), bestT: et('2026-12-22T09:00:00-05:00') };
  assert.equal(bestText(live, NOW, NOW), 'now until 11 AM');
  assert.equal(bestText(live, et('2026-12-22T10:00:00-05:00'), NOW), 'today 8–11 AM');
  assert.equal(bestText(null, NOW, NOW), '');
});

test('verdict: one word from the Go/Wait advice; none where the rating already says it', () => {
  assert.equal(verdictWord({ kind: 'go' }), 'Go now');
  assert.equal(verdictWord({ kind: 'wait' }), 'Wait');
  assert.equal(verdictWord({ kind: 'later' }), 'Better later');
  assert.equal(verdictWord({ kind: 'weaken' }), 'Past the best');
  assert.equal(verdictWord({ kind: 'dark' }), 'Night');
  for (const kind of ['poor', 'none', 'nodata']) assert.equal(verdictWord({ kind }), '', kind);
  assert.equal(verdictWord({ kind: 'poor' }, { isNow: false }), 'Poor all day', 'a picked time is only poor when its whole day is');
  assert.equal(verdictWord(null), '', 'other sports: no Go/Wait advice');
});

test('rain timing is to the hour, never the minute (the NWS grid is hourly)', () => {
  assert.equal(aroundHour(et('2026-12-22T19:00:00-05:00'), +NOW), '7 PM');
  assert.equal(aroundHour(et('2026-12-23T02:00:00-05:00'), +NOW), '2 AM tomorrow');
  assert.equal(aroundHour(et('2026-12-24T14:00:00-05:00'), +NOW), '2 PM Thu');
  assert.doesNotMatch(aroundHour(et('2026-12-22T19:00:00-05:00'), +NOW), /:/, 'no minutes');
});
