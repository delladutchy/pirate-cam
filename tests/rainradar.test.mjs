// The Weather card's rain answer and radar: plain words to the hour (never minutes), and radar that is
// centred on the beach, kept out of the launch bundle, and fetched only when the rain outlook is opened.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rainSummary } from '../js/ui/wxdash.js';
import { viewFor, scaleBar, project, ZOOMS } from '../js/ui/wxradar.js';
import { moduleGraph } from './helpers/modgraph.mjs';

const H = 3600e3;
const NOW = Date.UTC(2026, 11, 22, 17, 20); // 12:20 PM in Delaware
const start = Math.floor(NOW / H) * H;      // this hour, 12 PM
const rowsOf = pops => pops.map((pop, i) => ({ t: new Date(start + i * H), pop }));
const MINUTES = /\b\d{1,2}:\d\d\b|\bminutes?\b|\bmin\b/i;

test('rain answer: rain unlikely says until when, not the number again (the ring shows it)', () => {
  const r = rainSummary(rowsOf(Array(24).fill(3)), NOW);
  assert.equal(r.head, 'Rain unlikely');
  assert.equal(r.sub, 'Through 12 PM tomorrow');
  assert.equal(Math.round(r.chance), 3);
});

test('rain answer: a low chance names the hour of the highest one', () => {
  const pops = Array(24).fill(5); pops[4] = 30;
  const r = rainSummary(rowsOf(pops), NOW);
  assert.equal(r.head, 'Low chance of rain');
  assert.equal(r.sub, 'Highest around 4 PM');
});

test('rain answer: the first hour at 40 % or more, to the hour, then when it becomes likely', () => {
  const pops = Array(24).fill(10); pops[7] = 45; pops[8] = 55; pops[9] = 80; pops[10] = 90;
  const r = rainSummary(rowsOf(pops), NOW);
  assert.equal(r.head, 'Rain possible from around 7 PM');
  assert.equal(r.sub, 'Likely by around 9 PM');
  assert.equal(Math.round(r.chance), 90);
  for (const s of [r.head, r.sub]) assert.doesNotMatch(s, MINUTES);
});

test('rain answer: rain already likely this hour, and past midnight says tomorrow', () => {
  const now = rainSummary(rowsOf([70, 60, 30, ...Array(21).fill(5)]), NOW);
  assert.equal(now.head, 'Rain likely now');
  assert.equal(now.sub, 'Highest chance this hour');
  const late = Array(24).fill(0); late[14] = 50; // 2 AM
  assert.equal(rainSummary(rowsOf(late), NOW).head, 'Rain possible from around 2 AM tomorrow');
});

test('rain answer: no hourly chances → says so', () => {
  assert.equal(rainSummary(rowsOf(Array(24).fill(null)), NOW).head, 'Rain outlook not available');
  assert.equal(rainSummary([], NOW).chance, null);
});

test('radar view is centred on the beach and scaled to the box', () => {
  const lat = 38.69, lon = -75.07, v = viewFor(lat, lon, ZOOMS.near, 320, 224);
  const [cx, cy] = project(lat, lon);
  assert.ok(Math.abs((v.bbox[0] + v.bbox[2]) / 2 - cx) < 1e-6 && Math.abs((v.bbox[1] + v.bbox[3]) / 2 - cy) < 1e-6, 'centre = the beach');
  assert.ok(Math.abs((v.bbox[2] - v.bbox[0]) / (v.bbox[3] - v.bbox[1]) - 320 / 224) < 1e-9, 'same shape as the box');
  const miles = (320 * v.groundRes) / 1609.344;
  assert.ok(miles > 60 && miles < 110, `Nearby ≈ 85 mi across (${miles.toFixed(0)})`);
  const wide = viewFor(lat, lon, ZOOMS.region, 320, 224);
  assert.ok((320 * wide.groundRes) / 1609.344 > 150, 'Region shows the approaches');
  const s = scaleBar(v);
  assert.ok(s.px > 0 && s.px <= 320 * 0.3 && [1, 2, 5, 10, 20, 25, 50, 100].includes(s.mi));
});

test('radar code is not in the launch bundle and is fetched only when the rain outlook opens', () => {
  const graph = moduleGraph();
  assert.ok(!graph.includes('/js/ui/wxradar.js'), 'wxradar.js is not statically imported');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('wxradar.js'), 'and not preloaded');
  const dash = readFileSync(new URL('../js/ui/wxdash.js', import.meta.url), 'utf8');
  assert.match(dash, /import\('\.\/wxradar\.js'\)/, 'loaded with a dynamic import');
  assert.match(dash, /if \(!rainOpen \|\| !slot \|\| !spotNow\) \{ radar\?\.hide\(\); return; \}/, '…only while the rain outlook is open');
});
