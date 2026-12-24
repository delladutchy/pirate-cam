// Camera start-up speed (Dec 2026): the measured app-side delays that were removed, kept removed.
//  • a switch to an Inlet (DelDOT) camera waited ~0.45 s on a slow connection for hls.js to download → fetched into the
//    cache earlier, while an Angelcam / YouTube camera is showing (never a stream, never run)
//  • on phones the YouTube player was 118% wide (the side crop meant for Angelcam / DelDOT pictures), so YouTube started it
//    a quality up (720p instead of 480p) and the first picture came later → YouTube's player is shown at its real size
// See docs/CAMERAS.md "Start-up speed".
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const fresh = n => import(`../js/ui/camera.js?fresh=${n}`); // a separate module instance (its own "already warmed")

function browserish({ fetch, Hls } = {}) {
  const calls = [];
  globalThis.window = globalThis;
  globalThis.Hls = Hls;
  globalThis.requestIdleCallback = fn => fn();
  globalThis.fetch = (url, opts) => { calls.push({ url, opts }); return fetch ? fetch() : Promise.resolve({ ok: true }); };
  return calls;
}
const tick = () => new Promise(r => setTimeout(r, 0));

test('hls.js is fetched into the cache once, at low priority, and not when it is already loaded', async () => {
  let calls = browserish();
  const a = await fresh(1);
  a.warmHls(); a.warmHls(); a.warmHls();
  assert.deepEqual(calls.map(c => c.url), ['/vendor/hls.light.min.js'], 'one fetch, however often it is asked');
  assert.equal(calls[0].opts.priority, 'low');

  calls = browserish({ Hls: function Hls() {} });
  (await fresh(2)).warmHls();
  assert.equal(calls.length, 0, 'hls.js already running: nothing to fetch');
  delete globalThis.Hls;
});

test('not while a slow connection may still be fetching the camera\'s first picture, and not with Save-Data', async () => {
  const { WARM_HLS_AFTER_LOAD_MS } = await fresh(4);
  assert.ok(WARM_HLS_AFTER_LOAD_MS >= 10e3, 'measured: a 6 s Angelcam segment at ~4 Mbps over a 4 Mbps link arrives ~6–10 s after the page loads');
  const calls = browserish();
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { connection: { saveData: true } }, configurable: true });
  try { (await fresh(5)).warmHls(); } finally { if (real) Object.defineProperty(globalThis, 'navigator', real); else delete globalThis.navigator; }
  assert.equal(calls.length, 0);
});

test('a failed warm-up fetch (offline for a moment) does not stop a later one', async () => {
  let calls = browserish({ fetch: () => Promise.reject(new TypeError('offline')) });
  const m = await fresh(3);
  m.warmHls(); await tick();
  calls = browserish();
  m.warmHls();
  assert.equal(calls.length, 1);
});

test('the warm-up is started by an iframe camera that has loaded, never by an Inlet camera itself', () => {
  const s = src('js/ui/camera.js');
  assert.match(s, /if \(s === 'loaded' && !video\) setTimeout\(warmHls, WARM_HLS_AFTER_LOAD_MS\);/);
  assert.match(s, /fetch\('\/vendor\/hls\.light\.min\.js', \{ priority: 'low' \}\)/, 'fetched, not added as a script');
  // the cache it fills is the one the player's <script> reads: /vendor/ is cached for a day
  const v = JSON.parse(src('vercel.json')).headers.find(h => h.source === '/vendor/(.*)');
  assert.deepEqual(v.headers, [{ key: 'Cache-Control', value: 'public, max-age=86400' }]);
});

test('phones: YouTube\'s player is shown at its real size (no side crop), other players keep the 3:2 crop', () => {
  const css = src('css/app.css');
  const block = css.slice(css.indexOf('@media (max-width:650px){\n  .camcol .viewer'));
  const crop = block.indexOf('#media iframe{position:absolute;top:0;left:-9.259%;width:118.519%;height:100%}');
  const yt = block.indexOf('#media[data-kind=youtube] iframe{left:0;width:100%}');
  assert.ok(crop > 0 && yt > crop, 'the YouTube rule follows (and overrides) the crop, inside the phone layout');
  assert.ok(yt < block.indexOf('\n}'), 'inside the same @media block');
});

// The launch script in index.html, run on its own with a stand-in page: what it adds to <head> for one address.
async function earlyHead(hash) {
  const vm = await import('node:vm');
  const code = src('index.html').match(/<script>\n(\(function \(\) \{[\s\S]*?\}\)\(\);)\n<\/script>/)[1];
  const head = [], window = {};
  const document = { head: { appendChild: e => head.push(e) }, createElement: tag => ({ tag, dataset: {}, setAttribute() {}, appendChild() {} }),
    getElementById: () => null, documentElement: {}, addEventListener() {} };
  vm.runInNewContext(code, { window, document, location: { hash }, localStorage: { getItem: () => null }, MutationObserver: class { observe() {} disconnect() {} } });
  return { head: head.map(e => e.tag === 'script' ? ['script', e.type, e.src] : [e.rel, e.href, e.crossOrigin ?? null]), early: window.__pvEarlyHls };
}

test('an Inlet camera launch: hls.js is fetched and run at once, and its stream server connected to, before the app', async () => {
  for (const hash of ['#southside', '#northside', '#inlet-north', '#inlet-overview']) {
    const { head } = await earlyHead(hash);
    assert.deepEqual(head, [['preload', '/vendor/hls.light.min.js', null], ['script', undefined, '/vendor/hls.light.min.js'], ['preconnect', 'https://video.deldot.gov', 'anonymous']], hash);
  }
  // an Angelcam / YouTube camera's player is an iframe (made when the camera box is parsed), whose connections the page
  // can't share: nothing extra
  for (const hash of ['#dewey', '#bethany', '#oc-downtown']) assert.deepEqual((await earlyHead(hash)).head, [], hash);
});

test('the app’s player uses index.html’s copy of hls.js (waits for it, never a second one) unless that copy failed', () => {
  const cam = src('js/ui/camera.js');
  assert.match(cam, /const early = document\.querySelector\('script\[data-early-hls\]'\);\n      const s = early && !early\.__pvDone \? early : document\.createElement\('script'\);/);
  assert.match(cam, /if \(s !== early\) \{ s\.src = '\/vendor\/hls\.light\.min\.js'; document\.head\.appendChild\(s\); \}/);
  assert.match(src('index.html'), /s\.onload = s\.onerror = function \(ev\) \{ s\.__pvDone = ev\.type; \}/);
});
