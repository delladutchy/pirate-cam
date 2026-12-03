// Historical archive: collector core (api/_archive/core.js), Vercel endpoint (api/archive.js), Cloudflare
// Worker logic (archive/cloudflare/src/lib.js), exact replay, journal, PostgreSQL backend (optional).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import handler, { signatureValid } from '../api/archive.js';
import { generateKeyPairSync } from 'node:crypto';
import { collect, bundleSink, encodeBundle, encodeCursors, decodeCursors, seriesWindow, nextSeries, forecastHours, sha256, canonical, MAX_CATCHUP_H, BACKFILL_H } from '../api/_archive/core.js';
import { runHour, levelOf, bundleKey, limits, ALLOWANCE_BYTES, HARD_STOP_MAX, MARGIN_BYTES } from '../archive/cloudflare/src/lib.js';

const fx = new URL('./fixtures/ndbc/', import.meta.url);
const spec = Object.fromEntries(['data_spec', 'swdir', 'swdir2', 'swr1', 'swr2'].map(k => [k, readFileSync(new URL(`44084.${k}.2026-11-29T0103Z.txt`, fx), 'utf8')]));
const txt = readFileSync(new URL('44084.2026-11-28T2126Z.txt', fx), 'utf8');
const NOW = Date.parse('2026-11-29T01:30:00Z'), H = 3600e3;
const ok = (b, s = 200) => ({ ok: s < 400, status: s, json: async () => b, text: async () => (typeof b === 'string' ? b : JSON.stringify(b)), headers: { get: () => null } });
const ranged = (body, opt) => { const m = /bytes=0-(\d+)/.exec(opt.headers?.Range || ''); return { ok: true, status: m ? 206 : 200, text: async () => (m ? body.slice(0, +m[1] + 1) : body) }; };
const fakeFetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.includes('realtime2/44084.txt')) return ranged(txt.replace(/^2026 11 28 21 26/m, '2026 11 29 01 26'), opt);
  const e = ['data_spec', 'swdir2', 'swdir', 'swr1', 'swr2'].find(x => u.endsWith('44084.' + x)); if (e) return ranged(spec[e], opt);
  if (u.includes('product=predictions')) return ok({ predictions: [{ t: '2026-11-29 03:12', v: '3.9', type: 'H' }] });
  if (u.includes('tidesandcurrents')) return ok({ data: [{ t: '2026-11-29 00:00', s: '6.2', d: '228.00' }, { t: '2026-11-29 01:00', s: '5.1', d: '230.00' }] });
  if (u.includes('nomads')) return ok('', 503);
  if (u.includes('api.weather.gov/points/')) { const k = u.split('/points/')[1]; const gx = k.startsWith('38.5') ? 63 : 62; return ok({ properties: { gridId: 'PHI', gridX: gx, gridY: 19, forecastGridData: `https://api.weather.gov/gridpoints/PHI/${gx},19` } }); }
  if (u.includes('api.weather.gov/gridpoints/')) return ok({ properties: { updateTime: '2026-11-29T00:41:00+00:00', windSpeed: { uom: 'wmoUnit:km_h-1', values: [{ validTime: '2026-11-29T00:00:00+00:00/PT1H', value: 18.5 }] } } });
  throw new Error('unexpected ' + u);
};
const cond = { timeline: [0, 1, 2].map(h => ({ t: new Date(Date.parse('2026-11-29T01:00:00Z') + h * H + (h ? 0 : 30 * 60e3)), score: 5.5, label: 'FAIR', sports: { body: { score: 4 }, surf: { score: 3, closeout: { predictedRisk: 0.1 } }, best: { sport: 'skim' } }, confidenceInfo: { level: 'medium', value: 0.6, environment: { level: 'high' }, riding: { level: 'medium' } }, waves: { hsFt: 1.8, approachHsM: 0.5, approachKind: 'swell', ft: 1.4, periodS: 10, te: 8, teApprox: 'approx. 0.8·Tp', powerKW: 1, fromDeg: 120, modelFt: 2.2, correction: { mode: 'hybrid', correctedFt: 1.9, hybridFt: 1.7, weight: 0.8 } }, tideNorm: 0.5, tide: { rising: true, height: 2 }, wind: { mph: 9, fromDeg: 280, gustMph: 13, source: 'obs' }, detail: { reachTier: 'unlikely' } })), status: {} };
const fakeApp = async (now, record) => { record?.({ url: '/api/nwps', status: 200, type: 'application/json', body: '{"run":"2026112818"}' }); return [{ spotId: 'bethany', cond }]; };
const decode = buf => { const lines = gunzipSync(buf).toString().trim().split('\n').map(l => JSON.parse(l)); const t = {}; for (const { table, row } of lines.slice(1)) (t[table] ||= []).push(row); return { header: lines[0].row, t }; };
function call(req, deps) { return new Promise(resolve => { const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; resolve(this); return this; }, send(b) { this.body = b; resolve(this); return this; } }; handler(req, res, deps); }); }
const KEY = 'test-archive-key-0123456789abcdef';
const r2req = (hour, body = '', key = KEY) => ({ method: 'POST', query: { backend: 'r2' }, headers: { 'x-archive-key': key, 'x-pv-hour': hour, host: 'x' }, body });
const deps = { now: NOW, fetchImpl: fakeFetch, buildForecasts: fakeApp, versions: { archive: 'archive-3', skim: 't' } };

test('the endpoint is inert without its secret, refuses wrong keys, unknown backends, other hours; the Postgres backend stays off', async () => {
  const env = { ...process.env }; delete process.env.ARCHIVE_SECRET;
  assert.equal((await call(r2req('2026-11-29T01'), deps)).code, 503);
  process.env.ARCHIVE_SECRET = KEY; process.env.ARCHIVE_PUBLIC_KEY = PUB;
  assert.equal((await call(r2req('2026-11-29T01', '', 'wrong-key-0123456789abcdefghij'), deps)).code, 401);
  assert.equal((await call({ ...r2req('2026-11-29T01'), query: {} }, deps)).code, 400);
  assert.equal((await call({ ...r2req('2026-11-29T01'), method: 'GET' }, deps)).code, 405);
  assert.equal((await call(r2req('2026-11-29T05'), deps)).code, 409, 'the Worker can only store the current hour');
  assert.equal((await call({ ...r2req('2026-11-29T01'), query: { backend: 'postgres' } }, deps)).code, 503);
  process.env = env;
});

test('one hour → one gzip bundle: raw measurements, model inputs, the issued forecast; sha256 and cursors in headers; the next run adds nothing twice', async () => {
  process.env.ARCHIVE_SECRET = KEY; process.env.ARCHIVE_PUBLIC_KEY = PUB;
  const r = await call(r2req('2026-11-29T01'), deps);
  assert.equal(r.code, 200); assert.equal(r.headers['x-pv-status'], 'partial', 'model unreachable → recorded, the rest stored');
  assert.equal(r.headers['x-pv-sha256'], createHash('sha256').update(r.body).digest('hex'));
  const { header, t } = decode(r.body);
  assert.equal(header.hour, '2026-11-29T01'); assert.equal(header.versions.skim, 't'); assert.equal(header.steps.nwps.ok, false);
  assert.ok(t.buoy_spectra.length >= 1 && t.buoy_raw.length === 5 * t.buoy_spectra.length, 'every spectral record with its five raw NDBC lines');
  assert.ok(t.buoy_bulk.every(x => x.line && x.row.WVHT !== undefined));
  assert.equal(t.coops_obs.length, 20, 'all ten station series (two values each), station pressure included');
  assert.equal(t.coops_obs.filter(x => x.product === 'air_pressure').length, 4, 'raw air pressure archived for both stations');
  assert.equal(t.nws_grid.length, 2, 'distinct gridpoints'); assert.equal(t.tide_predictions.length, 3);
  const f = t.forecasts[0], h = JSON.parse(f.hours);
  assert.equal(f.issued_at, '2026-11-29T01:00:00.000Z'); assert.equal(h.rows.length, 3, '"now" + on-the-hour entries');
  assert.equal(h.columns.length, h.rows[0].length); assert.equal(f.sha256, sha256({ versions: f.versions, inputs: f.inputs, hours: h }));
  assert.equal(t.inputs[0].url, '/api/nwps'); assert.equal(t.inputs[0].same, false);
  const s = t.buoy_spectra[0]; assert.equal(s.sha256, sha256(JSON.parse(s.bands)));
  // next hour with the returned cursors: nothing measured twice, unchanged input stored as a reference
  const r2 = await call(r2req('2026-11-29T02', r.headers['x-pv-cursors']), { ...deps, now: NOW + H });
  const n = decode(r2.body).t;
  assert.equal(n.buoy_spectra?.length ?? 0, 0); assert.equal(n.buoy_bulk?.length ?? 0, 0); assert.equal(n.coops_obs?.length ?? 0, 0);
  assert.equal(n.nws_grid?.length ?? 0, 0, 'NWS grid unchanged (same updateTime) → no new snapshot');
  assert.equal(n.tide_predictions?.length ?? 0, 0, 'tides once a day');
  assert.equal(n.inputs[0].same, true); assert.equal(n.inputs[0].body, null);
  assert.equal(n.forecasts.length, 1, 'a new forecast every hour');
});

test('cursors: late records are still caught; a lost cursor causes duplicates, never gaps', async () => {
  const t0 = Date.parse('2026-11-29T00:00:00Z');
  const c1 = nextSeries(null, [t0, t0 + 30 * 60e3]);
  const w = seriesWindow(c1, t0 + H);
  assert.equal(w.keep(t0 + 30 * 60e3), false, 'already stored');
  assert.equal(w.keep(t0 + 10 * 60e3), true, 'a record that appeared late, earlier than the newest, is still stored');
  assert.equal(w.keep(t0 - (BACKFILL_H + 1) * H), false);
  assert.deepEqual(await decodeCursors('garbage'), {}, 'unreadable cursors → a fresh start');
  assert.deepEqual(await decodeCursors(encodeCursors({ a: 1 })), { a: 1 });
});

test('catch-up after an outage: buoy history is recovered over the following runs, at most 7 days per bundle, with nothing lost or repeated', async () => {
  const end = Date.parse('2026-12-10T12:00:00Z'), pad = n => String(n).padStart(2, '0');
  const lines = []; for (let t = end; t >= end - 20 * 24 * H; t -= 30 * 60e3) { const d = new Date(t); lines.push(`${d.getUTCFullYear()} ${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCDate())} ${pad(d.getUTCHours())} ${pad(d.getUTCMinutes())}  MM   MM   MM   0.8     9   5.5 127     MM    MM  13.1    MM   MM   MM    MM`); }
  const bulk = '#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES  ATMP  WTMP  DEWP  VIS PTDY  TIDE\n#yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa  degC  degC  degC  nmi  hPa    ft\n' + lines.join('\n') + '\n';
  const f = async (u, o = {}) => (String(u).includes('44084.txt') ? ranged(bulk, o) : ok('', 503));
  const since = end - 16 * 24 * H;                                    // last stored record 16 days ago
  const storedBefore = lines.map(l => { const p = l.split(/\s+/); return Date.UTC(+p[0], +p[1] - 1, +p[2], +p[3], +p[4]); }).filter(t => t <= since);
  let cur = { bulk: { 44084: nextSeries(null, storedBefore) } }, seen = new Set(), runs = 0;   // a real cursor, as the collector leaves it
  for (; runs < 5; runs++) {
    const sink = bundleSink();
    const out = await collect({ sink, fetchImpl: f, now: end + 10 * 60e3 + runs * H, cursors: cur });
    const rows = sink.tables.buoy_bulk || [];
    for (const r of rows) { assert.ok(!seen.has(r.t), 'no record stored twice'); seen.add(r.t); }
    assert.ok(rows.length <= MAX_CATCHUP_H * 2, `bounded per run (${rows.length})`);
    assert.ok(encodeBundle({}, sink.tables).body.length < 4.5e6 / 4, 'far below the 4.5 MB response limit');
    cur = out.cursors;
    if (!rows.length) break;
  }
  const expected = lines.length - lines.filter(l => { const p = l.split(/\s+/); return Date.UTC(+p[0], +p[1] - 1, +p[2], +p[3], +p[4]) <= since; }).length;
  assert.equal(seen.size, expected, 'every record after the cursor recovered');
  assert.ok(runs >= 3, 'spread over several runs');
});

test('PostgreSQL backend (optional) receives the same rows; a database outage is reported, not thrown', async () => {
  const t = {}; const db = { kind: 'postgres', async insert(table, rows) { (t[table] ||= []).push(...rows); return rows.length; } };
  const out = await collect({ sink: db, fetchImpl: fakeFetch, now: NOW, buildForecasts: fakeApp });
  assert.ok(t.buoy_spectra.length && t.forecasts.length && t.collections.length === 1 && out.status === 'partial');
  const down = { insert: async () => { throw new Error('db down'); } };
  assert.equal((await collect({ sink: down, fetchImpl: fakeFetch, now: NOW })).status, 'failed');
});

// ── Cloudflare Worker logic with an R2 stand-in that verifies checksums and enforces the bucket lock ──
function fakeR2({ lockPrefix = 'v1/' } = {}) {
  const store = new Map();
  return { store, async head(k) { return store.has(k) ? { key: k } : null; },
    async get(k) { const v = store.get(k); return v ? { text: async () => (typeof v.body === 'string' ? v.body : Buffer.from(v.body).toString()) } : null; },
    async put(k, body, o = {}) {
      if (k.startsWith(lockPrefix) && store.has(k)) throw new Error('object is locked (bucket lock): overwrite refused');
      const bytes = typeof body === 'string' ? Buffer.from(body) : Buffer.from(body);
      if (o.sha256 && createHash('sha256').update(bytes).digest('hex') !== o.sha256) throw new Error('put: The SHA-256 checksum you specified did not match');
      store.set(k, { body: typeof body === 'string' ? body : bytes, meta: o.customMetadata }); return {}; },
    async delete() { throw new Error('the Worker never deletes'); } };
}
// Ed25519 key pair as in production: private JWK = Worker secret SIGNING_KEY, public JWK = Vercel ARCHIVE_PUBLIC_KEY
const KP = generateKeyPairSync('ed25519');
const PRIV = JSON.stringify(KP.privateKey.export({ format: 'jwk' })), PUB = JSON.stringify(KP.publicKey.export({ format: 'jwk' }));
const env = bucket => ({ ARCHIVE: bucket, SIGNING_KEY: PRIV, COLLECTOR_URL: 'https://example.invalid/api/archive?backend=r2' });
const collector = ({ corrupt = false, down = false } = {}) => async (url, o) => {
  if (down) return new Response('down', { status: 502 });
  const r = await call({ method: 'POST', query: { backend: 'r2' }, headers: { ...o.headers, host: 'x' }, body: o.body }, { ...deps, now: Date.parse(o.headers['x-pv-hour'] + ':07:00Z') });
  if (r.code !== 200) return new Response(JSON.stringify(r.body), { status: r.code });
  const h = { ...r.headers }; if (corrupt) h['x-pv-sha256'] = '0'.repeat(64);
  return new Response(r.body, { status: 200, headers: h });
};

test('signed requests: the Worker signs with its private key, Vercel verifies with the public key only; stale, tampered, re-targeted or foreign signatures are refused', async () => {
  const { authHeaders } = await import('../archive/cloudflare/src/lib.js');
  const env0 = { ...process.env }; delete process.env.ARCHIVE_SECRET; process.env.ARCHIVE_PUBLIC_KEY = PUB;
  const hour = '2026-11-29T01', body = 'cursor-blob';
  const h = await authHeaders({ SIGNING_KEY: PRIV }, hour, body);
  const now = Number(h['x-pv-ts']);
  assert.equal(signatureValid(PUB, { hour, ts: h['x-pv-ts'], sig: h['x-pv-sig'], body, now }), true);
  assert.equal(signatureValid(PUB, { hour, ts: h['x-pv-ts'], sig: h['x-pv-sig'], body: body + 'x', now }), false, 'tampered body');
  assert.equal(signatureValid(PUB, { hour: '2026-11-29T02', ts: h['x-pv-ts'], sig: h['x-pv-sig'], body, now }), false, 'other hour');
  assert.equal(signatureValid(PUB, { hour, ts: h['x-pv-ts'], sig: h['x-pv-sig'], body, now: now + 6 * 60e3 }), false, 'older than 5 minutes');
  const other = JSON.stringify(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }));
  assert.equal(signatureValid(other, { hour, ts: h['x-pv-ts'], sig: h['x-pv-sig'], body, now }), false, 'someone else\'s key');
  // through the endpoint
  const ok = await call({ method: 'POST', query: { backend: 'r2' }, headers: { ...h, 'x-pv-hour': hour, host: 'x' }, body }, { ...deps, clock: now });
  assert.equal(ok.code, 200);
  const bad = await call({ method: 'POST', query: { backend: 'r2' }, headers: { ...h, 'x-pv-hour': hour, host: 'x' }, body: 'other' }, { ...deps, clock: now });
  assert.equal(bad.code, 401);
  const none = await call({ method: 'POST', query: { backend: 'r2' }, headers: { 'x-pv-hour': hour, host: 'x' }, body }, { ...deps, clock: now });
  assert.equal(none.code, 401);
  assert.doesNotMatch(PUB, /"d"/, 'the public key carries no private part');
  process.env = env0;
});

test('Worker: stores each hour once (sha256-verified), advances cursors only after a successful store, logs failures, retries cleanly', async () => {
  process.env.ARCHIVE_SECRET = KEY; process.env.ARCHIVE_PUBLIC_KEY = PUB;
  const R = fakeR2(), E = env(R), t = Date.parse('2026-11-29T01:07:00Z');
  const a = await runHour(E, t, '7 * * * *', collector({ down: true }));
  assert.equal(a.result, 'collector-error'); assert.equal(R.store.has(bundleKey('2026-11-29T01')), false);
  const b = await runHour(E, t + 30 * 60e3, '37 * * * *', collector({ corrupt: true }));
  assert.equal(b.result, 'store-failed'); assert.equal(R.store.has('status/cursors'), false, 'cursors not advanced when the bundle was not stored');
  const c = await runHour(E, t + 30 * 60e3, '37 * * * *', collector());
  assert.equal(c.result, 'stored'); assert.ok(R.store.has(bundleKey('2026-11-29T01')) && R.store.has('status/cursors'));
  assert.equal((await runHour(E, t + 31 * 60e3, '37 * * * *', collector())).result, 'exists', 'idempotent: at-least-once triggers are harmless');
  const last = JSON.parse(await (await R.get('status/last.json')).text());
  assert.deepEqual(last.recent.map(x => x.result), ['stored', 'store-failed', 'collector-error']);
  const usage = JSON.parse(await (await R.get('status/usage.json')).text());
  assert.equal(usage.objects, 1); assert.equal(usage.bytes, R.store.get(bundleKey('2026-11-29T01')).body.length);
  await assert.rejects(R.put(bundleKey('2026-11-29T01'), 'x'), /locked/, 'the bucket lock refuses overwrites of archived hours');
  const d = await runHour(E, t + H, '7 * * * *', collector());
  assert.equal(d.result, 'stored');
  const second = decode(R.store.get(bundleKey('2026-11-29T02')).body);
  assert.equal(second.t.buoy_spectra?.length ?? 0, 0, 'cursors carried through the Worker untouched');
});

test('Worker storage: warnings at 70 / 75 %, HARD STOP at 80 % (no collector call, no write); a bundle that would cross the cutoff is refused; the cutoff cannot be configured higher', async () => {
  assert.equal(levelOf(0.69 * ALLOWANCE_BYTES), 'ok'); assert.equal(levelOf(0.70 * ALLOWANCE_BYTES), 'warn70');
  assert.equal(levelOf(0.75 * ALLOWANCE_BYTES), 'warn75'); assert.equal(levelOf(0.80 * ALLOWANCE_BYTES), 'stop80');
  assert.equal(limits({ HARD_STOP_BYTES: '9900000000' }).hardStop, HARD_STOP_MAX, 'clamped to 8 GB');
  assert.equal(limits({ BUDGET_COLLECTOR_CPU_MS: '1e12' }).collectorCpuMs, 3600e3, 'collector CPU budget clamped to 1 h/month');
  process.env.ARCHIVE_SECRET = KEY; process.env.ARCHIVE_PUBLIC_KEY = PUB;
  const t = Date.parse('2026-11-29T01:07:00Z'); let calls = 0; const spy = async (u, o) => { calls++; return collector()(u, o); };
  // at the cutoff: nothing is called, nothing written
  const R = fakeR2(); await R.put('status/usage.json', JSON.stringify({ bytes: HARD_STOP_MAX - MARGIN_BYTES, objects: 9, months: {} }));
  const a = await runHour(env(R), t, '7 * * * *', spy);
  assert.equal(a.result, 'stopped-storage'); assert.equal(calls, 0); assert.equal(R.store.has(bundleKey('2026-11-29T01')), false);
  // just below the cutoff, but this bundle would cross it → refused
  const R2 = fakeR2(); await R2.put('status/usage.json', JSON.stringify({ bytes: HARD_STOP_MAX - MARGIN_BYTES - 1000, objects: 9, months: {} }));
  const b = await runHour(env(R2), t, '7 * * * *', collector());
  assert.equal(b.result, 'stopped-storage'); assert.equal(R2.store.has(bundleKey('2026-11-29T01')), false);
  // at 75 % the collector is told; NWS snapshots pause, measurements and forecasts continue
  const R3 = fakeR2(); await R3.put('status/usage.json', JSON.stringify({ bytes: 0.76 * ALLOWANCE_BYTES, objects: 1, months: {} }));
  let seen; const spy3 = async (u, o) => { seen = o.headers['x-pv-storage-level']; return collector()(u, o); };
  const c = await runHour(env(R3), t, '7 * * * *', spy3);
  assert.equal(seen, 'warn75'); assert.equal(c.result, 'stored');
  const { header, t: tb } = decode(R3.store.get(bundleKey('2026-11-29T01')).body);
  assert.match(header.steps.nwsGrid.skipped, /75 %/); assert.ok(tb.buoy_spectra.length > 0 && tb.forecasts.length > 0);
});

test('Worker fails closed: kill switch, unknown ledger, monthly R2-operation and collector-CPU budgets all stop before any collector call', async () => {
  process.env.ARCHIVE_SECRET = KEY; process.env.ARCHIVE_PUBLIC_KEY = PUB;
  const t = Date.parse('2026-11-29T01:07:00Z'); let calls = 0; const spy = async (u, o) => { calls++; return collector()(u, o); };
  const K = fakeR2(); await K.put('status/KILL', 'stop');
  assert.equal((await runHour(env(K), t, '7 * * * *', spy)).result, 'killed');
  const U = fakeR2(); await U.put('status/last.json', '{}');             // used bucket, ledger lost
  assert.equal((await runHour(env(U), t, '7 * * * *', spy)).result, 'stopped-ledger-unknown');
  const C = fakeR2(); await C.put('status/usage.json', 'not json');
  assert.equal((await runHour(env(C), t, '7 * * * *', spy)).result, 'stopped-ledger-unknown');
  const A = fakeR2(); await A.put('status/usage.json', JSON.stringify({ bytes: 1, objects: 1, months: { '2026-11': { classA: 100000, classB: 0, collectorCpuMs: 0 } } }));
  assert.equal((await runHour(env(A), t, '7 * * * *', spy)).result, 'stopped-ops-budget');
  const P = fakeR2(); await P.put('status/usage.json', JSON.stringify({ bytes: 1, objects: 1, months: { '2026-11': { classA: 0, classB: 0, collectorCpuMs: 30 * 60e3 } } }));
  assert.equal((await runHour(env(P), t, '7 * * * *', spy)).result, 'stopped-cpu-budget');
  assert.equal(calls, 0, 'the collector (Vercel) was never called');
  // budgets reset with the month
  const P2 = fakeR2(); await P2.put('status/usage.json', JSON.stringify({ bytes: 1, objects: 1, months: { '2026-10': { classA: 0, classB: 0, collectorCpuMs: 99e6 } } }));
  assert.equal((await runHour(env(P2), t, '7 * * * *', collector())).result, 'stored');
  const u = JSON.parse(await (await P2.get('status/usage.json')).text());
  assert.ok(u.months['2026-11'].collectorCpuMs > 0 && u.months['2026-11'].classA >= 4 && u.months['2026-11'].runs === 1, 'collector CPU and R2 operations are metered per month');
});

test('recovered measurements are labelled; missed forecast snapshots are never filled', async () => {
  const end = Date.parse('2026-11-29T01:00:00Z');
  const cur = { bulk: { 44084: nextSeries(null, [Date.parse('2026-11-28T15:56:00Z')]) } };   // 9 h outage
  const sink = bundleSink();
  const out = await collect({ sink, fetchImpl: fakeFetch, now: end + 30 * 60e3, cursors: cur, buildForecasts: fakeApp });
  const rows = sink.tables.buoy_bulk;
  assert.ok(rows.some(r => r.recovered) && rows.some(r => !r.recovered), 'old records flagged recovered, fresh ones live');
  assert.ok(rows.every(r => r.recovered === (r.lag_h > 3)));
  assert.ok(out.steps.recovered.buoy_bulk.n >= 1);
  assert.ok(sink.tables.forecasts.every(f => f.issued_at === '2026-11-29T01:00:00.000Z'), 'only this hour\'s snapshot; no forecast is ever back-filled');
});

test('isolation: a collector that blows up answers 500 and never throws; a slow run stops starting new steps at its deadline', async () => {
  process.env.ARCHIVE_SECRET = KEY; process.env.ARCHIVE_PUBLIC_KEY = PUB;
  const boom = await call(r2req('2026-11-29T01'), { ...deps, buildForecasts: () => { throw new Error('engine crashed'); }, fetchImpl: () => { throw new Error('network gone'); } });
  assert.equal(boom.code, 200, 'step failures are recorded inside the bundle');
  assert.equal(decode(boom.body).header.status, 'failed');
  const bad = await call(r2req('2026-11-29T01'), { ...deps, versions: null, buildForecasts: null, get fetchImpl() { throw new Error('unexpected'); } });
  assert.equal(bad.code, 500); assert.ok(bad.headers['x-pv-cpu-ms'] !== undefined);
  const slow = await collect({ sink: bundleSink(), fetchImpl: fakeFetch, now: NOW, budgetMs: -1 });
  assert.ok(Object.values(slow.steps).filter(v => v && v.skipped === 'deadline').length >= 5);
});

test('exact historical replay: an archived hour re-runs through the engines to the identical forecast (same engines), and inputs stored once are resolved', async () => {
  const { replayHour } = await import('../archive/tools/replay-inputs.mjs');
  const { versionsNow } = await import('../api/archive.js');
  const dir = mkdtempSync(join(tmpdir(), 'pv-replay-')), d = join(dir, 'v1', 'hourly', '2026', '11', '30'); mkdirSync(d, { recursive: true });
  for (const h of ['22', '23']) copyFileSync(new URL(`./fixtures/archive/2026-11-30T${h}.ndjson.gz`, import.meta.url), join(d, `2026-11-30T${h}.ndjson.gz`));
  const out = await replayHour(dir, '2026-11-30T23');
  assert.deepEqual(out.missingBodies, []);
  assert.equal(out.spots.length, 5);
  const archived = decode(readFileSync(join(d, '2026-11-30T23.ndjson.gz'))).header.versions, current = await versionsNow();
  const sameEngines = ['skim', 'sports', 'waves', 'config', 'waterLevel', 'stability'].every(k => archived[k] === current[k]) && canonical(archived.features) === canonical(current.features);
  // every input the app asked for was archived — except inputs that only a NEWER engine asks for
  // (2026-12-01: the second water-level gauge and station pressure); those answer "not recorded"
  if (sameEngines) assert.deepEqual(out.notRecorded, [], 'every input the app asked for was archived');
  else assert.deepEqual(out.notRecorded.filter(u => !NEWER_INPUTS.some(n => u.includes(n))), [], 'only inputs added by newer engines may be missing');
  if (sameEngines) for (const s of out.spots) assert.ok(s.identical, `${s.spotId}: replay must reproduce the issued forecast exactly`);
  else for (const s of out.spots) assert.ok(s.replayed.rows.length > 100, 'newer engines still replay the archived inputs');
  const single = await replayHour(dir, '2026-11-30T22', { features: { skimSingleEnergy: true }, spotIds: ['bethany'] });
  assert.equal(single.spots[0].meanAbsChange.surf, 0, 'an experimental skim curve leaves Surf untouched');
});

// inputs first requested by engines newer than the 2026-11-30 fixtures
const NEWER_INPUTS = ['product=water_level&datum=MLLW&range=7&station=', 'product=predictions&datum=MLLW&range=7&station=', 'product=air_pressure&range=7&station='];
/** Synthetic answers for those inputs at `now` (6-min series ending 12 min before now). */
function newerInputBody(url, now) {
  const ts = k => new Date(now - 12 * 60e3 - k * 6 * 60e3).toISOString().slice(0, 16).replace('T', ' ');
  if (url.includes('air_pressure')) return JSON.stringify({ data: Array.from({ length: 70 }, (_, k) => ({ t: ts(69 - k), v: (1016 - 0.05 * (69 - k) * -1).toFixed(1), f: '0,0,0' })) });
  if (url.includes('water_level')) return JSON.stringify({ data: Array.from({ length: 20 }, (_, k) => ({ t: ts(19 - k), v: (2.4 + 0.01 * k).toFixed(3), s: '0.01', f: '0,0,0,0', q: 'p' })) });
  return JSON.stringify({ predictions: Array.from({ length: 20 }, (_, k) => ({ t: ts(19 - k), v: (1.9 + 0.01 * k).toFixed(3) })) });
}

test('exact historical replay with the CURRENT engines: an hour collected now (water level, pressure, stability included) replays to the identical forecast', async () => {
  const { replayHour } = await import('../archive/tools/replay-inputs.mjs');
  const { inputsFor } = await import('../archive/tools/bundles.mjs');
  const { versionsNow } = await import('../api/archive.js');
  const { appForecasts, encodeBundle } = await import('../api/_archive/core.js');
  // the fixture hour's recorded responses, plus the inputs newer engines ask for
  const src = mkdtempSync(join(tmpdir(), 'pv-src-')), sd = join(src, 'v1', 'hourly', '2026', '11', '30'); mkdirSync(sd, { recursive: true });
  for (const h of ['22', '23']) copyFileSync(new URL(`./fixtures/archive/2026-11-30T${h}.ndjson.gz`, import.meta.url), join(sd, `2026-11-30T${h}.ndjson.gz`));
  const { header: fh, inputs } = inputsFor(src, '2026-11-30T23');
  const now = Date.parse(fh.collectedAt), site = 'https://site.invalid';
  const real = globalThis.fetch;
  globalThis.fetch = async u => {
    const url = String(u).startsWith(site) ? String(u).slice(site.length) : String(u);
    const r = inputs.get(url);
    if (r) return new Response([204, 304].includes(r.status) ? null : r.body, { status: r.status, headers: { 'content-type': r.type || 'application/json' } });
    if (NEWER_INPUTS.some(n => url.includes(n))) return new Response(newerInputBody(url, now), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{"error":"unknown"}', { status: 404 });
  };
  const sink = bundleSink(), versions = await versionsNow();
  globalThis.localStorage ??= undefined;
  try { await collect({ sink, fetchImpl: fakeFetch, now, versions, buildForecasts: (t, record) => appForecasts(site, t, { record }) }); }
  finally { globalThis.fetch = real; }
  const fc = sink.tables.forecasts;
  assert.equal(fc.length, 5);
  const one = JSON.parse(fc.find(f => f.spot_id === 'bethany').hours);
  for (const c of ['stabSkim', 'stabBody', 'stabSurf', 'anomalyFt']) assert.ok(one.columns.includes(c), `forecast rows carry ${c}`);
  const inp = fc.find(f => f.spot_id === 'bethany').inputs;
  assert.equal(inp.waterLevel.status, 'live'); assert.equal(inp.waterLevel.stations.length, 2);
  assert.ok(inp.pressure && inp.pressure.status === 'ok' && Number.isFinite(inp.pressure.d3));
  assert.ok(inp.stabilityNow === null || typeof inp.stabilityNow === 'object');
  assert.ok(sink.tables.inputs.some(r => r.url.includes('air_pressure')), 'pressure input recorded for replay');
  // store as the R2 path does, then replay from the bundle alone
  const dir = mkdtempSync(join(tmpdir(), 'pv-replay2-')), hour = new Date(now).toISOString().slice(0, 13);
  const p = join(dir, 'v1', 'hourly', hour.slice(0, 4), hour.slice(5, 7), hour.slice(8, 10)); mkdirSync(p, { recursive: true });
  const b = encodeBundle({ hour, collectedAt: new Date(now).toISOString(), status: 'ok', steps: {}, versions }, sink.tables);
  writeFileSync(join(p, `${hour}.ndjson.gz`), b.body);
  const out = await replayHour(dir, hour);
  assert.deepEqual(out.notRecorded, []); assert.deepEqual(out.missingBodies, []);
  for (const s of out.spots) assert.ok(s.identical, `${s.spotId}: replay must reproduce the issued forecast exactly`);
});

test('journal: sessions and calibration observations are validated, content-addressed and correctable only by a new entry', async () => {
  const { prepare, validateSession } = await import('../archive/tools/journal.mjs');
  const s = { id: 's-1', kind: 'session', spotId: 'bethany', start: '2026-12-01T15:00:00Z', end: '2026-12-01T16:00:00Z', sport: 'skim', rating: 6 };
  assert.deepEqual(validateSession(s), []);
  assert.deepEqual(validateSession({ ...s, rating: 11, sport: 'golf' }), ['sport', 'rating']);
  const a = prepare([s]), b = prepare([{ ...s }]), c = prepare([{ ...s, id: 's-2', rating: 7, supersedes: 's-1' }]);
  assert.equal(a.ok[0].key, b.ok[0].key, 'same entry → same key (re-upload is a no-op)');
  assert.match(a.ok[0].key, /^v1\/journal\/2026\/12\/s-1-[0-9a-f]{12}\.json$/);
  assert.notEqual(c.ok[0].key, a.ok[0].key);
  assert.equal(prepare([{ ...s, id: '../etc' }]).rejected.length, 1);
});

test('isolation: the app never calls the archive; the collector core is not a public function; the Worker has no public URL', () => {
  const files = d => readdirSync(new URL(d, new URL('../', import.meta.url)), { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(d + e.name + '/') : [d + e.name]);
  for (const f of [...files('js/'), 'index.html'].filter(f => /\.(js|html)$/.test(f))) {
    const src = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    assert.ok(!/\/api\/archive|_archive\//.test(src), `${f} must not reference the archive`);
  }
  assert.ok(readFileSync(new URL('../.vercelignore', import.meta.url), 'utf8').split('\n').includes('archive'), 'admin scripts and the Worker are never deployed to Vercel');
  const wr = readFileSync(new URL('../archive/cloudflare/wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(wr, /"workers_dev": false/); assert.doesNotMatch(wr, /ARCHIVE_KEY"\s*:/, 'the key is a Wrangler secret, not a var');
  for (const f of ['api/archive.js', 'api/_archive/core.js', 'archive/cloudflare/src/lib.js', 'archive/cloudflare/wrangler.jsonc', 'archive/analysis/pv_archive.py']) {
    const src = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /eyJhbGciOi|sb_secret_|AKIA[0-9A-Z]{16}|BEGIN (RSA |EC )?PRIVATE KEY|[0-9a-f]{32}\.r2\.cloudflarestorage/, `${f}: no credentials in source`);
  }
});

test('forecast rows keep every on-the-hour entry of the timeline plus "now"', () => {
  const tl = Array.from({ length: 40 }, (_, i) => ({ t: new Date(NOW + i * 15 * 60e3) }));
  const h = forecastHours({ timeline: tl }, NOW);
  assert.equal(h.rows[0][0], new Date(NOW).toISOString());
  assert.ok(h.rows.slice(1).every(r => r[0].endsWith(':00:00.000Z')));
  assert.equal(h.rows.length, 1 + tl.filter(x => x.t.getUTCMinutes() === 0).length);
});

test('PostgreSQL export (optional backend) pages every table in key order and re-checks stored hashes', async () => {
  const { exportAll } = await import('../archive/postgres/export.mjs');
  const { rmSync } = await import('node:fs');
  const bands = [[0.1, 0.01, 1, 100, 100, 0.9, 0.8]];
  const good = { station: '44084', t: '2026-11-29T00:00:00Z', bands: canonical(bands), sha256: sha256(bands) }, bad = { ...good, t: '2026-11-29T01:00:00Z', sha256: 'x' };
  const fake = async (u, o) => { const table = /rest\/v1\/([a-z_]+)/.exec(u)[1], from = +o.headers.Range.split('-')[0]; const rows = table === 'buoy_spectra' ? [good, bad] : []; return { ok: true, status: 200, json: async () => rows.slice(from, from + 1000) }; };
  const dir = join(tmpdir(), 'pv-export-test'); rmSync(dir, { recursive: true, force: true });
  const s = await exportAll({ url: 'https://x.supabase.co', key: 'k', dir, fetchImpl: fake });
  assert.deepEqual(s.buoy_spectra, { rows: 2, hashMismatches: 1 });
  assert.ok('buoy_raw' in s && 'inputs' in s, 'new tables exported too');
});

test('calibration observations replay through any engine flags (archive/tools/replay-observations.mjs); flags restored afterwards', async () => {
  const { observationRecord } = await import('../js/engine/rescore.js');
  const { replay } = await import('../archive/tools/replay-observations.mjs');
  const { validateObservation } = await import('../js/engine/observations.js');
  const { spotById } = await import('../js/config/spots.js');
  const { toBreaking } = await import('../js/engine/surf.js');
  const { skimScore } = await import('../js/engine/skim/engine.js');
  const { getSkimConfig } = await import('../js/config/calibration.js');
  const { rateSports } = await import('../js/engine/sports.js');
  const { feature } = await import('../js/config/features.js');
  const spot = spotById('bethany'), t = new Date('2026-11-28T20:00Z');
  const s = { t, waves: toBreaking({ ft: 1.7, swellFt: 1.5, periodS: 10, fromDeg: 120, source: 'model' }, null, 100), tide: { height: 2, rising: true, phase: 0.4, rateFtHr: 0.6 }, tideNorm: 0.45, anomalyFt: 0, wind: { mph: 8, fromDeg: 280, gustMph: 12 }, pop: 0, thunder: 0, daylight: true };
  const res = skimScore(s, { spot, cfg: getSkimConfig('bethany') }); Object.assign(s, { score: res.score, detail: res.detail, sports: rateSports(spot, s, res), confidenceInfo: { level: 'medium', value: 0.7, factors: [] } });
  const o = observationRecord({ cond: { spot, tideRange: { mhhw: 4.4, estimated: true }, storm: { status: 'ok', index: 0.2 }, current: {} }, s, observed: { shorebreakFt: 1.5, breakingLocation: 'inner-bar', rating: 6, ratingSurf: 2, ratingBody: 4, reachable: true }, now: new Date('2026-11-28T20:05Z') });
  assert.deepEqual(validateObservation(o), []);
  const base = replay([o]), single = replay([o], { skimSingleEnergy: true });
  assert.equal(base.rows[0].observed.skim, 6); assert.equal(base.summary.skim.n, 1);
  assert.equal(single.rows[0].replayed.engine.features.skimSingleEnergy, true);
  assert.equal(feature('skimSingleEnergy'), false);
});

test('the collector identifies itself to api.weather.gov (User-Agent) for both its own NWS snapshot and the app\'s server-side requests; other hosts are untouched; refusals are recorded as received', async () => {
  const { appForecasts, NWS_UA } = await import('../api/_archive/core.js');
  const seen = [];
  const real = globalThis.fetch;
  globalThis.localStorage ??= undefined;
  const recorded = [];
  globalThis.fetch = async (u, o) => { seen.push({ u: String(u), ua: o?.headers?.['User-Agent'] ?? null }); return new Response(String(u).includes('api.weather.gov') ? '{"title":"Forbidden"}' : '{}', { status: String(u).includes('api.weather.gov') ? 403 : 404 }); };
  try { await appForecasts('https://site.invalid', NOW, { spotIds: ['bethany'], record: e => recorded.push(e) }); } finally { globalThis.fetch = real; }
  // a refusal is recorded exactly as received — never retried, replaced or filled in
  const nwsRec = recorded.filter(e => e.url.startsWith('https://api.weather.gov/'));
  assert.ok(nwsRec.length > 0 && nwsRec.every(e => e.status === 403 && e.body === '{"title":"Forbidden"}'));
  const nws = seen.filter(x => x.u.startsWith('https://api.weather.gov/')), other = seen.filter(x => !x.u.startsWith('https://api.weather.gov/'));
  assert.ok(nws.length > 0 && nws.every(x => x.ua === NWS_UA['User-Agent']), JSON.stringify(nws));
  assert.match(NWS_UA['User-Agent'], /^PirateView\S* \(pirate-cam-4c4g\.vercel\.app, github\.com\/delladutchy\/pirate-cam\)$/, 'NWS format: (website, contact)');
  assert.ok(other.length > 0 && other.every(x => x.ua === null), 'NOAA CO-OPS and /api requests unchanged');
  const sink = bundleSink(), calls = [];
  await collect({ sink, now: NOW, fetchImpl: async (u, o) => { calls.push({ u: String(u), ua: o?.headers?.['User-Agent'] ?? null }); return fakeFetch(u, o); } });
  assert.ok(calls.filter(c => c.u.includes('api.weather.gov')).every(c => c.ua === NWS_UA['User-Agent']));
});

test('NOAA outage: hanging CO-OPS requests time out and the forecasts (unrecoverable) are still collected', async () => {
  const hang = async (url, opt = {}) => {
    if (String(url).includes('tidesandcurrents')) return new Promise((_, rej) => opt.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))));
    return fakeFetch(url, opt);
  };
  const t0 = Date.now(), keep = setInterval(() => {}, 1000);   // AbortSignal.timeout's timer does not hold the event loop
  const out = await collect({ sink: bundleSink(), fetchImpl: hang, now: NOW, buildForecasts: fakeApp, noaaTimeoutMs: 50 });
  clearInterval(keep);
  assert.ok(Date.now() - t0 < 5000, 'bounded by the per-request timeout, not by NOAA');
  assert.equal(out.steps.forecasts.ok, true, 'forecasts collected');
  assert.equal(out.steps.coops.ok, false); assert.match(out.steps.coops.error, /timeout/);
  assert.equal(out.status, 'partial');
  const order = Object.keys(out.steps); assert.ok(order.indexOf('forecasts') < order.indexOf('coops') && order.indexOf('forecasts') < order.indexOf('buoyBulk:44084'), 'forecasts run before the observation steps');
});

test('replay as issued: flags added after a record was issued take their historical value (old scores stay reproducible)', async () => {
  const { issuedFeatures, FEATURE_DEFAULTS } = await import('../js/config/features.js');
  const before = Object.fromEntries(Object.entries(FEATURE_DEFAULTS).filter(([k]) => k !== 'approachV2').map(([k, d]) => [k, d.value]));
  const f = issuedFeatures(before);
  assert.equal(f.approachV2, false, 'records from before wave pipeline 2.2.0 replay without approach V2');
  assert.equal(issuedFeatures({ ...before, approachV2: true }).approachV2, true, 'records issued with it replay with it');
  assert.equal(issuedFeatures({ ...before, skimSingleEnergy: true }).skimSingleEnergy, true, 'recorded values win');
});
