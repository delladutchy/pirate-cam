// The glance page, refined (Dec 2026): alerts lead with the hazard and when; weather symbols in quiet colours;
// providers in Sources, not on the cards; the map's credits behind an information control; Ocean Metrics' larger
// direction and water views; day boundaries on the longer charts.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { alertBrief } from '../js/engine/wxnow.js';
import { wxIcon } from '../js/ui/wxicons.js';
import { swellZoomHTML, windZoomHTML, waterZoomHTML, aimWords, fromWords, dayMarks, satTiles } from '../js/ui/omzoom.js';

const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const html = src('index.html'), css = src('css/app.css'), wx = src('js/ui/wxdash.js');

test('an alert leads with its hazard and when, in the NWS words; one message for two alerts keeps this one', () => {
  const flood = { event: 'Flood Watch', description: '...FLOOD WATCH IN EFFECT FROM THURSDAY MORNING THROUGH THURSDAY EVENING...\n\n* WHAT...Flooding caused by excessive rainfall is possible.\n\n* WHERE...Portions of Delaware, including the following areas,\nInland Sussex and Delaware Beaches.\n\n* WHEN...From Thursday morning through Thursday evening.\n\n* IMPACTS...Excessive runoff may result in flooding of rivers,\ncreeks, streams, and other low-lying and flood-prone locations.' };
  assert.deepEqual(alertBrief(flood), { hazard: 'Flooding caused by excessive rainfall is possible.', when: 'From Thursday morning through Thursday evening.' });
  const gale = { event: 'Gale Warning', description: '* WHAT...For the Small Craft Advisory, southeast winds around 20\nkt. For the Gale\nWarning, south winds 25 to 35 kt with gusts up to 45 kt.\n\n* WHEN...For the Small Craft Advisory, until 6 PM EST this\nevening. For the Gale Warning, from 6 PM this evening to 5 PM\nEST Thursday.' };
  assert.deepEqual(alertBrief(gale), { hazard: 'South winds 25 to 35 kt with gusts up to 45 kt.', when: 'From 6 PM this evening to 5 PM EST Thursday.' });
  // no WHAT part: the first sentence; nothing at all: empty (the full text is shown instead)
  assert.equal(alertBrief({ event: 'Special Weather Statement', description: 'At 3:12 PM EST, a strong thunderstorm was near Lewes, moving east at 25 mph.\n\nHAZARD...Winds 40 mph.' }).hazard, 'At 3:12 PM EST, a strong thunderstorm was near Lewes, moving east at 25 mph.');
  assert.deepEqual(alertBrief({}), { hazard: '', when: '' });
  // the sheet: the brief first, the full official alert one tap further (always there)
  assert.match(wx, /<div class="al-brief sev-\$\{[^}]+\}">\$\{b\.hazard \?/);
  assert.match(wx, /<details class="al-full"><summary>Full NWS alert\$\{DOWN\}<\/summary><div class="al-txt">\$\{full\}<\/div><\/details>/);
});

test('weather symbols: sun, moon, cloud and rain are parts a page can colour apart', () => {
  assert.match(wxIcon('Sunny'), /<g class="wxi-s">/);
  assert.match(wxIcon('Partly Cloudy', true), /class="wxi wxi-partly wxi-nt"[^]*class="wxi-m"[^]*class="wxi-c wxi-gap"/);
  assert.match(wxIcon('Rain Showers'), /class="wxi-c"[^]*<g class="wxi-r">/);
  assert.match(wxIcon('Chance T-storms'), /class="wxi-b"/);
  for (const k of ['s', 'm', 'r', 'b', 'f']) assert.match(css, new RegExp(`\\.wxi \\.wxi-${k}\\{color:#[0-9a-f]{6}\\}`), k);
});

test('providers are in Sources, not on the cards or in the forecast views; the caveat is in Sources', () => {
  // the Forecast, Rain and Radar views end with a link to the sources (Details, with Back)
  assert.doesNotMatch(wx, /forecast for this beach · Delaware time/);
  assert.doesNotMatch(wx, /Hourly chances: \$\{esc\(officeName\(\)\)\}/);
  assert.equal((wx.match(/\['src', SRC_LINK\]/g) || []).length, 3);
  assert.match(wx, /if \(v\) openSheet\(v\.dataset\.wdView, null, \{ back: kind \}\);/);
  assert.match(wx, /<b>Forecast<\/b> \$\{esc\(officeName\(\)\)\} gridpoint forecast for this beach/);
  // Apple's mark and link stay with its minutes
  assert.match(wx, /<p class="rs-attr">\$\{appleMark\(m\)\} · \$\{appleLink\(m\)\}<\/p>/);
  // the page ends with one Sources button; the caveat and every provider are in its sheet
  assert.doesNotMatch(html, /Pirate Score is an estimate — check the beach yourself/);
  assert.match(html, /<footer class="help">\s*<button type="button" class="help-src" id="srcOpen" aria-haspopup="dialog">Sources/);
  assert.match(html, /<div class="src-detail" id="srcDetail">\s*<p class="sd-take"><b>Pirate Score is an estimate, not an official forecast\.<\/b>/);
  assert.match(html, /Sentinel-2 cloudless – https:\/\/s2maps\.eu<\/a> by <a href="https:\/\/eox\.at"[^>]*>EOX IT Services GmbH<\/a> \(Contains modified Copernicus Sentinel data 2016 &amp; 2017\)/);
});

test('the map preview: taller on phones, its credits behind an information control over the picture', () => {
  assert.doesNotMatch(html, /<p class="om-credits">/, 'no credit line in the page layout');
  assert.match(html, /<button type="button" class="om-cred-btn" aria-expanded="false" aria-controls="omCred" aria-label="Map information: imagery and data credits">/);
  assert.match(html, /<div class="om-cred-pop" id="omCred" role="note" aria-label="Map credits" hidden><\/div>/);
  const map = src('js/ocean/oceanmap.js');
  assert.match(map, /if \(creditsEl\) creditsEl\.innerHTML = `<p><b>\$\{ui\.base === 'sat' \? 'Imagery' : 'Basemap'\}<\/b> \$\{base\}<\/p>/, 'the whole imagery credit, as required');
  assert.match(css, /\.om-slot\{height:236px\}/);
  assert.match(css, /\.om-cred-btn::before\{content:'';position:absolute;inset:-6px\}/, 'a 44 px target');
  // it still waits for a scroll and for the camera (unchanged)
  assert.match(map, /scrolled\(\)\.then\(cameraSettled\)\.then\(idle\)\.then\(start\)/);
});

test('swell direction: numbered arrows over the beach, the 8 points, the coast; a row per swell, how it meets the beach', () => {
  const spot = { id: 'dewey', fullName: 'Dewey Beach', lat: 38.69, lon: -75.07 };
  const comps = [{ hsM: 1, tpS: 11, fromDeg: 120, color: 0 }, { hsM: 0.4, tpS: 6, fromDeg: 40, color: 1, kind: 'wind sea' }];
  const z = swellZoomHTML({ spot, comps, facing: 105, colorOf: c => ['#111', '#222'][c], size: 320, src: 'Model: NWPS' });
  for (const p of ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']) assert.match(z.svg, new RegExp(`<text[^>]*>${p}</text>`), p);
  assert.match(z.svg, /class="zd-coast"/); assert.match(z.svg, />Sea<\/text>/); assert.match(z.svg, />Land<\/text>/);
  assert.match(z.svg, /aria-label="Swell directions at Dewey Beach: 1, 3\.3 feet at 11 seconds from the east-southeast \(120°\); 2, 1\.3 feet at 6 seconds from the northeast \(40°\)"/);
  assert.equal((z.after.match(/class="zd-row[ "]/g) || []).length, 2);
  assert.match(z.after, /<b>3\.3<i>ft<\/i> 11<i>s<\/i><\/b><span>from the east-southeast \(120°\)<\/span>/);
  assert.match(z.after, /Imagery: Sentinel-2 cloudless by EOX\./);
  assert.match(swellZoomHTML({ spot, comps, facing: 105, colorOf: () => '#fff', sel: 1 }).svg, /class="zd-sw dim"/, 'a picked swell: the others dimmed');
  // every arrow (its line and its head) is drawn inside the picture, between its tail and the beach
  const inside = svg => { for (const m of svg.matchAll(/(?:x1|y1|x2|y2|cx|cy)="(-?[\d.]+)"|[ML](-?[\d.]+) (-?[\d.]+)/g)) for (const v of m.slice(1).filter(Boolean)) assert.ok(+v >= 0 && +v <= 320, `${v} outside the 320 px picture`); };
  inside(z.svg);
  for (const d of [0, 90, 200, 300]) inside(swellZoomHTML({ spot, comps: [{ hsM: 1, tpS: 9, fromDeg: d, color: 0 }], facing: 105, colorOf: () => '#fff', size: 320 }).svg);
  for (const d of [0, 90, 200, 300]) inside(windZoomHTML({ spot, wind: { mph: 12, fromDeg: d }, facing: 105, size: 320 }).svg);
  assert.equal(aimWords(105, 105), 'straight in');
  assert.equal(aimWords(130, 105), 'slightly angled, from the south');
  assert.equal(aimWords(40, 105), 'angled in from the north');
  assert.equal(fromWords(-30), 'the north-northwest (330°)');
  assert.match(satTiles(spot, 320), /\/s2cloudless_3857\/default\/g\/13\//, 'the map\'s own imagery, zoom 13');
});

test('wind direction: the arrow coloured by how it meets the beach, the three sectors, the next hours (tap = that time)', () => {
  const spot = { id: 'dewey', lat: 38.69, lon: -75.07 }, t0 = Date.UTC(2026, 11, 23, 18);
  const hours = [0, 1, 2].map(h => ({ t: new Date(t0 + h * 3600e3), mph: 12 + h, from: 285 }));
  const z = windZoomHTML({ spot, wind: { mph: 12.4, gustMph: 20, fromDeg: 285 }, facing: 105, hours, selT: t0 + 3600e3, size: 320, src: 'NWS forecast for this time' });
  assert.match(z.svg, /class="zd-wa rel-offshore"/);
  assert.match(z.svg, /class="zd-sec off"/); assert.match(z.svg, /class="zd-sec on"/); assert.equal((z.svg.match(/class="zd-sec cr"/g) || []).length, 2);
  assert.match(z.head, /<b>12 mph, gusts 20<\/b> from the west-northwest \(285°\) — <b class="rel-offshore">offshore<\/b>/);
  assert.equal((z.after.match(/data-zt="/g) || []).length, 3);
  assert.match(z.after, /class="zd-hr rel-offshore on" data-zt="1798052400000" aria-pressed="true"/);
  assert.match(windZoomHTML({ spot, wind: { mph: 0.5 }, facing: 105 }).head, /<b>Calm\.<\/b>/);
});

test('water temperature: the latest reading with when it was measured; its last 3 days, with day boundaries', () => {
  const t0 = Date.UTC(2026, 11, 20, 18), rows = Array.from({ length: 72 }, (_, i) => [t0 + i * 3600e3, 9 + Math.sin(i / 8)]);
  const h = waterZoomHTML({ rows, now: { f: 48.4, t: new Date(t0 + 71 * 3600e3), where: 'Buoy 44084' }, W: 320, word: 'Very cold' });
  assert.match(h, /<div class="zw-now"><b>48<small>°F<\/small><\/b><span><strong>Very cold<\/strong>Measured 12:00 PM · [^<]+<br>Buoy 44084<\/span><\/div>/);
  assert.match(h, /<span>Last 24 h<\/span>/); assert.match(h, /<span>3-day low<\/span>/);
  assert.match(h, /class="zw-chart" data-zw/);
  assert.equal((h.match(/class="dayl d"/g) || []).length, 3, 'a line at each of the 3 midnights');
  assert.match(waterZoomHTML({ rows: [], now: null }), /No recent water temperature reading[^]*No temperature history/);
  // the Ocean Metrics water reading and the 3-day card open it
  const om = src('js/ui/oceanmetrics.js');
  assert.match(om, /class="omx-t omx-big omx-tbtn" data-zoom="water"/);
  assert.match(om, /<button type="button" class="omx-hist" data-zoom="water">History/);
  assert.match(om, /data-zoom="swell" aria-label="Swell directions: open a larger view"/);
  assert.match(om, /data-zoom="wind" aria-label="Wind direction: open a larger view"/);
});

test('day boundaries: each midnight a line with the new day after it; the first day named at the left', () => {
  const a = Date.UTC(2026, 11, 23, 15), b = a + 3 * 864e5, X = t => 30 + (t - a) / (b - a) * 300;
  const s = dayMarks(a, b, X, 20, 150, 168, 30, 330);
  assert.equal((s.match(/class="dayl d"/g) || []).length, 3);
  assert.match(s, /<text class="tx ds" x="32\.0" y="163">Wed 23<\/text>/);
  assert.match(s, />Thu 24<\/text>/); assert.match(s, />Fri 25<\/text>/);
  assert.match(src('js/ui/oceanmetrics.js'), /if \(multi\) h \+= dayMarks\(A, B, X, top, bot, H, L, W - Rp\);/);
});

test('every sheet says which beach and which day and time it is for, under its title', () => {
  const app = src('js/app.js');
  assert.match(app, /const sheetSub = \(\) => \(\{ html: `<b class="sh-beach">\$\{esc\(spotName\(\)\)\}<\/b><span class="sh-when/);
  assert.match(app, /if \(omSheet\.isOpen\) omSheet\.setTitle\(oceanPanel\.title \|\| 'Ocean Metrics', s\);/);
  assert.match(src('js/ui/sheet.js'), /if \(s === undefined\) title\.textContent = t; else setTitle\(t, s\);/, 'a view in place keeps the line');
});
