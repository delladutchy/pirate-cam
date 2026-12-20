// Black-picture measurement: samples every 100 ms whether the camera area shows a decoded picture, a held
// (stale, marked) frame, the failure panel, or nothing (black), through the events that rebuild a player.
// A sample of each class is cross-checked against the brightness of a real screenshot of the camera area.
// usage: BASE=… [BROWSER=… PROFILE=…] node flash.mjs [events] [--json out.json]
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { launch, newPage } from './browser.mjs';
const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
const BASE = process.env.BASE || 'http://localhost:8787', SRC = `${BASE}/fake/live/playlist.m3u8`;
const ctl = q => fetch(`${BASE}/ctl?${q}`).then(r => r.json());
const sleep = ms => new Promise(r => setTimeout(r, ms));
const setHidden = (page, h) => page.evaluate(h => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => h ? 'hidden' : 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
}, h);

async function luminance(page) { // mean brightness 0–255 of the camera area, from a real screenshot
  const png = PNG.sync.read(await page.locator('#media').screenshot());
  let sum = 0; for (let i = 0; i < png.data.length; i += 4) sum += (png.data[i] + png.data[i + 1] + png.data[i + 2]) / 3;
  return Math.round(sum / (png.data.length / 4));
}
const SAMPLER = () => {
  window.__flash = [];
  setInterval(() => {
    const m = document.querySelector('#media'), v = m.querySelector('video');
    const pic = !!(v && v.readyState >= 2 && v.videoWidth > 0);
    const panel = !!m.querySelector('.cam-fail');
    const held = !!m.querySelector('.cam-held') && !panel;
    const hc = m.querySelector('.cam-held');
    window.__flash.push({ t: Date.now(), cls: panel ? 'panel' : held ? 'held' : pic ? 'picture' : 'black', status: m.querySelector('.cam-status')?.dataset.state || null,
      state: m.dataset.camState || null, vt: v ? v.currentTime : null, vDim: v ? getComputedStyle(v).filter !== 'none' : null, heldDim: hc ? getComputedStyle(hc).filter !== 'none' : null });
  }, 100);
};
// black stretches (≥ 1 sample) between `from` and `to`, ignoring the first picture of the camera
function episodes(samples, from, to) {
  const out = []; let cur = null;
  for (const s of samples) {
    if (s.t < from || s.t > to) continue;
    if (s.cls === 'black') { if (!cur) cur = { start: s.t, ms: 0, status: s.status }; cur.ms = s.t - cur.start + 100; }
    else if (cur) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}

// The rules for not passing old pictures off as live: a held frame is never up while the camera says
// "playing" and is always greyed out; a picture that is not moving is not shown as "playing" (undimmed) for
// longer than the stall notice takes (4 s + up to one 2 s watchdog tick).
function honesty(samples) {
  const heldWhilePlaying = samples.filter(s => s.cls === 'held' && s.state === 'playing').length / 10;
  const heldUndimmed = samples.filter(s => s.cls === 'held' && s.heldDim === false).length / 10;
  let frozenAsLiveS = 0, since = null, lastVt = null;
  for (const s of samples) {
    const live = s.cls === 'picture' && !s.vDim;
    if (live && s.vt === lastVt) { since ??= s.t; frozenAsLiveS = Math.max(frozenAsLiveS, (s.t - since) / 1000); } else since = null;
    lastVt = s.vt;
  }
  return { heldWhilePlaying, heldUndimmed, longestFrozenShownAsLiveS: +frozenAsLiveS.toFixed(1) };
}
const EVENTS = {
  async open(page) { await sleep(4000); },
  async outage(page) { await ctl('mode=down'); await sleep(25000); await ctl('mode=ok'); await sleep(25000); },
  async freeze(page) { await ctl('mode=freeze'); await sleep(55000); await ctl('mode=ok'); await sleep(20000); },
  async hidden(page) { await setHidden(page, true); await sleep(35000); await setHidden(page, false); await sleep(8000); },
  async offline(page, ctx) { await ctx.setOffline(true); await sleep(35000); await ctx.setOffline(false); await sleep(15000); },
};
const want = (process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : Object.keys(EVENTS).join(',')).split(',');
const browser = await launch();
const results = {};
for (const name of want) {
  await ctl('mode=ok&reset=1');
  const { ctx, page } = await newPage(browser);
  await page.goto(`${BASE}/__harness/cam.html`); await page.waitForFunction(() => window.__ready);
  await page.evaluate(SAMPLER);
  const t0 = Date.now();
  await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
  if (name !== 'open') await sleep(6000); // playing before the event
  const lum = { picture: [], black: [], held: [], panel: [] };
  const probe = setInterval(async () => { // screenshots of whatever is showing, for the cross-check
    try { const cls = await page.evaluate(() => window.__flash.at(-1)?.cls); if (cls && lum[cls].length < 4) lum[cls].push(await luminance(page)); } catch { /* closing */ }
  }, 700);
  const tEvent = Date.now();
  await EVENTS[name](page, ctx);
  clearInterval(probe);
  const samples = await page.evaluate(() => window.__flash);
  const firstPic = samples.find(s => s.cls === 'picture')?.t;
  const eps = episodes(samples, name === 'open' ? t0 : tEvent, Date.now());
  const count = c => samples.filter(s => s.t >= tEvent && s.cls === c).length / 10;
  results[name] = { firstPictureMs: firstPic ? firstPic - t0 : null, blackEpisodes: eps.length, blackTotalS: +(eps.reduce((a, e) => a + e.ms, 0) / 1000).toFixed(1),
    longestBlackS: +(Math.max(0, ...eps.map(e => e.ms)) / 1000).toFixed(1), heldS: count('held'), panelS: count('panel'), pictureS: count('picture'),
    statusWhileBlack: [...new Set(eps.map(e => e.status))], luminance: lum, ...honesty(samples.filter(s => s.t >= tEvent)) };
  console.log(name, JSON.stringify(results[name]));
  await ctx.close();
}
await browser.close();
const j = process.argv.indexOf('--json'); if (j > 0) writeFileSync(process.argv[j + 1], JSON.stringify(results, null, 1));
