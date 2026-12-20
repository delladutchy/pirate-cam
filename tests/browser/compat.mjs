// What a browser / device profile offers the camera player, which playback path the page takes, and whether the
// simulated live stream starts, recovers from an outage, and how the status line and panel look on that screen.
// usage: BROWSER=… PROFILE=… BASE=… node compat.mjs [outdir]   (screenshots go to outdir)
import { mkdirSync } from 'node:fs';
import { launch, newPage, BROWSER, PROFILE } from './browser.mjs';
const BASE = process.env.BASE || 'http://localhost:8787';
const out = process.argv[2]; if (out) mkdirSync(out, { recursive: true });
const ctl = q => fetch(`${BASE}/ctl?${q}`).then(r => r.json());
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shot = async (page, name) => out && page.locator('#media').screenshot({ path: `${out}/${BROWSER}-${PROFILE}-${name}.png` }).catch(() => {});

await ctl('mode=ok&reset=1');
const browser = await launch();
const { ctx, page } = await newPage(browser);
const errors = []; page.on('pageerror', e => errors.push(String(e)));
await page.goto(`${BASE}/__harness/cam.html`); await page.waitForFunction(() => window.__ready);
const caps = await page.evaluate(() => {
  const v = document.createElement('video'), avc = 'video/mp4; codecs="avc1.64001f"';
  const MS = window.ManagedMediaSource || window.MediaSource;
  return { ua: navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 90), screen: `${innerWidth}x${innerHeight}`,
    MediaSource: !!window.MediaSource, ManagedMediaSource: !!window.ManagedMediaSource,
    mseH264: !!(MS && MS.isTypeSupported && MS.isTypeSupported(avc)), nativeHls: v.canPlayType('application/vnd.apple.mpegurl') || 'no',
    remotePlayback: 'disableRemotePlayback' in v, onLine: navigator.onLine };
});
const state = () => page.evaluate(() => {
  const m = document.querySelector('#media'), v = m.querySelector('video');
  return { t: v ? v.currentTime : null, src: v ? (v.currentSrc || v.src || '').replace(/^(blob:).*/, '$1').replace(/^https?:\/\/[^/]+/, '') : null,
    disableRemotePlayback: v ? v.disableRemotePlayback : null, hlsjs: !!window.Hls, err: v?.error?.code ?? null,
    camState: m.dataset.camState || null, status: m.querySelector('.cam-status')?.textContent || null, fail: !!m.querySelector('.cam-fail') };
});
async function untilPlaying(maxS) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < maxS * 1000) {
    const s = await state();
    if (s.t != null && last != null && s.t > last + 0.05 && !s.fail) return Date.now() - t0;
    last = s.t; await sleep(250);
  }
  return null;
}
const t0 = Date.now();
await page.evaluate(src => window.__render({ name: 'Fake live', kind: 'hls', src }), `${BASE}/fake/live/playlist.m3u8`);
const firstPlayMs = await untilPlaying(30); const started = await state();
await shot(page, '1-playing');
let outage = null;
if (firstPlayMs != null) {
  await ctl('mode=down'); await sleep(12000); const during = await state(); await shot(page, '2-reconnecting');
  await sleep(30000); const later = await state(); await shot(page, '3-unavailable');
  await ctl('mode=ok'); const back = await untilPlaying(60);
  outage = { statusAfter12s: during.status, panelAfter42s: later.fail, recoveredMs: back };
}
console.log(JSON.stringify({ browser: BROWSER, profile: PROFILE, caps, path: started.src === 'blob:' ? (caps.ManagedMediaSource ? 'hls.js+ManagedMediaSource' : 'hls.js+MediaSource') : started.src ? 'native HLS' : 'none',
  disableRemotePlayback: started.disableRemotePlayback, firstPlayMs, startState: started.camState, mediaError: started.err, outage, pageErrors: errors, secs: Math.round((Date.now() - t0) / 1000) }));
await browser.close();
