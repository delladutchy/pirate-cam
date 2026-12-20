// Downloads three consecutive segments of a real DelDOT camera (default SCAM098, Indian River Inlet north) into
// ./segs, for server.mjs's simulated live stream. The segments are not kept in git (public camera footage, ~1.5 MB).
// usage: node fetch-segments.mjs [SCAM098]
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const cam = process.argv[2] || 'SCAM098';
const base = `https://video.deldot.gov/live/${cam}.stream/`;
const out = fileURLToPath(new URL('./segs/', import.meta.url));
const text = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.text(); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chunk = (await text(base + 'playlist.m3u8')).split('\n').find(l => l.startsWith('chunklist')).trim();
const got = new Map(); // media sequence → { name, dur }
for (let i = 0; i < 40 && got.size < 3; i++) {
  const pl = await text(base + chunk);
  let seq = +pl.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1], dur = null;
  for (const l of pl.split('\n').map(s => s.trim())) {
    if (l.startsWith('#EXTINF:')) dur = parseFloat(l.slice(8));
    else if (l && !l.startsWith('#')) { if (!got.has(seq)) got.set(seq, { name: l, dur }); seq++; }
  }
  if (got.size < 3) await sleep(4000);
}
const seqs = [...got.keys()].sort((a, b) => a - b).slice(0, 3);
if (seqs.length < 3 || seqs[2] - seqs[0] !== 2) throw new Error('could not collect three consecutive segments; try again');
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const durs = [];
for (const [k, s] of seqs.entries()) {
  const r = await fetch(base + got.get(s).name); if (!r.ok) throw new Error(`${r.status} segment`);
  writeFileSync(join(out, `seg${k}.ts`), Buffer.from(await r.arrayBuffer())); durs.push(got.get(s).dur);
}
const duration = Math.max(...durs);
writeFileSync(join(out, 'segments.json'), JSON.stringify({ cam, fetched: new Date().toISOString(), durations: durs, duration }, null, 1));
console.log(`saved 3 segments of ${cam} (${durs.join(', ')} s) to ${out}`);
