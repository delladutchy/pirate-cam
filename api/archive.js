// Historical archive collector (Vercel function). INACTIVE until ARCHIVE_PUBLIC_KEY (or ARCHIVE_SECRET) is set — without it
// every request gets 503 and nothing runs. The app never calls this endpoint.
//
// Primary backend: Cloudflare R2. The Pirate View archive Worker (archive/cloudflare/) calls
//   POST /api/archive?backend=r2   x-pv-hour: 2026-11-30T19   x-pv-ts / x-pv-sig: Ed25519 signature
//   (verified with ARCHIVE_PUBLIC_KEY — a public key, so Vercel holds no secret; legacy: x-archive-key = ARCHIVE_SECRET)
//   body: the opaque cursor blob from the previous run
// and receives one hour's gzip NDJSON bundle, which only the Worker can store (through its R2
// binding — this function holds no storage credentials at all). Headers carry the bundle's sha256
// (R2 verifies it on upload), the next cursors, the status and row counts.
//
// Optional backend (inactive, kept for the future): PostgreSQL/Supabase — archive/postgres/.
import { timingSafeEqual, createHash, createPublicKey, verify as verifySig } from 'node:crypto';
import { collect, bundleSink, encodeBundle, encodeCursors, decodeCursors, supabase, appForecasts, ARCHIVE_VERSION } from './_archive/core.js';

export const config = { maxDuration: 120 };     // the collector stops starting new steps after 100 s
const LEVELS = new Set(['ok', 'warn70', 'warn75', 'stop80']);

export async function versionsNow() {
  const [{ SKIM_ENGINE_VERSION }, { SPORTS_ENGINE_VERSION }, { WAVE_PIPELINE_VERSION }, { CALIBRATION_CONFIG_VERSION, CALIBRATION_CONFIG_HASH }, { activeFeatures }, { WATER_LEVEL_VERSION }, { STABILITY_VERSION }] = await Promise.all([
    import('../js/engine/skim/engine.js'), import('../js/engine/sports.js'), import('../js/engine/surf.js'), import('../js/config/calibration.js'), import('../js/config/features.js'), import('../js/engine/waterlevel.js'), import('../js/engine/stability.js')]);
  return { archive: ARCHIVE_VERSION, skim: SKIM_ENGINE_VERSION, sports: SPORTS_ENGINE_VERSION, waves: WAVE_PIPELINE_VERSION, waterLevel: WATER_LEVEL_VERSION, stability: STABILITY_VERSION, config: CALIBRATION_CONFIG_VERSION, configHash: CALIBRATION_CONFIG_HASH ?? null, features: activeFeatures(),
    deployment: process.env.VERCEL_GIT_COMMIT_SHA || null, units: { coopsWind: 'knots', coopsWater: 'ft MLLW', coopsTemp: 'deg F', coopsPressure: 'hPa' } };
}

async function readBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString();
  if (req.body && typeof req.body === 'object') return '';
  const chunks = []; for await (const c of req) chunks.push(c); return Buffer.concat(chunks).toString();
}

export default async function handler(req, res, deps = {}) {
  // Isolation: nothing here is reachable from the app, and nothing here may throw past this function.
  const cpu0 = process.cpuUsage(), t0 = Date.now();
  const meter = () => { const c = process.cpuUsage(cpu0); res.setHeader('X-PV-Cpu-Ms', String(Math.round((c.user + c.system) / 1000))); res.setHeader('X-PV-Wall-Ms', String(Date.now() - t0)); };
  try { return await run(req, res, deps, meter); }
  catch (e) { meter(); return res.status(500).json({ error: 'collector failed', detail: String(e?.message || e).slice(0, 200) }); }
}

export const SIG_MAX_SKEW_MS = 5 * 60e3;
/** Ed25519 check of the Worker's signature (ARCHIVE_PUBLIC_KEY = public JWK; not a secret). */
export function signatureValid(publicJwk, { hour, ts, sig, body, now }) {
  try {
    if (!hour || !ts || !sig || !(Math.abs(now - Number(ts)) <= SIG_MAX_SKEW_MS)) return false;
    const key = createPublicKey({ key: typeof publicJwk === 'string' ? JSON.parse(publicJwk) : publicJwk, format: 'jwk' });
    const msg = `pv-archive-v1\n${hour}\n${ts}\n${createHash('sha256').update(body).digest('hex')}`;
    return verifySig(null, Buffer.from(msg), key, Buffer.from(String(sig), 'base64url'));
  } catch { return false; }
}

async function run(req, res, deps, meter) {
  const { ARCHIVE_SECRET, ARCHIVE_PUBLIC_KEY } = process.env;
  res.setHeader('Cache-Control', 'no-store');
  if (!ARCHIVE_SECRET && !ARCHIVE_PUBLIC_KEY) return res.status(503).json({ error: 'archive not configured' });
  const now = deps.now ?? Date.now();
  const same = (x, y) => { const a = Buffer.from(String(x || '')), b = Buffer.from(String(y || '')); return !!y && a.length === b.length && timingSafeEqual(a, b); };
  const body = req.method === 'POST' ? await readBody(req) : '';
  const h = req.headers || {};
  const signed = !!ARCHIVE_PUBLIC_KEY && signatureValid(ARCHIVE_PUBLIC_KEY, { hour: h['x-pv-hour'], ts: h['x-pv-ts'], sig: h['x-pv-sig'], body, now: deps.clock ?? Date.now() });
  if (!signed && !same(h['x-archive-key'], ARCHIVE_SECRET)) return res.status(401).json({ error: 'unauthorized' });
  const backend = String(req.query?.backend || '');
  const site = deps.site || `https://${req.headers?.host}`;
  const versions = deps.versions || await versionsNow();
  const buildForecasts = deps.buildForecasts || ((t, record) => appForecasts(site, t, { record }));

  if (backend === 'r2') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    // the Worker names the hour it will store under; refuse anything that is not the current hour
    const hour = String(req.headers?.['x-pv-hour'] || '');
    const hourStart = Date.parse(hour + ':00:00Z');
    if (!/^\d{4}-\d\d-\d\dT\d\d$/.test(hour) || !(now >= hourStart && now < hourStart + 3600e3)) return res.status(409).json({ error: 'hour mismatch', hour, now: new Date(now).toISOString() });
    const level = LEVELS.has(req.headers?.['x-pv-storage-level']) ? req.headers['x-pv-storage-level'] : null;
    const cursors = await decodeCursors(body);
    const sink = bundleSink();
    const out = await collect({ sink, fetchImpl: deps.fetchImpl, now, versions, cursors, storageLevel: level, buildForecasts, ...(deps.buildRun ? { buildRun: deps.buildRun } : {}) });
    const header = { hour, archive: ARCHIVE_VERSION, collectedAt: new Date(now).toISOString(), status: out.status, steps: out.steps, versions,
      note: 'forecasts are the snapshot issued this hour; measurement rows with recovered=true were published earlier and stored late by catch-up' };
    const bundle = encodeBundle(header, sink.tables);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('X-PV-Sha256', bundle.sha256);
    res.setHeader('X-PV-Status', out.status);
    res.setHeader('X-PV-Archive', ARCHIVE_VERSION);
    res.setHeader('X-PV-Counts', Object.entries(bundle.counts).map(([k, v]) => `${k}=${v}`).join(','));
    res.setHeader('X-PV-Cursors', encodeCursors(out.cursors));
    res.setHeader('X-PV-Recovered', Object.entries(out.steps.recovered || {}).map(([k, v]) => `${k}=${v.n}`).join(','));
    meter();
    return res.status(200).send(bundle.body);
  }

  if (backend === 'postgres') {
    // Optional backend — inactive unless SUPABASE_URL and SUPABASE_SERVICE_KEY are also set.
    const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return res.status(503).json({ error: 'postgres backend not configured' });
    const db = supabase({ url: SUPABASE_URL, key: SUPABASE_SERVICE_KEY, fetchImpl: deps.dbFetch });
    if (req.query?.health) {
      try { const [health] = await db.select('archive_health'); return res.status(200).json({ health, storage: await db.rpc('archive_storage') }); }
      catch { return res.status(502).json({ error: 'archive unreachable' }); }
    }
    let storage = null, cursors = {};
    try { storage = await db.rpc('archive_storage'); } catch {}
    try { cursors = await decodeCursors((await db.rpc('archive_last_cursors'))?.cursors); } catch {}
    const level = ({ warn85: 'warn75', critical95: 'stop80' })[storage?.level] ?? storage?.level ?? null;   // map the database's own levels
    const out = await collect({ sink: db, fetchImpl: deps.fetchImpl, now, versions, cursors, storageLevel: level, buildForecasts, ...(deps.buildRun ? { buildRun: deps.buildRun } : {}) });
    await db.insert('collection_cursors', [{ id: out.id, cursors: encodeCursors(out.cursors) }]).catch(() => {});
    return res.status(out.status === 'failed' ? 502 : 200).json({ id: out.id, status: out.status, steps: out.steps, storage });
  }
  return res.status(400).json({ error: 'backend must be r2 or postgres' });
}
