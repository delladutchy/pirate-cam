// Drives headless Edge through camera fault scenarios against server.mjs and prints a timeline of what
// a viewer would see: playing (currentTime advancing), frozen, or the failure screen.
// usage: node scenarios.mjs <scenario|all> [--json out.json]
import { launch, newPage } from './browser.mjs';
import { writeFileSync } from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:8787';
const SRC = `${BASE}/fake/live/playlist.m3u8`;
const ctl = q => fetch(`${BASE}/ctl?${q}`).then(r => r.json());
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function open(browser) {
  const { ctx, page } = await newPage(browser);
  await page.goto(`${BASE}/__harness/cam.html`);
  await page.waitForFunction(() => window.__ready);
  return { ctx, page };
}
// sample the viewer state every second for `secs`, classifying each second
async function watch(page, secs, label, out) {
  let lastT = null;
  for (let i = 0; i < secs; i++) {
    const s = await page.evaluate(() => window.__state());
    const playing = s.t != null && lastT != null && s.t > lastT + 0.2 && !s.fail;
    const cls = s.fail ? 'FAIL' : playing ? 'play' : s.t == null ? 'none' : 'frozen';
    out.push({ label, i, cls, ...s });
    lastT = s.t;
    await sleep(1000);
  }
}
const summary = (rows, label) => {
  const r = rows.filter(x => x.label === label && !x.done);
  const runs = []; for (const x of r) { if (!runs.length || runs.at(-1).cls !== x.cls) runs.push({ cls: x.cls, n: 0, status: x.status }); runs.at(-1).n++; }
  return `${label.padEnd(14)} ` + runs.map(x => `${x.cls}×${x.n}${x.status ? `(${x.status})` : ''}`).join(' → ');
};
async function firstPlay(page, maxS = 60, throughFail = false) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < maxS * 1000) {
    const s = await page.evaluate(() => window.__state());
    if (s.fail && !throughFail) return { ms: null, fail: s.fail }; // throughFail: the panel may be up while retries continue
    if (!s.fail && s.t != null && s.t > 0.3 && last != null && s.t > last) return { ms: Date.now() - t0 }; // moving, and no panel over it
    last = s.t; await sleep(200);
  }
  return { ms: null };
}

const S = {
  async startup(b) { // cold start time to moving picture, 5 runs
    const res = [];
    for (let k = 0; k < 5; k++) {
      await ctl('mode=ok'); const { ctx, page } = await open(b);
      await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
      res.push((await firstPlay(page)).ms); await ctx.close();
    }
    return { firstPlayMs: res };
  },
  async outage(b, rows) { // stream down 30 s, then back for 60 s
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page);
    await watch(page, 5, 'before', rows);
    await ctl('mode=down'); await watch(page, 30, 'down', rows);
    await ctl('mode=ok'); await watch(page, 60, 'restored', rows);
    const r = await page.evaluate(() => window.__state()); await ctx.close();
    return { recovered: rows.filter(x => x.label === 'restored' && !x.done).slice(-5).every(x => x.cls === 'play'), end: r };
  },
  async freeze(b, rows) { // playlist stops advancing for 60 s (encoder stuck), then resumes
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page);
    await watch(page, 5, 'before', rows);
    await ctl('mode=freeze'); await watch(page, 60, 'frozen-src', rows);
    await ctl('mode=ok'); await watch(page, 60, 'resumed', rows);
    await ctx.close();
    return { recovered: rows.filter(x => x.label === 'resumed').slice(-5).every(x => x.cls === 'play') };
  },
  async session(b, rows) { // the server forgets this viewer's session (Wowza session expiry): old chunklist 404s
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page);
    await watch(page, 5, 'before', rows);
    await ctl('mode=newsession'); await watch(page, 60, 'new-session', rows);
    await ctx.close();
    return { recovered: rows.filter(x => x.label === 'new-session').slice(-5).every(x => x.cls === 'play') };
  },
  async hang(b, rows) { // server stops answering (requests hang) for 40 s
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page);
    await watch(page, 5, 'before', rows);
    await ctl('mode=hang'); await watch(page, 40, 'hang', rows);
    await ctl('mode=ok'); await watch(page, 60, 'answering', rows);
    await ctx.close();
    return { recovered: rows.filter(x => x.label === 'answering').slice(-5).every(x => x.cls === 'play') };
  },
  async startdown(b, rows) { // camera opened while the stream is down, comes back 20 s later
    await ctl('mode=down'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await watch(page, 20, 'down-at-open', rows);
    await ctl('mode=ok'); await watch(page, 60, 'up', rows);
    await ctx.close();
    return { recovered: rows.filter(x => x.label === 'up').slice(-5).every(x => x.cls === 'play') };
  },
  async offline(b, rows) { // the device loses its network for 30 s (Wi-Fi drop / sleep), then regains it
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page);
    await watch(page, 5, 'before', rows);
    await ctx.setOffline(true); await watch(page, 30, 'offline', rows);
    await ctx.setOffline(false); await watch(page, 60, 'online', rows);
    await ctx.close();
    return { recovered: rows.filter(x => x.label === 'online').slice(-5).every(x => x.cls === 'play') };
  },
  async switching(b) { // switch cameras 200 times: hls ↔ iframe ↔ hls, then measure leftovers and heap
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    const cdp = await ctx.newCDPSession(page);
    const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
    const counts = async () => {
      const { result } = await cdp.send('Runtime.evaluate', { expression: 'Hls', returnByValue: false });
      const objs = result.objectId ? await cdp.send('Runtime.queryObjects', { prototypeObjectId: (await cdp.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true })).result.find(p => p.name === 'prototype').value.objectId }) : null;
      const n = objs ? (await cdp.send('Runtime.callFunctionOn', { objectId: objs.objects.objectId, functionDeclaration: 'function(){return this.length}', returnByValue: true })).result.value : null;
      const v = await cdp.send('Runtime.evaluate', { expression: '(()=>{const o=[];return o})()' }); void v;
      return { hlsInstances: n };
    };
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC); await firstPlay(page);
    const h0 = await heap();
    for (let k = 0; k < 200; k++) {
      await page.evaluate(([src, k]) => window.__render(k % 2 ? { kind: 'iframe', name: 'Blank', src: 'about:blank' } : { kind: 'hls', name: 'Test', src }), [SRC, k]);
      await sleep(k % 10 === 0 ? 1500 : 150);
    }
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC); const fp = await firstPlay(page);
    await sleep(3000);
    const h1 = await heap(), c = await counts(), s = await page.evaluate(() => window.__state());
    await ctx.close();
    return { heapBeforeMB: +(h0 / 1e6).toFixed(1), heapAfterMB: +(h1 / 1e6).toFixed(1), liveHlsInstances: c.hlsInstances, videosInDom: s.videos, iframesInDom: s.iframes, playsAfter: fp.ms != null };
  },
};

// ---------- scenarios for the new behaviour, and long runs ----------
const recoveredAt = (rows, label) => rows.filter(x => x.label === label && !x.done).slice(-5).every(x => x.cls === 'play');
const setHidden = (page, hidden) => page.evaluate(h => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => h ? 'hidden' : 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
const reqs = async () => (await (await fetch(`${BASE}/fake/log`)).json());
Object.assign(S, {
  async hlsjsfail(b, rows) { // hls.js itself fails to download the first time (network blip), then works
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    let blocked = true;
    await page.route('**/vendor/hls.light.min.js', r => blocked ? r.abort() : r.continue());
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await watch(page, 6, 'hlsjs-blocked', rows);
    blocked = false; await watch(page, 30, 'hlsjs-ok', rows);
    await ctx.close();
    return { recovered: recoveredAt(rows, 'hlsjs-ok') };
  },
  async visibility(b, rows) { // page hidden 2 min (other tab / app in background), then visible again
    await ctl('mode=ok&clearlog=1'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page); await watch(page, 5, 'before', rows);
    await setHidden(page, true); await sleep(45000);
    const t = Date.now() - 15000; const during = (await reqs()).filter(x => x.t > t).length;
    await sleep(75000);
    await setHidden(page, false); const back = Date.now();
    const fp = await firstPlay(page, 30);
    await watch(page, 20, 'visible-again', rows);
    await ctx.close();
    return { requestsWhileHiddenLast15s: during, playingAgainMs: fp.ms, recovered: recoveredAt(rows, 'visible-again') }; // fp.ms: from visible to moving picture
  },
  async freezepage(b, rows) { // the browser freezes the page (phone asleep / app backgrounded) for 3 min, then resumes
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    const cdp = await ctx.newCDPSession(page);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page); await watch(page, 5, 'before', rows);
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    await sleep(180000);
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
    await watch(page, 40, 'resumed-page', rows);
    const log = await page.evaluate(() => (window.__pvCamLog || []).map(e => e.ev));
    await ctx.close();
    return { recovered: recoveredAt(rows, 'resumed-page'), events: log.slice(-8) };
  },
  async soak(b, rows) { // 20 cycles: stream down 20–40 s / up 40 s, alternating outage kinds; one page all along
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    const cdp = await ctx.newCDPSession(page).catch(() => null); // Chromium only: heap size is skipped elsewhere
    const heap = async () => { if (!cdp) return NaN; await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page);
    const h0 = await heap(); const kinds = ['down', 'session', 'hang', 'freeze', 'offline']; const cycles = [];
    for (let k = 0; k < 20; k++) {
      const kind = kinds[k % kinds.length], downS = 20 + (k % 3) * 10;
      if (kind === 'session') await ctl('mode=newsession'); else if (kind === 'offline') await ctx.setOffline(true); else await ctl(`mode=${kind}`);
      await sleep(downS * 1000);
      if (kind === 'offline') await ctx.setOffline(false); else if (kind !== 'session') await ctl('mode=ok');
      const back = Date.now(); const fp = await firstPlay(page, 45, true);
      cycles.push({ k, kind, downS, recoveredMs: fp.ms != null ? Date.now() - back : null });
      await sleep(20000);
    }
    const h1 = await heap(), s = await page.evaluate(() => window.__state());
    const log = await page.evaluate(() => window.__pvCamLog || []);
    await ctx.close();
    const ok = cycles.filter(c => c.recoveredMs != null);
    return { cycles: cycles.length, recovered: ok.length, maxRecoveryMs: Math.max(...ok.map(c => c.recoveredMs)), medianRecoveryMs: ok.map(c => c.recoveredMs).sort((a, b) => a - b)[ok.length >> 1],
      failedCycles: cycles.filter(c => c.recoveredMs == null), heapStartMB: +(h0 / 1e6).toFixed(1), heapEndMB: +(h1 / 1e6).toFixed(1), videosInDom: s.videos, logEvents: log.length };
  },
  async blip(b, rows) { // 1.5 s network blip while playing: must not tear the picture down
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page); await watch(page, 5, 'before', rows);
    await ctx.setOffline(true); await sleep(1500); await ctx.setOffline(false);
    await watch(page, 20, 'after-blip', rows);
    const ev = await page.evaluate(() => (window.__pvCamLog || []).map(e => e.ev));
    await ctx.close();
    return { rebuilds: ev.filter(e => e === 'rebuild').length, playedThrough: rows.filter(x => x.label === 'after-blip' && !x.done).slice(1).every(x => x.cls === 'play') };
  },
  async longhide(b, rows) { // hidden 10 min, then visible: back at live within seconds, not behind / frozen
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC);
    await firstPlay(page);
    await setHidden(page, true); await sleep(600000);
    await setHidden(page, false); const back = Date.now(); const fp = await firstPlay(page, 40);
    await watch(page, 20, 'after-longhide', rows);
    await ctx.close();
    return { playingAgainMs: fp.ms, recovered: recoveredAt(rows, 'after-longhide') }; // fp.ms: from visible to moving picture
  },
  async longplay(b) { // 15 min of continuous live playback: memory and buffered range stay bounded
    await ctl('mode=ok'); const { ctx, page } = await open(b);
    const cdp = await ctx.newCDPSession(page);
    const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
    await page.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), SRC); await firstPlay(page);
    const samples = [];
    for (let m = 0; m <= 15; m++) {
      const r = await page.evaluate(() => { const v = document.querySelector('video'); let held = 0; for (let i = 0; i < v.buffered.length; i++) held += v.buffered.end(i) - v.buffered.start(i); return { t: v.currentTime, held }; });
      samples.push({ min: m, heapMB: +((await heap()) / 1e6).toFixed(1), bufferedSecs: +r.held.toFixed(0), t: +r.t.toFixed(0) });
      if (m < 15) await sleep(60000);
    }
    await ctx.close();
    return { samples };
  },
});

const want = process.argv[2] || 'all';
const browser = await launch();
const results = {}, rows = [];
for (const [name, fn] of Object.entries(S)) {
  if (want !== 'all' && !want.split(',').includes(name)) continue;
  const t = Date.now();
  try { results[name] = await fn(browser, rows); } catch (e) { results[name] = { error: String(e) }; }
  results[name].secs = Math.round((Date.now() - t) / 1000);
  const labels = [...new Set(rows.filter(r => r.label && !r.done).map(r => r.label))];
  for (const l of labels) console.log('  ' + summary(rows, l));
  rows.forEach(r => r.done = true);
  console.log(name, JSON.stringify(results[name]));
}
await browser.close();
const j = process.argv.indexOf('--json'); if (j > 0) writeFileSync(process.argv[j + 1], JSON.stringify({ results, rows }, null, 1));
