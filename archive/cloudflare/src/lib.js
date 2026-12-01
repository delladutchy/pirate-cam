// Pirate View archive Worker logic (imported by worker.js; a Worker entry may export only handlers).
// Cloudflare Workers Free + R2. Deliberately thin: on the Free plan a scheduled run gets 10 ms of CPU,
// so all collection work happens in the Vercel function (/api/archive?backend=r2) and this Worker only
// schedules, checks, stores and enforces the budgets below.
//
// Each run (cron :07, retry :37), in this order — every guard fails CLOSED (no write, no collector call):
//   1. kill switch: if the object status/KILL exists → stop
//   2. this hour already stored → stop (idempotent; at-least-once safe)
//   3. usage ledger status/usage.json must be readable (missing only on a brand-new, empty bucket)
//   4. hard storage cutoff: stored bytes + safety margin must stay under HARD_STOP_BYTES (≤ 8 GB of the
//      10 GB free allowance) → otherwise stop permanently until an admin raises nothing / frees space
//   5. monthly budgets: R2 writes and reads, and the Vercel collector's self-reported CPU → stop for the month
//   6. call the collector, put the bundle with its sha256 (R2 rejects mismatched bytes), refuse a bundle
//      that would cross the cutoff, then advance cursors and the ledger
// v1/ may later be protected by an R2 bucket lock; status/ stays mutable. No public URL (workers_dev off).
const HOUR = 3600e3;
export const ALLOWANCE_BYTES = 10e9;                 // R2 free tier: 10 GB-month (Standard storage)
export const HARD_STOP_MAX = 8e9;                    // the cutoff can never be configured above 8 GB (80 %)
export const MARGIN_BYTES = 0.25e9;                  // allowance for objects the ledger does not count (journal, status)
export const THRESHOLDS = [[0.80, 'stop80'], [0.75, 'warn75'], [0.70, 'warn70']];
export const DEFAULT_BUDGET = { classA: 100000, classB: 1000000, collectorCpuMs: 30 * 60e3 };   // per month
export const BUDGET_MAX = { classA: 500000, classB: 5000000, collectorCpuMs: 60 * 60e3 };       // never above half the free ops / 1 CPU-hour
export const levelOf = bytes => (THRESHOLDS.find(([f]) => bytes >= f * ALLOWANCE_BYTES) || [0, 'ok'])[1];
export const hourId = t => new Date(Math.floor(t / HOUR) * HOUR).toISOString().slice(0, 13);
export const bundleKey = h => `v1/hourly/${h.slice(0, 4)}/${h.slice(5, 7)}/${h.slice(8, 10)}/${h}.ndjson.gz`;
const num = (x, d) => (Number.isFinite(+x) && +x > 0 ? +x : d);
const enc = new TextEncoder();
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/**
 * Request authentication. Preferred: an Ed25519 signature made with SIGNING_KEY (a Worker secret, private JWK,
 * generated inside Cloudflare and never shown to anyone); Vercel holds only the PUBLIC key, so Vercel stores no
 * secret at all. Signed message: "pv-archive-v1\n<hour>\n<timestamp ms>\n<sha256 hex of the body>".
 * Fallback (legacy): the shared ARCHIVE_KEY header.
 */
export async function authHeaders(env, hour, body) {
  if (env.SIGNING_KEY) {
    const ts = String(Date.now());
    const bodyHash = hex(await crypto.subtle.digest('SHA-256', enc.encode(body)));
    const key = await crypto.subtle.importKey('jwk', JSON.parse(env.SIGNING_KEY), { name: 'Ed25519' }, false, ['sign']);
    const sig = await crypto.subtle.sign({ name: 'Ed25519' }, key, enc.encode(`pv-archive-v1\n${hour}\n${ts}\n${bodyHash}`));
    return { 'x-pv-ts': ts, 'x-pv-sig': b64url(sig) };
  }
  if (env.ARCHIVE_KEY) return { 'x-archive-key': env.ARCHIVE_KEY };
  throw new Error('no SIGNING_KEY or ARCHIVE_KEY configured');
}

/** Effective limits from env vars, clamped so that no configuration can exceed the safe maxima. */
export function limits(env) {
  return {
    hardStop: Math.min(num(env.HARD_STOP_BYTES, HARD_STOP_MAX), HARD_STOP_MAX),
    classA: Math.min(num(env.BUDGET_CLASS_A, DEFAULT_BUDGET.classA), BUDGET_MAX.classA),
    classB: Math.min(num(env.BUDGET_CLASS_B, DEFAULT_BUDGET.classB), BUDGET_MAX.classB),
    collectorCpuMs: Math.min(num(env.BUDGET_COLLECTOR_CPU_MS, DEFAULT_BUDGET.collectorCpuMs), BUDGET_MAX.collectorCpuMs),
  };
}

/** Wraps the R2 binding to count Class A (put) and Class B (head/get) operations for this run. */
function counted(bucket) {
  const ops = { a: 0, b: 0 };
  return { ops,
    head: k => { ops.b++; return bucket.head(k); },
    get: k => { ops.b++; return bucket.get(k); },
    put: (k, v, o) => { ops.a++; return bucket.put(k, v, o); } };
}
async function readJSON(R, key) {
  const o = await R.get(key);
  if (!o) return { missing: true };
  try { return { value: JSON.parse(await o.text()) }; } catch { return { corrupt: true }; }
}

export async function runHour(env, scheduledTime, trigger, fetchImpl = fetch) {
  const R = counted(env.ARCHIVE), L = limits(env);
  const hour = hourId(scheduledTime), key = bundleKey(hour), at = new Date().toISOString(), month = hour.slice(0, 7);
  const done = async (entry, usage = null) => {
    if (usage) {   // ledger: every stored byte and every R2 operation of this run, by month
      const m = (usage.months ||= {})[month] ||= { bytes: 0, classA: 0, classB: 0, collectorCpuMs: 0, collectorWallMs: 0, runs: 0 };
      m.classA += R.ops.a + 2; m.classB += R.ops.b + 1; // + the ledger/log puts and the log read below
      usage.updatedAt = at;
      await env.ARCHIVE.put('status/usage.json', JSON.stringify(usage), { httpMetadata: { contentType: 'application/json' } });
    }
    const last = (await readJSON(env.ARCHIVE, 'status/last.json')).value || {};
    const recent = [entry, ...(last.recent || [])].slice(0, 72);
    await env.ARCHIVE.put('status/last.json', JSON.stringify({ ...entry, recent }), { httpMetadata: { contentType: 'application/json' } });
    return entry;
  };

  // 1. kill switch — one cheap check, nothing else happens
  if (await R.head('status/KILL')) return done({ hour, trigger, at, result: 'killed' });
  // 2. already stored → nothing to do (not logged, so the :37 retry leaves no noise)
  if (await R.head(key)) return { hour, trigger, at, result: 'exists' };
  // 3. ledger must be known; a missing ledger is only acceptable on a brand-new bucket
  const ledger = await readJSON(R, 'status/usage.json');
  let usage;
  if (ledger.value) usage = ledger.value;
  else if (ledger.missing && !(await R.head('status/last.json')) && !(await R.head('status/cursors'))) usage = { bytes: 0, objects: 0, createdAt: at, months: {} };
  else return done({ hour, trigger, at, result: 'stopped-ledger-unknown', note: 'status/usage.json missing or unreadable on a used bucket — reconcile with pv_archive.py audit before resuming' });
  const m = usage.months?.[month] || { bytes: 0, classA: 0, classB: 0, collectorCpuMs: 0, collectorWallMs: 0, runs: 0 };
  const level = levelOf(usage.bytes + MARGIN_BYTES);
  // 4. hard storage cutoff
  if (usage.bytes + MARGIN_BYTES >= L.hardStop) return done({ hour, trigger, at, result: 'stopped-storage', bytes: usage.bytes, hardStop: L.hardStop, level });
  // 5. monthly budgets
  if (m.classA >= L.classA || m.classB >= L.classB) return done({ hour, trigger, at, result: 'stopped-ops-budget', month, classA: m.classA, classB: m.classB });
  if (m.collectorCpuMs >= L.collectorCpuMs) return done({ hour, trigger, at, result: 'stopped-cpu-budget', month, collectorCpuMs: m.collectorCpuMs, budgetMs: L.collectorCpuMs });

  // 6. collect
  const cursors = (await (await R.get('status/cursors'))?.text()) ?? '';
  let r;
  try {
    const auth = await authHeaders(env, hour, cursors);
    r = await fetchImpl(env.COLLECTOR_URL, { method: 'POST', headers: { ...auth, 'x-pv-hour': hour, 'x-pv-storage-level': level, 'content-type': 'text/plain' }, body: cursors });
  } catch (e) { return done({ hour, trigger, at, result: 'collector-unreachable', error: String(e).slice(0, 200), level }, usage); }
  const cpu = num(r.headers.get('x-pv-cpu-ms'), 0), wall = num(r.headers.get('x-pv-wall-ms'), 0);
  const month0 = (usage.months ||= {})[month] ||= { bytes: 0, classA: 0, classB: 0, collectorCpuMs: 0, collectorWallMs: 0, runs: 0 };
  month0.collectorCpuMs += cpu; month0.collectorWallMs += wall; month0.runs += 1;
  if (!r.ok) return done({ hour, trigger, at, result: 'collector-error', http: r.status, level }, usage);
  const sha = r.headers.get('x-pv-sha256'), status = r.headers.get('x-pv-status') || 'unknown';
  const body = await r.arrayBuffer();
  if (!sha || !body.byteLength) return done({ hour, trigger, at, result: 'collector-empty', level }, usage);
  if (usage.bytes + body.byteLength + MARGIN_BYTES >= L.hardStop) return done({ hour, trigger, at, result: 'stopped-storage', bytes: usage.bytes, bundle: body.byteLength, hardStop: L.hardStop }, usage);
  try {
    await R.put(key, body, { sha256: sha, httpMetadata: { contentType: 'application/gzip' },
      customMetadata: { sha256: sha, status, archive: r.headers.get('x-pv-archive') || '', counts: (r.headers.get('x-pv-counts') || '').slice(0, 512), recovered: (r.headers.get('x-pv-recovered') || '').slice(0, 256) } });
  } catch (e) { return done({ hour, trigger, at, result: 'store-failed', error: String(e).slice(0, 200), level }, usage); }
  const next = r.headers.get('x-pv-cursors');
  if (next) await R.put('status/cursors', next);
  usage.bytes += body.byteLength; usage.objects += 1; usage.lastHour = hour;
  month0.bytes += body.byteLength;
  usage.level = levelOf(usage.bytes + MARGIN_BYTES); usage.pct = Math.round((usage.bytes + MARGIN_BYTES) / ALLOWANCE_BYTES * 1e4) / 100;
  usage.allowance = ALLOWANCE_BYTES; usage.hardStop = L.hardStop; usage.margin = MARGIN_BYTES;
  return done({ hour, trigger, at, result: 'stored', status, bytes: body.byteLength, level: usage.level, pct: usage.pct, collectorCpuMs: cpu, recovered: r.headers.get('x-pv-recovered') || null }, usage);
}
