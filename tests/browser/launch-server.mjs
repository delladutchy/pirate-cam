// Launch test server: serves a Pirate View checkout (ROOT) as static files, proxies /api/* to the
// production deployment (so the page gets the same data it gets on Vercel), and injects a passive
// probe (probe.js) as the first script in <head>. The probe posts its report to /__lab/report.
// Nothing in the checkout is modified.
import http from 'node:http';
import { readFileSync, existsSync, statSync, appendFileSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = process.env.ROOT || join(HERE, '..', '..'); // the checkout this file lives in
const PORT = +process.env.PORT || 8790;
const UP = process.env.UPSTREAM || 'https://pirate-cam.vercel.app';
const LABEL = process.env.LABEL || 'x';
const OUT = process.env.OUT || join(HERE, 'out', `launch-${LABEL}.jsonl`);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const apiCache = new Map(); // API_CACHE=1: one upstream answer per URL for the server's lifetime (steadier A/B runs)

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/__lab/report' && req.method === 'POST') {
      let body = ''; for await (const c of req) body += c;
      appendFileSync(OUT, body.replace(/\n/g, ' ') + '\n');
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*' }); return res.end();
    }
    if (u.pathname === '/__lab/probe.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      return res.end(readFileSync(join(HERE, 'launch-probe.js')));
    }
    if (u.pathname.startsWith('/api/')) {
      const key = u.pathname + u.search;
      let hit = process.env.API_CACHE && apiCache.get(key);
      if (!hit) {
        const r = await fetch(UP + key, { headers: { accept: req.headers.accept || '*/*' } });
        hit = { status: r.status, type: r.headers.get('content-type') || 'application/json', body: Buffer.from(await r.arrayBuffer()) };
        if (process.env.API_CACHE && r.ok) apiCache.set(key, hit);
      }
      res.writeHead(hit.status, { 'Content-Type': hit.type, 'Cache-Control': 'no-store' });
      return res.end(hit.body);
    }
    let p = u.pathname === '/' ? '/index.html' : decodeURIComponent(u.pathname);
    const file = normalize(join(ROOT, p));
    if (!file.startsWith(normalize(ROOT)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    let data = readFileSync(file);
    if (p === '/index.html') data = Buffer.from(data.toString().replace('<meta charset="utf-8">', '<meta charset="utf-8"><script src="/__lab/probe.js"></script>'));
    // Vercel serves static files with revalidation (max-age=0, must-revalidate); no-cache is the same behaviour
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch (e) {
    res.writeHead(502); res.end(String(e));
  }
}).listen(PORT, () => console.log(`lab ${LABEL} on http://localhost:${PORT} serving ${ROOT}`));
