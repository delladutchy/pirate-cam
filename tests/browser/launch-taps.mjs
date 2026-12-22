// Does a beach tap survive the beach row being rebuilt under the finger?
// Loads the page, waits until it's idle, then for each trial: finger down on a beach button, the row is
// rebuilt exactly as a data arrival rebuilds it (same HTML), finger up. Control: no rebuild.
//   node launch-taps.mjs <chrome|webkit> <url of a launch-server.mjs>   (Chrome holds each touch 120 ms; Playwright's
//   WebKit taps down+up at once, so there the rebuild lands after the tap and only the control is meaningful)
import { chromium, webkit } from 'playwright-core';
const [bn, url] = process.argv.slice(2);
const b = bn === 'chrome' ? await chromium.launch({ channel: 'chrome', headless: true }) : await webkit.launch({ headless: true });
const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
await page.goto(url + '/?probe=2000');
await page.waitForFunction(() => document.querySelectorAll('#spots .sv:not(.muted)').length >= 3, null, { timeout: 60000 });
await page.waitForTimeout(3000);
const targets = ['bethany', 'dewey', 'southside', 'dewey'];
const res = { control: [0, 0], rebuilt: [0, 0] };
for (const mode of ['control', 'rebuilt']) {
  for (let k = 0; k < 8; k++) {
    const id = targets[k % targets.length];
    const box = await page.locator(`#spots [data-spot="${id}"]`).boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    // rebuild on finger-down: the same innerHTML assignment app.js renderSpotNav() makes
    await page.evaluate(m => { window.__rb = m === 'rebuilt'; if (!window.__rbHook) { window.__rbHook = 1; document.addEventListener('touchstart', () => { if (window.__rb) { const n = document.querySelector('#spots'); setTimeout(() => { n.innerHTML = n.innerHTML; }, 40); } }, { capture: true, passive: true }); } }, mode);
    if (bn === 'chrome') {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await page.waitForTimeout(120); // a normal tap holds ~80–150 ms; the rebuild lands 40 ms in
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    } else {
      await page.touchscreen.tap(x, y); // WebKit: Playwright's tap is down+up at once; the rebuild comes after
    }
    await page.waitForTimeout(700);
    const active = await page.evaluate(() => document.querySelector('#spots .spot.active')?.dataset.spot);
    res[mode][active === id ? 0 : 1]++;
    console.log(mode, 'tap', id, '→ active', active, active === id ? 'ok' : 'LOST');
  }
}
console.log(bn, 'taps registered / lost:', JSON.stringify(res));
// a beach row scrolled sideways (to the Ocean City beaches): does a rebuild move it?
const sc = await page.evaluate(async () => {
  const n = document.querySelector('#spots'); n.scrollLeft = 200; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const before = n.scrollLeft; n.innerHTML = n.innerHTML; const sync = n.scrollLeft;
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { before, sync, after: n.scrollLeft, max: n.scrollWidth - n.clientWidth };
});
console.log(bn, 'row scroll before/after rebuild:', JSON.stringify(sc));
await b.close();
