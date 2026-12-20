// The whole Pirate View app, in headless Edge, against the REAL public cameras (DelDOT HLS, Angelcam,
// YouTube). Not physical-camera testing: the cameras are the providers' live feeds over the internet.
// usage: BASE=http://localhost:8787 node realfeeds.mjs [watchMinutes]
import { launch, newPage } from './browser.mjs';
const BASE = process.env.BASE || 'http://localhost:8787';
const WATCH_MIN = +(process.argv[2] || 5);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await launch();
const { ctx, page } = await newPage(browser, process.env.PROFILE ? {} : { viewport: { width: 1280, height: 900 } });
const errors = []; page.on('pageerror', e => errors.push(String(e)));
const state = () => page.evaluate(() => {
  const m = document.querySelector('#media'), v = m.querySelector('video');
  return { kind: m.dataset.kind, camState: m.dataset.camState || null, t: v ? v.currentTime : null, fail: !!m.querySelector('.cam-fail'),
    status: m.querySelector('.cam-status')?.textContent || null, videos: document.querySelectorAll('video').length, iframes: m.querySelectorAll('iframe').length,
    iframeSrc: m.querySelector('iframe')?.src?.slice(0, 60) || null };
});
async function firstPlay(maxS = 40) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < maxS * 1000) { const s = await state(); if (s.t > 0.3 && last != null && s.t > last) return Date.now() - t0; last = s.t; await sleep(200); }
  return null;
}
const out = {};
async function hlsCam(hash) {
  await page.goto(`${BASE}/${hash}`); await page.waitForSelector('#media video', { timeout: 20000 });
  const start = await firstPlay();
  // watch: seconds playing vs frozen, and supervisor events
  let play = 0, frozen = 0, failS = 0, last = null;
  for (let i = 0; i < WATCH_MIN * 60; i++) { const s = await state(); if (s.fail) failS++; else if (last != null && s.t > last + 0.2) play++; else frozen++; last = s.t; await sleep(1000); }
  const ev = await page.evaluate(() => (window.__pvCamLog || []).map(e => e.ev + (e.details ? ':' + e.details : '') + (e.reason ? ':' + e.reason : '')));
  // network drop on the real feed
  await ctx.setOffline(true); await sleep(30000); const off = await state();
  await ctx.setOffline(false); const back = Date.now(); const rec = await firstPlay(60);
  return { startupMs: start, watchedS: WATCH_MIN * 60, playingS: play, frozenS: frozen, failPanelS: failS, events: ev.slice(-15),
    offlineStatus: off.status, offlineFailPanel: off.fail, recoveredAfterOnlineMs: rec != null ? Date.now() - back : null };
}
out.inletNorth = await hlsCam('#inlet-north');
console.log('inlet-north', JSON.stringify(out.inletNorth));
out.inletOverview = await hlsCam('#inlet-overview');
console.log('inlet-overview', JSON.stringify(out.inletOverview));

// Angelcam: loads, then a network drop and return
await page.goto(`${BASE}/#dewey-beach`); await page.waitForSelector('#media iframe', { timeout: 20000 }); await sleep(8000);
const a0 = await state(); const a0log = await page.evaluate(() => (window.__pvCamLog || []).map(e => e.ev));
await ctx.setOffline(true); await sleep(20000); const a1 = await state();
await ctx.setOffline(false); await sleep(10000); const a2 = await state();
const alog = await page.evaluate(() => (window.__pvCamLog || []).map(e => e.ev + (e.reason ? ':' + e.reason : '')));
out.angelcam = { loaded: a0, logAtLoad: a0log, offline: a1, afterOnline: a2, events: alog.slice(-8) };
console.log('angelcam', JSON.stringify(out.angelcam));

// switch through every camera (Pirate View's own full-screen order) 3 times: no leftovers
const order = ['#dewey-beach', '#bethany-ocean', '#bethany-north', '#bethany-south', '#inlet-north', '#inlet-overview', '#commander-hotel-14th-st', '#econo-lodge-29th-st'];
const seen = [];
for (let r = 0; r < 3; r++) for (const h of order) { await page.evaluate(h => { location.hash = h; }, h); await sleep(2500); seen.push({ h, ...(await state()) }); }
await page.evaluate(() => { location.hash = '#inlet-north'; }); const sw = await firstPlay(40);
const fin = await state();
out.switching = { switches: seen.length, maxVideos: Math.max(...seen.map(s => s.videos)), maxIframes: Math.max(...seen.map(s => s.iframes)), kinds: [...new Set(seen.map(s => s.h + ':' + s.kind))].length,
  hlsPlaysAfter: sw != null, final: fin };
console.log('switching', JSON.stringify(out.switching));
out.pageErrors = errors;
console.log('pageErrors', JSON.stringify(errors));
await browser.close();
