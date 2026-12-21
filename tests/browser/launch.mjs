// Cold / returning-visitor launches against launch-server.mjs (one server per checkout), probe reports to out/.
//   node launch.mjs <browser chrome|webkit> <scenario cold|stale> <runs> <tag=url> [<tag=url> …]
// env: NET=4g|none (Chrome only: CDP throttling), CPU=<rate> (Chrome only), DUR=<ms>, SWITCH=1
// Variants are interleaved run by run (A, B, A, B, …) so network weather hits both alike.
import { chromium, webkit, devices } from 'playwright-core';
import { appendFileSync } from 'node:fs';

const [browserName, scenario, runsArg, ...targets] = process.argv.slice(2);
const RUNS = +runsArg || 3, DUR = +process.env.DUR || 15000, NET = process.env.NET || 'none', CPU = +process.env.CPU || 1;
const OUT = process.env.OUT || `out/launch-${browserName}-${scenario}-${NET}-cpu${CPU}${process.env.SWITCH ? '-switch' : ''}.jsonl`;
const variants = targets.map(t => { const [tag, url] = t.split('='); return { tag, url }; });
const dev = devices['iPhone 15'];
// a Home Screen app has the whole screen (no Safari toolbars): 393 × 852 CSS px on an iPhone 15
const ctxOpts = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: dev.userAgent };

const browser = browserName === 'chrome'
  ? await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] })
  : await webkit.launch({ headless: true });

async function throttle(page) {
  if (browserName !== 'chrome') return;
  const cdp = await page.context().newCDPSession(page);
  if (NET === '4g') await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: 9e6 / 8, uploadThroughput: 1.5e6 / 8 });
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
}
async function launchOnce(ctx, url, run) {
  const page = await ctx.newPage();
  await throttle(page);
  const sep = url.includes('?') ? '&' : '?';
  await page.goto(`${url}/${sep}probe=${DUR}&run=${run}${process.env.SWITCH ? '&switch=1' : ''}${process.env.HASH ? '#' + process.env.HASH : ''}`, { waitUntil: 'commit' });
  const rep = await page.waitForFunction(() => window.__probeReport, null, { timeout: DUR + 240000, polling: 500 }).then(h => h.jsonValue());
  await page.close();
  return rep;
}

for (let i = 0; i < RUNS; i++) {
  for (const v of variants) {
    const ctx = await browser.newContext(ctxOpts);
    try {
      if (scenario === 'stale') {
        // a returning visitor: the app was used hours ago, so its stored copies are old (forecast copies are
        // shown at once and refreshed; live readings are fetched again) — HTTP cache warm
        const p = await ctx.newPage(); await p.goto(`${v.url}/?probe=1000`); await p.waitForTimeout(25000);
        await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('pv:c:') || k.startsWith('pv:fb:')) { try { const e = JSON.parse(localStorage.getItem(k)); e.at -= 3 * 3600e3; localStorage.setItem(k, JSON.stringify(e)); } catch {} } });
        await p.close();
      }
      const rep = await launchOnce(ctx, v.url, `${v.tag}-${i}`);
      rep.tag = v.tag; rep.cfg = { browser: browserName, scenario, NET, CPU, i };
      appendFileSync(OUT, JSON.stringify(rep) + '\n');
      console.log(`${v.tag} run ${i}: ready ${rep.state.find(s => s.s === 'ready')?.t ?? '-'} ms, rebuilds ${rep.spots.length}, moves ${rep.moves.length}, cam ${JSON.stringify(rep.media.filter(e => e.ev).slice(0, 1))}`);
    } catch (e) { console.log(`${v.tag} run ${i}: FAILED ${e.message.split('\n')[0]}`); }
    await ctx.close();
  }
}
await browser.close();
console.log('wrote', OUT);
