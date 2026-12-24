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
  assert.match(m, /scrolled\(\)\.then\(cameraSettled\)\.then\(idle\)\.then\(start\)/);       // waits for the camera, then for idle
  assert.match(m, /wrap\.inert = true/);                                   // the preview is a picture; the button opens it
  assert.match(m, /const MAIN = \['waves', 'wind', 'radar'\]/);
});

// ---- Dec 2026 (6): one card size, built once; the next-hour circle only from Apple minutes ----
import { circleSVG } from '../js/ui/wxdash.js';
import { trimNextHour } from '../api/nexthour.js';
import { usableNextHour, nextHourText } from '../js/engine/nexthour.js';
{
  const MIN = 60e3, T0 = Math.floor(Date.UTC(2026, 11, 22, 23, 30) / MIN) * MIN, iso = t => new Date(t).toISOString();
  const at = (m, condition, mm, end) => ({ startTime: iso(T0 + m * MIN), ...(end != null ? { endTime: iso(T0 + end * MIN) } : {}), condition, precipitationChance: mm ? 0.8 : 0, precipitationIntensity: mm });
  const apple = (mm, summary) => ({ forecastNextHour: { metadata: { readTime: iso(T0 - MIN), expireTime: iso(T0 + 5 * MIN) }, summary, forecastStart: iso(T0), forecastEnd: iso(T0 + 90 * MIN),
    minutes: Array.from({ length: 90 }, (_, i) => ({ startTime: iso(T0 + i * MIN), precipitationChance: mm(i) > 0 ? 0.8 : 0, precipitationIntensity: mm(i) })) } });
  const draw = (mm, summary) => {
    const m = usableNextHour({ configured: true, available: true, ...trimNextHour(apple(mm, summary)) }, T0);
    const tx = nextHourText(m, T0, { clock: t => new Date(t).toISOString().slice(11, 16) });
    return { tx, svg: circleSVG(m, tx, T0) };
  };
  const big = svg => /<text class="rc-big[^"]*"[^>]*>([^<]*)/.exec(svg)?.[1], cap = svg => /<text class="rc-cap"[^>]*>([^<]*)/.exec(svg)?.[1];
  const marks = svg => (svg.match(/<g class="rc-min">([\s\S]*?)<\/g>/)?.[1].match(/<(path|circle) /g) || []).length;

  test('circle: rain starting — the same minutes as the words, an arc to the start, a line per wet minute', () => {
    const { tx, svg } = draw(i => (i >= 12 && i < 40 ? 1.1 : 0), [at(0, 'clear', 0, 12), at(12, 'rain', 1.1, 40), at(40, 'clear', 0)]);
    assert.match(tx.head, /starting in 12/);
    assert.equal(big(svg), '12'); assert.equal(cap(svg), 'until rain starts');
    assert.match(svg, /class="rc-arc"/);
    assert.equal(marks(svg), 60);                                   // every minute of the hour drawn
    assert.equal((svg.match(/<path d="M[^"]+" stroke="#6cb8ff"/g) || []).length, 28);   // 28 wet minutes, rain blue
    assert.match(svg, /role="img" aria-label="[^"]*starting in 12/);
  });
  test('circle: dry hour, rain all hour, stopping, snow', () => {
    const dry = draw(() => 0, [at(0, 'clear', 0)]).svg;
    assert.equal(big(dry), 'Dry'); assert.equal(cap(dry), 'for the next hour'); assert.doesNotMatch(dry, /rc-arc/);
    assert.equal((dry.match(/class="rc-dry"/g) || []).length, 60);
    const all = draw(() => 2, [at(0, 'rain', 2)]).svg;
    assert.equal(big(all), 'Rain'); assert.equal(cap(all), 'all of the next hour');
    const stop = draw(i => (i < 9 ? 3 : 0), [at(0, 'rain', 3, 9), at(9, 'clear', 0)]).svg;
    assert.equal(big(stop), '9'); assert.equal(cap(stop), 'until it stops');
    const snow = draw(i => (i >= 5 ? 0.8 : 0), [at(0, 'clear', 0, 5), at(5, 'snow', 0.8)]).svg;
    assert.match(snow, /stroke="#e9eef8"/); assert.match(cap(snow), /until snow starts/);
  });
}

test('the card is one frame built once: pieces change only when their words do; nothing rebuilds it', () => {
  const s = src('js/ui/wxdash.js');
  assert.match(s, /if \(!el\.querySelector\(':scope > \.wc'\)\) \{ el\.innerHTML = CARD; drawn\.clear\(\); \}/);
  assert.match(s, /if \(drawn\.get\(sel\) === html\) return;/);
  assert.equal((s.match(/el\.innerHTML\s*=/g) || []).length, 1);          // the only whole-card write is the first one
  assert.doesNotMatch(s, /wc-alerts/);                                   // alerts are one pill in the heading, not rows
  const css = src('css/app.css');
  assert.match(css, /\.wc-row>\*,\.wc-more>\*,\.wc-al>\*[^{]*\{pointer-events:none\}/);   // a tap always lands on the button
  assert.match(css, /\.sheet-wx \.sh-panel\{height:calc\(100% - max\(env\(safe-area-inset-top\),20px\) - 8px\)\}/);  // one sheet height
  assert.match(css, /dialog\.sheet\{overflow:clip\}/);
});

test('sheets: a reopen while closing finishes the close first; a close within the opening frame stays closed', () => {
  const s = src('js/ui/sheet.js');
  assert.match(s, /function settle\(\) \{ if \(timer\) \{ clearTimeout\(timer\); finish\(\); \} \}/);
  assert.match(s, /settle\(\);\n    if \(t !== undefined\) setTitle\(t, s\);\n    isOpen = true;/);
  assert.match(s, /if \(isOpen\) d\.classList\.add\('in'\)/);
});
