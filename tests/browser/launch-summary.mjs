// Per-run launch metrics and medians per variant.
//   node launch-summary.mjs <filter-regex on run label> <file.jsonl> [file …]
import { readFileSync, existsSync } from 'node:fs';
const [filter, ...files] = process.argv.slice(2);
const re = new RegExp(filter);
const rows = [];
for (const f of files) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').trim().split('\n')) {
    let P; try { P = JSON.parse(line); } catch { continue; }
    if (!re.test(P.run || '')) continue;
    rows.push(metrics(P));
  }
}
function metrics(P) {
  const mk = k => P.marks.find(m => m.k === k);
  const at = k => { const m = mk(k); return m ? (m.at ?? m.t) : null; };
  const ready = P.state.find(s => s.s === 'ready')?.t ?? null;
  const camAdd = P.media.find(m => m.add === 'iframe' || m.add === 'video')?.t ?? null;
  const camUp = P.media.find(m => m.ev === 'iframe-load' || m.ev === 'video-firstframe')?.t ?? null;
  const blocks = P.blocks || [];
  const sumB = lim => blocks.filter(b => b.t < lim).reduce((a, b) => a + b.ms, 0);
  const firstMove = P.moves[0]?.t ?? 0;
  const maxScored = Math.max(0, ...P.scored.map(s => s.n));
  const variant = (P.run || '').replace(/^sim-(cold|stale)-/, '').replace(/-\d+$/, '') || P.tag;
  return {
    variant, run: P.run, ric: P.ric,
    fcp: at('first-contentful-paint'), dcl: at('dcl'), ready, score: at('score-shown'),
    camAdd, camUp, camWait: camUp != null && camAdd != null ? camUp - camAdd : null,
    blk4s: sumB(4000), blk8s: sumB(8000), maxBlk: Math.max(0, ...blocks.filter(b => b.t < 8000).map(b => b.ms)),
    rebuilds: P.spots.length, cards: P.cards.length,
    laterJumps: P.moves.filter(m => m.t > firstMove + 150).length,
    allScored: P.scored.find(s => s.n === maxScored)?.t ?? null, scored: maxScored,
    req8s: P.res.filter(r => r.s < 8000 && r.i === 'fetch').length,
    errors: P.errors.length,
  };
}
const cols = ['fcp', 'dcl', 'ready', 'camAdd', 'camUp', 'camWait', 'blk4s', 'blk8s', 'maxBlk', 'rebuilds', 'cards', 'laterJumps', 'allScored', 'scored', 'req8s', 'errors'];
const pad = (s, n = 8) => String(s ?? '-').padStart(n);
console.log(pad('run', 26), cols.map(c => pad(c)).join(''));
for (const r of rows) console.log(pad(r.run, 26), cols.map(c => pad(r[c])).join(''));
const med = a => { const b = a.filter(x => x != null).sort((x, y) => x - y); return b.length ? b[Math.floor((b.length - 1) / 2)] : null; };
console.log('--- medians ---');
for (const v of [...new Set(rows.map(r => r.variant))]) {
  const rs = rows.filter(r => r.variant === v);
  console.log(pad(`${v} (n=${rs.length})`, 26), cols.map(c => pad(med(rs.map(r => r[c])))).join(''));
}
