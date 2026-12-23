// The simple Weather card (Dec 2026): temperature, sky, feels-like and one rain answer on the page; the
// forecast, rain and details open over the page; the map is a still preview until it is opened.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { rainSubLine, rainLevel, rainSummary } from '../js/ui/wxdash.js';
import { moduleGraph } from './helpers/modgraph.mjs';

const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const H = 3600e3, NOW = Date.UTC(2026, 11, 22, 17, 20), start = Math.floor(NOW / H) * H;
const rowsOf = pops => pops.map((pop, i) => ({ t: new Date(start + i * H), pop }));

test('rain on the card: the chance goes into the second line, once', () => {
  const low = Array(24).fill(5); low[4] = 30;
  assert.equal(rainSubLine(rainSummary(rowsOf(low), NOW)), 'Highest 30% around 4 PM');
  const now = Array(24).fill(10); now[0] = 70;
  const r = rainSummary(rowsOf(now), NOW);
  assert.equal(r.head, 'Rain likely now'); assert.equal(rainSubLine(r), '70% chance this hour');
  assert.equal(rainSubLine(rainSummary(rowsOf(Array(24).fill(3)), NOW)), 'Through 12 PM tomorrow');
  assert.equal(rainSubLine({ chance: null, sub: 'No NWS hourly rain chances right now' }), 'No NWS hourly rain chances right now');
});

test('the drop beside the answer: Apple minutes decide when present, else the NWS chance', () => {
  assert.equal(rainLevel({ minute: { kind: 'dry' }, chance: 90 }), 'dry');
  assert.equal(rainLevel({ minute: { kind: 'starting' }, chance: 5 }), 'hi');
  assert.deepEqual([null, 5, 20, 40, 60, 100].map(chance => rainLevel({ chance })), ['dry', 'dry', 'lo', 'md', 'hi', 'hi']);
});

test('the card has no tabs; temperature, rain and one Details control open sheets', () => {
  const s = src('js/ui/wxdash.js');
  assert.doesNotMatch(s, /wd-tabs|role="tab"|data-wd-tab/);
  for (const k of ['forecast', 'rain', 'details']) assert.match(s, new RegExp(`data-wd-open="?${k}`));
  assert.equal((s.match(/aria-label="Details: station readings and sources"/g) || []).length, 1);
  assert.match(s, /aria-haspopup="dialog"/);
  assert.match(s, /aria-expanded/); // a day in the 7-day list discloses its hours
});

test('sheets lock the page and return to the same place: the opener section is put back where it was', () => {
  const s = src('js/ui/sheet.js');
  assert.match(s, /showModal/);
  assert.match(s, /sh-lock/);
  assert.match(s, /scrollTo\(0, window\.scrollY \+ top - anchorTop\)/);
  assert.match(s, /preventScroll: true/);
  assert.match(src('css/app.css'), /html\.sh-lock\{overflow:hidden;scrollbar-gutter:stable\}/);
});

test('map: one map (the separate Wind view is gone); Leaflet is not in the launch bundle', () => {
  const g = moduleGraph(), html = src('index.html');
  for (const f of ['js/map/windmap.js', 'js/map/windfield.js', 'js/map/particles.js']) assert.equal(existsSync(new URL(`../${f}`, import.meta.url)), false, f);
  assert.ok(g.includes('/js/ocean/oceanmap.js') && g.includes('/js/ui/sheet.js'));
  assert.ok(!g.some(f => /leaflet/i.test(f)));
  assert.doesNotMatch(html, /<script[^>]+leaflet|<link[^>]+leaflet/i);
  assert.doesNotMatch(html, /mapsel|wm-box/);
  assert.match(html, /class="om-open" aria-haspopup="dialog"/);
  const m = src('js/ocean/oceanmap.js');
  assert.match(m, /cameraSettled\(\)\.then\(idle\)\.then\(start\)/);       // waits for the camera, then for idle
  assert.match(m, /wrap\.inert = true/);                                   // the preview is a picture; the button opens it
  assert.match(m, /const MAIN = \['waves', 'wind', 'radar'\]/);
});
