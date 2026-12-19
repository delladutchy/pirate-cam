// Test server for Pirate View camera reliability.
//  • serves the app checkout (ROOT) as static files
//  • /fake/live/playlist.m3u8 (+ chunklist + segments): a LIVE HLS stream made of real DelDOT .ts
//    segments, sliding window like Wowza, with faults switchable at runtime:
//      POST/GET /ctl?mode=ok|down|freeze|hang|session404|slow|empty  (&ms= for slow)
//  • /fake/log : every request the stream received (for asserting retry behaviour)
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = process.env.ROOT || join(HERE, '..', '..'); // the checkout this file lives in
const SEGDIR = process.env.SEGDIR || join(HERE, 'segs'); // filled by fetch-segments.mjs
const PORT = +process.env.PORT || 8787;
const SEG = readdirSync(SEGDIR).filter(f => f.endsWith('.ts')).sort().slice(0, 3).map(f => readFileSync(join(SEGDIR, f)));
if (SEG.length < 3) throw new Error(`need 3 .ts segments in ${SEGDIR}: run node fetch-segments.mjs`);
// segment durations as fetch-segments.mjs recorded them; the stream loops the three segments
const META = join(SEGDIR, 'segments.json');
const DURS = existsSync(META) ? JSON.parse(readFileSync(META, 'utf8')).durations : [8.27, 8.27, 8.27], WINDOW = 3;
const CYCLE = DURS.reduce((a, b) => a + b, 0);
const durOf = q => DURS[q % DURS.length];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

let t0 = Date.now(), mode = 'ok', slowMs = 0, frozenAt = null, session = 1;
const log = [];

function seqNow() { // newest segment whose start time has passed, with a full window behind it at time 0
  const el = ((frozenAt ?? Date.now()) - t0) / 1000;
  let q = Math.floor(el / CYCLE) * DURS.length, t = Math.floor(el / CYCLE) * CYCLE;
  while (t + durOf(q) <= el) t += durOf(q++);
  return q + WINDOW;
}
function chunklist() {
  const last = seqNow(), first = Math.max(0, last - WINDOW + 1);
  let s = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...DURS))}\n#EXT-X-MEDIA-SEQUENCE:${first}\n#EXT-X-DISCONTINUITY-SEQUENCE:${Math.floor(first / SEG.length)}\n`;
  for (let q = first; q <= last; q++) {
    if (q % SEG.length === 0 && q !== first) s += '#EXT-X-DISCONTINUITY\n'; // the loop restarts timestamps
    s += `#EXTINF:${durOf(q)},\nmedia_s${session}_${q}.ts\n`;
  }
  return s;
}
const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/ctl') {
    const m = u.searchParams.get('mode');
    if (m) {
      if (m === 'freeze') frozenAt = Date.now(); else if (mode === 'freeze') { t0 += Date.now() - frozenAt; frozenAt = null; }
      if (m === 'newsession') { session++; } else mode = m;
      slowMs = +(u.searchParams.get('ms') || 0);
      if (u.searchParams.has('reset')) { t0 = Date.now(); frozenAt = null; }
    }
    if (u.searchParams.has('clearlog')) log.length = 0;
    res.writeHead(200, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ mode, session, seq: seqNow() }));
  }
  if (u.pathname === '/fake/log') { res.writeHead(200, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify(log)); }
  if (u.pathname.startsWith('/fake/live/')) {
    const f = u.pathname.slice('/fake/live/'.length);
    log.push({ t: Date.now(), f, mode });
    if (mode === 'slow' && slowMs) await new Promise(r => setTimeout(r, slowMs));
    if (mode === 'down') { res.writeHead(503, cors); return res.end(); }
    if (mode === 'hang') return; // never answers: the socket stays open
    if (f === 'playlist.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', ...cors });
      return res.end(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=500060,CODECS="avc1.64001f",RESOLUTION=1280x720\nchunklist_s${session}.m3u8\n`);
    }
    const cm = f.match(/^chunklist_s(\d+)\.m3u8$/);
    if (cm) {
      if (+cm[1] !== session || mode === 'session404') { res.writeHead(404, cors); return res.end(); }
      if (mode === 'empty') { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', ...cors }); return res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:9\n#EXT-X-MEDIA-SEQUENCE:0\n'); }
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', ...cors }); return res.end(chunklist());
    }
    const sm = f.match(/^media_s(\d+)_(\d+)\.ts$/);
    if (sm) {
      if (+sm[1] !== session || mode === 'session404') { res.writeHead(404, cors); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'video/mp2t', ...cors }); return res.end(SEG[+sm[2] % SEG.length]);
    }
    res.writeHead(404, cors); return res.end();
  }
  // static files from the checkout (and the harness page)
  let p = u.pathname === '/' ? '/index.html' : decodeURIComponent(u.pathname);
  const base = p.startsWith('/__harness/') ? HERE : ROOT;
  if (p.startsWith('/__harness/')) p = p.slice('/__harness'.length);
  const file = normalize(join(base, p));
  if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(readFileSync(file));
}).listen(PORT, () => console.log(`harness on http://localhost:${PORT}`));
