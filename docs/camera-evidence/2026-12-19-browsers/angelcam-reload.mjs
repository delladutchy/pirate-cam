import { createRequire } from 'node:module';
const req = createRequire('C:/Users/Jeff/projects/pirate-cam/tests/browser/x.js');
const { chromium } = req('playwright-core'); const { PNG } = req('playwright-core/lib/utilsBundle');
const BASE = process.env.BASE; const sleep = ms => new Promise(r => setTimeout(r, ms));
const b = await chromium.launch({ channel: 'msedge', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext(); const page = await ctx.newPage();
await page.goto(`${BASE}/__harness/cam.html`); await page.waitForFunction(() => window.__ready);
const lum = async () => { const p = PNG.sync.read(await page.locator('#media').screenshot()); let s = 0, n = p.data.length / 4, sq = 0;
  for (let i = 0; i < p.data.length; i += 4) { const v = (p.data[i] + p.data[i+1] + p.data[i+2]) / 3; s += v; sq += v * v; } const m = s / n; return [Math.round(m), Math.round(Math.sqrt(sq / n - m * m))]; };
await page.evaluate(() => window.__render({ name: 'Angel', kind: 'iframe', src: 'https://v.angelcam.com/iframe?autoplay=1&v=27r3vv4pyx' }));
for (let run = 0; run < 3; run++) {
  await sleep(15000);
  const pre = await lum();
  await page.evaluate(() => { window.__loadAt = null; }); await ctx.setOffline(true);
  await sleep(6000);
  const t0 = Date.now(); await ctx.setOffline(false);
  await page.evaluate(() => { const f = document.querySelector('#media iframe'); f.addEventListener('load', () => window.__loadAt = Date.now(), { once: true }); });
  const series = [];
  for (let i = 0; i < 40; i++) { series.push([Date.now() - t0, ...(await lum())]); await sleep(150); }
  const loadAt = await page.evaluate(() => window.__loadAt);
  console.log(JSON.stringify(await page.evaluate(() => (window.__pvCamLog||[]).slice(-6).map(e => e.ev + (e.reason ? ":" + e.reason : "")))));
  console.log(JSON.stringify({ run, before: pre, iframeLoadMs: loadAt ? loadAt - t0 : null, series: series.map(s => s.join(':')).join(' ') }));
}
await b.close();
