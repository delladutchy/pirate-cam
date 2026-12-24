// The glance page (Dec 2026): every card shows its reading and opens its explanation in a sheet the same
// way; the camera starts before the app's scripts; the page font is served with the app.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cams, camSlug } from '../js/config/cameras.js';
import { spots, resolveHash } from '../js/config/spots.js';
import { glanceParts } from '../js/ui/oceanmetrics.js';

const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const html = src('index.html'), app = src('js/app.js'), css = src('css/app.css');

test('the camera starts from index.html with the same camera app.js would choose (every beach and camera address)', () => {
  const m = html.match(/var CAMS = (\{[^\n]*\});/);
  assert.ok(m, 'the inline camera list');
  const inline = JSON.parse(m[1]);
  const bySlug = Object.fromEntries(cams.map(c => [camSlug(c), c])), slugs = Object.keys(bySlug), want = {};
  for (const k of [...spots.map(s => s.id), ...slugs]) { const r = resolveHash('#' + k, slugs), c = r?.cam && bySlug[r.cam]; if (c) want[k] = [c.kind, c.src]; }
  assert.deepEqual(inline, want, 'index.html CAMS is out of step with js/config (spots.js / cameras.js)');
  // it runs before the stylesheet (a script after it waits for it) and makes the player when the camera box is
  // parsed, before the app's module script runs; the same fallbacks as initialRoute()
  assert.ok(html.indexOf('var CAMS') < html.indexOf('<link rel="stylesheet"'));
  assert.match(html, /new MutationObserver\(function \(\) \{ var m = document\.getElementById\('media'\); if \(m\) \{ mo\.disconnect\(\); go\(m\); \} \}\)/);
  assert.match(html, /CAMS\[h\] \|\| \(f && CAMS\[f\]\) \|\| CAMS\.dewey/);
  assert.match(html, /localStorage\.getItem\('pv:favorites'\)/);
  // HLS cameras are not started early (the app's player does that), but hls.js is fetched at once
  assert.match(html, /c\[0\] === 'hls'\) \{[^}]*l\.rel = 'preload'[^}]*hls\.light\.min\.js/);
});

test('camera.js adopts the early player only when it is the same camera, and never loads it twice', () => {
  const s = src('js/ui/camera.js');
  assert.match(s, /const early = !current && c\.kind !== 'hls' \? \[\.\.\.media\.querySelectorAll\('iframe\[data-early\]'\)\]\.find\(f => f\.getAttribute\('src'\) === c\.src\)/);
  assert.match(s, /if \(early\) \{ adopt\(early\); early = null; return; \}/);
  assert.match(s, /if \(e\.__pvLoaded\) \{ uncover\(\);/, 'a page that already loaded is reported as loaded');
});

test('the page font comes with the app: no render-blocking request to another site', () => {
  assert.doesNotMatch(css, /@import/);
  assert.match(css, /@font-face\{font-family:'Pirata One';[^}]*font-display:swap;src:url\(\/fonts\/pirata-one-latin\.woff2\)/);
  assert.match(html, /<link rel="preload" href="\/fonts\/pirata-one-latin\.woff2" as="font" type="font\/woff2" crossorigin>/);
  assert.match(src('fonts/OFL.txt'), /SIL Open Font License/);
});

test('every card is one tap target with a chevron that opens a sheet; nothing on the page expands in place', () => {
  const page = html.slice(html.indexOf('id="scorePanel"') - 40, html.indexOf('<div class="sh-src"'));   // the cards (the beach and sport pickers above are menus)
  for (const id of ['scoreOpen', 'tideOpen']) assert.match(page, new RegExp(`<button type="button" class="gl-hit" id="${id}" aria-haspopup="dialog"`), id);
  assert.match(page, /id="scorePanel"[\s\S]*?class="gl-chev"/);
  assert.match(src('js/ui/conditions.js'), /Tide\$\{GL_CHEV\}<\/div>/, 'the tide card header ends with the chevron');
  assert.match(src('js/ui/oceanmetrics.js'), /<button type="button" class="om-tile ot-\$\{k\}" data-om="\$\{k\}" aria-haspopup="dialog" disabled>/);
  assert.match(page, /class="om-open" aria-haspopup="dialog"/, 'the map preview opens the map');
  // no disclosure on the page itself (the map's credits open OVER the preview: nothing on the page moves)
  assert.doesNotMatch(page.slice(0, page.indexOf('<footer')).replace(/<button type="button" class="om-cred-btn" aria-expanded="false" aria-controls="omCred"/, ''), /<details|aria-expanded="false" aria-controls/);
  assert.match(css, /\.om-cred-pop\{position:absolute;/);
  // the new sheets (Score, Tide, Ocean Metrics, Sources) are the same size as Weather's, and what they hold is drawn only while open
  assert.equal((app.match(/createSheet\(\{ cls: 'sheet-wx sheet-glance/g) || []).length, 4);
  assert.match(app, /if \(tideSheet\.isOpen\) \{\n    tideGraph\.render/);
  assert.match(app, /isOpen: \(\) => omSheet\.isOpen/);
  assert.match(src('js/ui/oceanmetrics.js'), /if \(isOpen\(\)\) paint\(x, G\);/);
  // the controls on a card sit above its tap target; touches land on buttons
  assert.match(css, /\.gl-card \.gl-over,\.gl-card \.sx-best\{position:relative;z-index:2\}/);
  assert.match(css, /\.om-tile>\*\{pointer-events:none\}/);
});

// ---- Waves · Wind · Water: the readings and each part's opening sentence ----
const NOW = new Date('2026-12-23T18:00:00Z');
const at = (h, mph, gust = null, fromDeg = 135) => ({ t: new Date(+NOW + h * 3600e3), wind: { mph, gustMph: gust, fromDeg } });
const R = (over = {}) => ({ spot: { profile: { shoreFacingDeg: 120 } }, current: { water: { f: 50.4 } }, timeline: [at(0, 18, 25), at(1, 15), at(2, 11), at(3, 9), at(4, 8)], ...over });
const M = { waves: { components: [{ hsM: 0.8, tpS: 5, fromDeg: 120, kind: 'wind sea' }, { hsM: 0.3, tpS: 11, fromDeg: 100, kind: 'swell' }] }, trend: { word: 'building', hours: 3 },
  surface: { label: 'Choppy' }, sst: { f: 50, trend: { dF: 0.4, hours: 24 } }, waterLevel: { ft: 0.3 } };

test('readings: the beach wave height, wind with how it meets the beach, the water temperature', () => {
  const s = { t: NOW, waves: { ft: 0.8, periodS: 5.4, fromDeg: 122 }, wind: { mph: 18.2, gustMph: 25, fromDeg: 135 } };
  const g = glanceParts(R(), s, M, { isNow: true, future: R().timeline });
  assert.equal(g.waves.v, '0.8<u>ft</u>'); assert.equal(g.waves.s, '5 s · ESE');
  assert.match(g.waves.take, /About <b>0\.8 ft<\/b> at the beach \(shin to knee\), every 5 s\. Mostly wind sea from the ESE, plus a smaller one\. Wave power is building over the next 3 h\./);
  assert.equal(g.wind.v, '18<u>mph</u>'); assert.equal(g.wind.rel, 'onshore'); assert.equal(g.wind.s, 'SE onshore');
  assert.match(g.wind.take, /<b>SE 18 mph<\/b>, gusts 25 — onshore: blowing from the sea onto the beach, which roughens the surface\. Surface: choppy \(estimate\)\. Lighter by \d+ (AM|PM) \(8 mph\)\./);
  assert.equal(g.water.v, '50<u>°F</u>'); assert.equal(g.water.s, '+0.4° in 24 h');
  assert.match(g.water.take, /<b>50 °F — cold\.<\/b> Up 0\.4° in the last 24 h\. The sea is 0\.3 ft above the tide tables right now\./);
  // when it was measured, when the reading says
  const wt = glanceParts(R({ current: { water: { f: 50.4, t: new Date('2026-12-23T17:50:00Z'), where: 'Buoy 44084' } } }), s, M, { isNow: true });
  assert.match(wt.water.take, /^<b>50 °F — cold\.<\/b> Measured at Buoy 44084 at 12:50 PM\. Up 0\.4°/);
  // offshore wind: smooths the waves
  const off = glanceParts(R(), { ...s, wind: { mph: 9, fromDeg: 300 } }, M, { isNow: true });
  assert.equal(off.wind.rel, 'offshore'); assert.match(off.wind.take, /offshore: blowing from the land out to sea, which smooths the waves/);
});

test('readings: a chosen time says so, water stays the latest reading; missing values stay missing', () => {
  const g = glanceParts(R(), { t: NOW, waves: { ft: 1.4, periodS: 8 }, wind: { mph: 0.4 } }, { waves: { components: [] } }, { isNow: false, label: 'Sat 11 AM' });
  assert.match(g.waves.take, /^At Sat 11 AM: About <b>1\.4 ft<\/b>/);
  assert.equal(g.wind.v, 'Calm');
  assert.match(g.water.take, /this is the latest reading/);
  const none = glanceParts(R({ current: {} }), { t: NOW }, null, { isNow: true });
  assert.equal(none.waves.v, null); assert.equal(none.wind.v, null); assert.equal(none.water.v, null);
  assert.equal(none.waves.s, 'not available');
});

// ---- the Tide sheet: a sentence, the level at the chosen time in its own line, the highs and lows by day ----
import { renderTideDetail, renderTideCard, renderTideAt } from '../js/ui/conditions.js';
const box = () => ({ innerHTML: '', textContent: '', dataset: {}, clientWidth: 340, classList: { on: new Set(), toggle(k, v) { v ? this.on.add(k) : this.on.delete(k); }, contains(k) { return this.on.has(k); } }, setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; } });
const TNOW = new Date('2026-12-23T18:00:00Z');   // 1 PM in Delaware
const E = (h, type, v) => ({ t: new Date(+TNOW + h * 3600e3), type, v });
const curve = { events: [E(-6, 'H', 4.1), E(0.45, 'L', -0.5), E(6.6, 'H', 3.6), E(12.8, 'L', -1.1), E(19, 'H', 5.4), E(25, 'L', -0.6), E(31, 'H', 3.6)],
  at: t => ({ height: +t === +TNOW ? -0.4 : 2.2, rising: +t !== +TNOW }) };
const TC = { now: TNOW, tideCurve: curve, spot: { id: 'dewey', sources: { tideName: 'Rehoboth Beach' } } };

test('Tide sheet: rising or falling now, the next turn in minutes, the one after; the chosen time has its own line', () => {
  const b = { take: box(), at: box(), days: box(), src: box() };
  renderTideDetail(b, TC);
  const take = '<b>Falling now, −0.4 ft.</b> Low tide −0.5 ft at 1:27 PM, in 27 min; then up to a high of 3.6 ft at 7:36 PM.';
  assert.equal(b.take.innerHTML, take);
  assert.match(b.at.innerHTML, /^<b>−0\.4<\/b><small>ft<\/small><span class="tc-dir down">↓ Falling<\/span>$/);
  assert.equal(b.at.classList.contains('is-sel'), false);
  const rows = b.days.innerHTML.split('<div class="td-day">').slice(1);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /^<span class="td-dn">Today<\/span><span class="td-e h past"><i>High<\/i><b>4\.1<small>ft<\/small><\/b><span>7a<\/span><\/span><span class="td-e l">/);
  assert.match(rows[1], /^<span class="td-dn">Tomorrow<\/span>/);
  assert.match(b.src.textContent, /^Sources: NOAA CO-OPS tide predictions for Rehoboth Beach; heights in feet above mean lower low water \(MLLW\)\.$/);
  // a chosen time: the sentence above the chart stays the same (nothing under it moves); the level line says it
  renderTideDetail(b, TC, { selT: new Date(+TNOW + 3 * 3600e3) });
  assert.equal(b.take.innerHTML, take);
  assert.match(b.at.innerHTML, /^<b>2\.2<\/b><small>ft<\/small><span class="tc-dir up">↑ Rising<\/span>$/);
  assert.equal(b.at.classList.contains('is-sel'), true);
  renderTideAt(b.at, TC, null); assert.match(b.at.innerHTML, /^<b>−0\.4<\/b>/);   // a drag's preview, back to now
  renderTideDetail(b, { now: TNOW, _pending: ['tide'] });
  assert.equal(b.take.innerHTML, 'Loading the tide…'); assert.equal(b.days.innerHTML, ''); assert.equal(b.at.innerHTML, '');
});

test('the Tide card: the level now and the next high or low with its time — nothing else, whatever time is chosen', () => {
  const el = box();
  renderTideCard(el, TC);
  assert.match(el.innerHTML, /<div class="pe-k"><i class="pd-sw tide"><\/i>Tide<svg class="gl-chev"/);
  assert.match(el.innerHTML, /<b>−0\.4<\/b><span class="u">ft<\/span><span class="tc-dir down">↓ Falling<\/span>/);
  assert.match(el.innerHTML, /<span>Next low<\/span><b>1:27 PM<\/b><span>−0\.5 ft · in 27 min<\/span>/);
  assert.doesNotMatch(el.innerHTML, /NOAA|Rehoboth|<svg viewBox/, 'no source and no curve on the card');
  assert.equal(el['aria-label'], 'Tide now −0.4 feet, falling; next low −0.5 feet at 1:27 PM, in 27 min');
  assert.equal(renderTideCard.length, 2, 'it takes no chosen time (element and conditions only)');
  renderTideCard(el, null); assert.match(el.innerHTML, /Loading tide/);
  assert.doesNotMatch(src('index.html'), /tideMini|tc-mini/);
});
