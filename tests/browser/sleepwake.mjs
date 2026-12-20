// Device sleep as the page's timers see it: the clock jumps 20 min with no timer running in between
// (Playwright's fake clock), while real hls.js plays a stream from the fault server.
import { launch, newPage } from './browser.mjs';
const BASE = process.env.BASE || 'http://localhost:8789';
const b = await launch();
const { ctx, page: p } = await newPage(b);
await p.clock.install();
await p.goto(`${BASE}/__harness/cam.html`); await p.waitForFunction(() => window.__ready);
await p.evaluate(src => window.__render({ kind: 'hls', name: 'Test', src }), `${BASE}/fake/live/playlist.m3u8`);
const t = () => p.evaluate(() => window.__state());
const wait = ms => new Promise(r => setTimeout(r, ms));
let s; for (let i = 0; i < 40; i++) { await wait(500); s = await t(); if (s.camState === 'playing' || s.camState === 'stalled') break; } // stalled: it has played (DelDOT's live edge pauses)
console.log('before', JSON.stringify(s));
await p.clock.pauseAt(new Date(Date.now()));          // stop page time …
await wait(3000);
await p.clock.fastForward('20:00');                     // … then jump it 20 min (the wake)
await p.clock.resume();
const after = []; for (let i = 0; i < 20; i++) { await wait(1000); after.push(await t()); }
const log = await p.evaluate(() => (window.__pvCamLog || []).map(e => e.ev + (e.reason ? ':' + e.reason : '') + (e.gapMs ? ':' + Math.round(e.gapMs / 1000) + 's' : '')));
console.log('events', JSON.stringify(log));
console.log('after', JSON.stringify(after.map(x => `${x.camState}:${x.t?.toFixed(1)}`)));
await b.close();
