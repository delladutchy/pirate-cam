// Pirate View historical archive — collection core (server-side only; the app never imports this).
// One call = one hour. It gathers raw environmental measurements, model runs, the exact inputs the
// app consumed, and the forecast the app issued, then hands rows to a sink:
//   • bundleSink()  → one gzip NDJSON object per hour, stored by the Cloudflare Worker in R2 (primary)
//   • supabase()    → the optional PostgreSQL backend (archive/postgres/, inactive)
// Rows are identical for both sinks, so analysis and replay tools read either.
//
// De-duplication without a database: the caller passes `cursors` (what was already stored) and gets
// the next cursors back. Measurements are read back to the cursor (catch-up after an outage, up to
// what NOAA still serves: NDBC realtime2 ≈ 45 days, CO-OPS ≤ 31 days per request), at most
// MAX_CATCHUP_H per run, so a long outage is filled over the following runs. Losing the cursors only
// causes duplicates, which the analysis de-duplicates on natural keys — never a gap.
// Issued forecasts cannot be back-filled: they are what the app said at that hour.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fetchHead, SPEC_FILES, spectraFromFiles, partitionSpectrum } from '../buoy.js';
import { findRuns, buildRun as buildRunDefault } from '../nwps.js';
import { stabilitySummary } from '../../js/engine/stability.js';

export const ARCHIVE_VERSION = 'archive-3';
export const BACKFILL_H = 12;              // first run (no cursor): this much history
export const LATE_H = 6;                   // records may appear late, out of order: re-check this window
export const MAX_CATCHUP_H = 7 * 24;       // per run, so a bundle stays far below the 4.5 MB response limit
export const NDBC_KEEP_H = 45 * 24;
export const COOPS_MAX_H = 31 * 24;
const HOUR = 3600e3;
export const BUOYS = ['44084'];                                    // directional buoy used by the rated spots
export const COOPS_SERIES = [                                     // the app's observation stations, full 6-min series
  ['8557380', 'wind'], ['8557380', 'water_level'], ['8557380', 'air_temperature'], ['8557380', 'water_temperature'], ['8557380', 'air_pressure'],
  ['8570283', 'wind'], ['8570283', 'water_level'], ['8570283', 'air_temperature'], ['8570283', 'water_temperature'], ['8570283', 'air_pressure'],
];
/** NWS asks API clients to identify themselves with contact details, e.g. "(myweatherapp.com, contact@myweatherapp.com)"
 *  (https://www.weather.gov/documentation/services-web-api). Website + repository as contact: no personal email in a public repo. */
export const NWS_UA = { 'User-Agent': 'PirateView-archive/1.0 (pirate-cam-4c4g.vercel.app, github.com/delladutchy/pirate-cam)' };
export const NWS_POINTS = { dewey: [38.6915, -75.0745], bethany: [38.5395, -75.0545], southside: [38.605, -75.0605], northside: [38.6125, -75.065], conquest: [38.65, -75.07] };
export const NWS_FIELDS = ['windSpeed', 'windGust', 'windDirection', 'probabilityOfPrecipitation', 'probabilityOfThunder', 'temperature', 'skyCover', 'waveHeight', 'wavePeriod', 'waveDirection', 'primarySwellHeight', 'primarySwellDirection', 'windWaveHeight'];
export const TIDE_STATIONS = ['8557863', '8558690', '8570283'];
const COOPS = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?application=PirateView&format=json&time_zone=gmt&units=english';

/** Stable JSON (sorted keys) → sha256, so any stored copy can be verified. */
export function canonical(x) { return JSON.stringify(x, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(q => [q, v[q]])) : v)); }
export const sha256 = x => createHash('sha256').update(canonical(x)).digest('hex');
const shaText = s => createHash('sha256').update(s).digest('hex');
const iso = t => new Date(t).toISOString();
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// ── cursors ───────────────────────────────────────────────────────────────────────────────────────
/** Opaque cursor blob passed through the Worker untouched: gzip(JSON) → base64url. */
export const encodeCursors = c => gzipSync(Buffer.from(JSON.stringify(c))).toString('base64url');
export async function decodeCursors(s) {
  if (!s) return {};
  try { const { gunzipSync } = await import('node:zlib'); return JSON.parse(gunzipSync(Buffer.from(String(s).trim(), 'base64url')).toString()); }
  catch { return {}; }          // unreadable → behave like a first run (duplicates possible, no gaps)
}
/**
 * Window for a time series given its cursor { max, recent: [epoch minutes stored after max − LATE_H] }:
 * keep(t) is true for records not stored yet, within (lo, hi]. lookH = how far back to read.
 */
export function seriesWindow(cur, now) {
  const max = cur?.max ? Date.parse(cur.max) : null;
  const recent = new Set(cur?.recent || []);
  const lo = max == null ? now - BACKFILL_H * HOUR : max - LATE_H * HOUR;
  const hi = Math.min(now + HOUR, (max == null ? lo : max) + MAX_CATCHUP_H * HOUR);
  return { lo, hi, lookH: (now - lo) / HOUR + 1, keep: t => t > lo && t <= hi && !recent.has(Math.round(t / 60e3)) };
}
export function nextSeries(cur, storedTimes) {
  const all = [...(cur?.recent || []).map(m => m * 60e3), ...storedTimes];
  if (cur?.max) all.push(Date.parse(cur.max));
  if (!all.length) return cur || null;
  const max = Math.max(...all);
  return { max: iso(max), recent: [...new Set(all.filter(t => t > max - LATE_H * HOUR).map(t => Math.round(t / 60e3)))].sort((a, b) => a - b) };
}

// ── sinks ─────────────────────────────────────────────────────────────────────────────────────────
/** In-memory sink for one hourly bundle (R2). */
export function bundleSink() {
  const tables = {};
  return { kind: 'bundle', tables, async insert(table, rows) { (tables[table] ||= []).push(...rows); return rows.length; } };
}
/**
 * gzip NDJSON: line 1 = header (hour, versions, step log, counts, per-table sha256), then one line per
 * row: {"table": …, "row": …}. Returns { body: Buffer, sha256: hex of the gzip bytes, counts }.
 */
export function encodeBundle(header, tables) {
  const order = Object.keys(tables).sort();
  const counts = Object.fromEntries(order.map(t => [t, tables[t].length]));
  const tableSha = Object.fromEntries(order.map(t => [t, sha256(tables[t])]));
  const lines = [JSON.stringify({ table: '_header', row: { ...header, counts, tableSha } })];
  for (const t of order) for (const r of tables[t]) lines.push(JSON.stringify({ table: t, row: r }));
  const body = gzipSync(Buffer.from(lines.join('\n') + '\n'), { level: 9 });
  return { body, sha256: createHash('sha256').update(body).digest('hex'), counts, rawBytes: lines.reduce((a, l) => a + l.length + 1, 0) };
}
/** Supabase PostgREST sink (optional backend), never overwriting. */
export function supabase({ url, key, fetchImpl = fetch }) {
  const h = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  return {
    kind: 'postgres',
    async insert(table, rows) {
      if (!rows.length) return 0;
      const r = await fetchImpl(`${url}/rest/v1/${table}`, { method: 'POST', headers: { ...h, Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify(rows) });
      if (!r.ok) throw new Error(`supabase ${table} ${r.status}`);
      return rows.length;
    },
    async select(view) { const r = await fetchImpl(`${url}/rest/v1/${view}?select=*`, { headers: h }); if (!r.ok) throw new Error(`supabase ${view} ${r.status}`); return r.json(); },
    async rpc(fn, args = {}) { const r = await fetchImpl(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: h, body: JSON.stringify(args) }); if (!r.ok) throw new Error(`supabase rpc ${fn} ${r.status}`); return r.json(); },
  };
}

// ── forecast serialization ────────────────────────────────────────────────────────────────────────
export const FORECAST_COLUMNS = ['t', 'skim', 'skimLabel', 'body', 'surf', 'best', 'conf', 'confValue', 'confEnv', 'confRiding', 'access', 'coverage',
  'hsFt', 'surfFt', 'swellFt', 'modelFt', 'modelSwellFt', 'correctedFt', 'hybridFt', 'corrWeight', 'corrSwellWeight', 'approachHsM', 'approachKind',
  'tp', 'te', 'teSource', 'teRatio', 'teMeasuredWeight', 'powerKW', 'dirFrom', 'waveMode', 'waveSource', 'nwpsRun', 'waveStale',
  'tideFt', 'tideRateFtHr', 'tideRising', 'tideNorm', 'anomalyFt', 'windMph', 'windFrom', 'gustMph', 'windSource', 'windObsWeight',
  'pop', 'thunder', 'sky', 'airF', 'daylight', 'skimmable', 'wEnergy', 'wTide', 'wWind',
  'reachTier', 'energyModel', 'outerBarIndex', 'closeoutRisk', 'surfCloseoutIdx', 'bodyCloseoutIdx', 'surfCloseoutObserved', 'bodyCloseoutObserved',
  'stabSkim', 'stabBody', 'stabSurf', 'anomalyV2Ft'];   // anomalyV2Ft: two-gauge water-level residual (shadow unless waterLevelV2 is on)   // session-window stability class at that hour (null where not computed: night, quarter hours)
/** What the app showed for one spot: the "now" entry plus every on-the-hour entry of the timeline (≈ 6 days). */
export function forecastHours(cond, now) {
  const r = (x, d = 3) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
  const tl = cond.timeline || [];
  const keep = (x, i) => i === 0 || (x.t >= now - 0.5 * HOUR && x.t.getUTCMinutes() === 0 && x.t.getUTCSeconds() === 0);
  const rows = tl.filter(keep).map(x => {
    const w = x.waves || {}, sp = x.sports || {}, ci = x.confidenceInfo || {}, d = x.detail || {}, c = w.correction || {}, W = x.weights || {};
    return [iso(x.t), r(x.score, 2), x.label ?? null, r(sp.body?.score, 2), r(sp.surf?.score, 2), sp.best?.sport ?? null, ci.level ?? null, r(ci.value), ci.environment?.level ?? null, ci.riding?.level ?? null, ci.access ?? null, r(x.coverage),
      r(w.hsFt), r(w.ft), r(w.swellFt), r(w.modelFt), r(w.modelSwellFt), r(c.correctedFt), r(c.hybridFt), r(c.weight), r(c.swellWeight), r(w.approachHsM), w.approachKind ?? null,
      r(w.periodS, 2), r(w.te, 2), w.teApprox ?? null, r(w.teRatio), r(w.teMeasured?.weight), r(w.powerKW, 4), r(w.fromDeg, 1), c.mode ?? null, w.source ?? null, w.run ?? null, w.stale ?? null,
      r(x.tide?.height), r(x.tide?.rateFtHr), x.tide?.rising ?? null, r(x.tideNorm), r(x.anomalyFt), r(x.wind?.mph, 2), r(x.wind?.fromDeg, 1), r(x.wind?.gustMph, 2), x.wind?.source ?? null, r(x.wind?.obsWeight),
      r(x.pop, 1), r(x.thunder, 1), r(x.sky, 1), r(x.airF, 1), x.daylight ?? null, x.skimmable ?? null, r(W.energy), r(W.tide), r(W.wind),
      d.reachTier ?? null, d.energyModel ?? null, r(d.outerBarRisk), r(d.closeoutRisk), r(sp.surf?.closeout?.predictedRisk), r(sp.body?.closeout?.predictedRisk), sp.surf?.closeout?.observed ?? null, sp.body?.closeout?.observed ?? null,
      x.stability?.sports?.skim?.class ?? null, x.stability?.sports?.body?.class ?? null, x.stability?.sports?.surf?.class ?? null, r(x.anomalyV2Ft)];
  });
  return { columns: FORECAST_COLUMNS, rows };
}
export const compactForecast = forecastHours;   // name used by the PostgreSQL backend and older tests

/** Inputs summary kept beside the hours (sea state, correction anchor, storm memory, run used). */
export function forecastInputs(cond) {
  const s = cond.seaState;
  return { accessExperimental: cond.accessExperimental ?? null,
    seaState: s ? { t: s.t, totalHm0: s.totalHm0, windSeaHm0: s.windSeaHm0, onshoreSwellHm0: s.onshoreSwellHm0, onshoreLongHm0: s.onshoreLongHm0 ?? null, onshoreShortHm0: s.onshoreShortHm0 ?? null } : null,
    nwpsRun: cond.waveModelInfo?.run ?? cond.timeline?.[0]?.waves?.run ?? null, nwpsFallback: cond.waveModelInfo?.fallback ?? null, newestSpectrum: s?.t ?? null,
    correction: cond.correction ? { status: cond.correction.status, mode: cond.correction.mode, lastObsT: cond.correction.lastObsT, anchor: cond.correction.anchor } : null,
    status: cond.status ?? null, storm: cond.storm ? { status: cond.storm.status, index: cond.storm.index } : null, tideRange: cond.tideRange ?? null,
    // water level actually used: per-gauge residuals, weights, ages, the blended "now", offset and half-life
    waterLevel: cond.waterLevel ? { inScore: !!cond.waterLevel.inScore, status: cond.waterLevel.status, t: cond.waterLevel.t, nowM: cond.waterLevel.nowM, offsetM: cond.waterLevel.offsetM, halfLifeH: cond.waterLevel.halfLifeH, disagreeM: cond.waterLevel.disagreeM, stations: cond.waterLevel.stations, factors: cond.waterLevel.factors.map(f => f.why) } : null,
    pressure: cond.pressure ?? null,
    // stability now: classes, drivers, wind ramps / transitions, pressure cross-check (hourly classes are in the rows)
    stabilityNow: cond.stability ? stabilitySummary(cond.stability) : null };
}

// ── the app, server-side, with its inputs recorded ────────────────────────────────────────────────
/** Freeze the clock (Date.now and `new Date()`) while fn runs, so inputs and outputs can be replayed exactly. */
export async function withFrozenClock(now, fn) {
  const Real = globalThis.Date;
  class Frozen extends Real { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  globalThis.Date = Frozen;
  try { return await fn(); } finally { globalThis.Date = Real; }
}
/**
 * Build the app's forecasts with the same code the browser runs. Relative /api URLs go to `site`.
 * `record(entry)` receives every response the app consumed: { url (as the app asked), status, type, body }.
 * `fetchOverride` (replay) answers instead of the network.
 */
export async function appForecasts(site, now, { record = null, fetchOverride = null, spotIds = null } = {}) {
  const native = globalThis.fetch;
  globalThis.fetch = async (u, o) => {
    const asked = String(u);
    if (fetchOverride) return fetchOverride(asked, o);
    // server-side only: identify ourselves to api.weather.gov, as its policy asks (a 403 at 2026-12-01T13:07Z
    // is suspected, not confirmed, to be related). Browsers send their own; the response — including any HTTP
    // failure — is recorded for replay exactly as received.
    const opts = /^https:\/\/api\.weather\.gov\//.test(asked) ? { ...(o || {}), headers: { ...(o?.headers || {}), ...NWS_UA } } : o;
    const r = await native(asked.startsWith('/') ? site + asked : asked, opts);
    if (!record) return r;
    const body = await r.text();
    record({ url: asked, status: r.status, type: r.headers.get('content-type') || null, body });
    return new Response([101, 204, 205, 304].includes(r.status) ? null : body, { status: r.status, statusText: r.statusText, headers: { 'content-type': r.headers.get('content-type') || 'application/json' } });
  };
  try {
    return await withFrozenClock(now, async () => {
      const [{ spots }, { loadSpotData }, { buildConditions }, { clearMemoryCache }] = await Promise.all([import('../../js/config/spots.js'), import('../../js/data/load.js'), import('../../js/engine/conditions.js'), import('../../js/data/http.js')]);
      clearMemoryCache();       // a warm instance must not reuse last hour's responses: every input is fetched and recorded
      const out = [];
      for (const spot of spots.filter(s => s.sources?.nwps && (!spotIds || spotIds.includes(s.id)))) out.push({ spotId: spot.id, cond: buildConditions(spot, await loadSpotData(spot), new Date(now)) });
      return out;
    });
  } finally { globalThis.fetch = native; }
}
/**
 * Input rows for one hour. A body identical to what was stored for the same URL last time is kept as a
 * reference (`same`), so unchanged inputs (tides, model runs) are stored once; replay resolves it.
 */
export function inputRows(entries, prevShas = {}, hourIso) {
  const next = { ...prevShas }, rows = [];
  for (const e of entries) {
    const sha = shaText(e.body ?? ''), short = sha.slice(0, 16);
    const unchanged = prevShas[e.url] === short;
    rows.push({ issued_at: hourIso, url: e.url, status: e.status, type: e.type, bytes: Buffer.byteLength(e.body ?? ''), sha256: sha, body: unchanged ? null : e.body, same: unchanged });
    next[e.url] = short;
  }
  // forget URLs the app stopped asking for (dated query strings) so the cursor stays small
  for (const u of Object.keys(next)) if (!entries.some(e => e.url === u)) delete next[u];
  return { rows, next };
}

// ── collection ────────────────────────────────────────────────────────────────────────────────────
let NOAA_TIMEOUT_MS = 12e3;   // one CO-OPS request: normally < 1 s; NOAA's gateway gives up only after ~60 s
const timeoutSignal = ms => (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined);
let DEADLINE = Infinity;     // set per collection: steps not started before it are skipped (keeps Vercel time bounded)
async function step(log, name, fn) {
  const t0 = Date.now();
  if (t0 > DEADLINE) { log[name] = { ok: false, skipped: 'deadline', error: 'collection deadline reached' }; return; }
  try { const rows = await fn(); log[name] = { ok: true, rows, ms: Date.now() - t0 }; }
  catch (e) { log[name] = { ok: false, error: String(e && e.message || e).slice(0, 200), ms: Date.now() - t0 }; }
}
const specBytes = hours => 1200 + (2 * hours + 4) * 1000;
const bulkBytes = hours => 400 + (2 * hours + 4) * 110;
const lineTime = l => { const f = l.trim().split(/\s+/); return Date.UTC(+f[0], +f[1] - 1, +f[2], +f[3], +f[4]); };
const coopsDate = t => new Date(t).toISOString().slice(0, 16).replace(/-/g, '').replace('T', '%20');

/**
 * Run one collection.
 * deps: { sink, fetchImpl, now, buildForecasts(now, record) → [{spotId, cond}], versions, cursors,
 *         storageLevel ('ok'|'warn70'|'warn85'|'critical95'), buildRun (tests) }
 * → { id, status, steps, cursors, versions }
 */
export const RECOVERED_LAG_H = 3;    // a measurement stored more than 3 h after its own time was recovered by catch-up
export async function collect({ sink, fetchImpl = fetch, now = Date.now(), buildForecasts = null, versions = {}, cursors = {}, storageLevel = null, buildRun = buildRunDefault, budgetMs = 100e3, noaaTimeoutMs = 12e3 }) {
  const at = iso(now), hourIso = iso(Math.floor(now / HOUR) * HOUR), log = {}, cur = structuredClone(cursors || {}), nc = structuredClone(cur);
  DEADLINE = Date.now() + budgetMs; NOAA_TIMEOUT_MS = noaaTimeoutMs;
  const lag = t => Math.round((now - t) / HOUR * 100) / 100;
  const mark = t => ({ lag_h: lag(t), recovered: lag(t) > RECOVERED_LAG_H });
  const critical = storageLevel === 'warn75' || storageLevel === 'stop80';
  log.storage = { level: storageLevel || 'unknown' };

  // The app's forecasts first: an issued forecast can never be collected later, while every observation
  // below is caught up by the next run (cursors + back-fill). A NOAA outage that slows the observation
  // steps therefore can no longer use up the budget before the forecasts are built (2026-12-02T07).
  if (buildForecasts) await step(log, 'forecasts', async () => {
    const entries = [];
    const built = await buildForecasts(now, e => entries.push(e));
    const { rows: inputs, next } = inputRows(entries, cur.inputs || {}, hourIso);
    await sink.insert('inputs', inputs);
    nc.inputs = next;
    log.inputs = { urls: inputs.length, stored: inputs.filter(x => !x.same).length, bytes: inputs.reduce((a, x) => a + (x.body ? x.bytes : 0), 0) };
    return sink.insert('forecasts', built.map(({ spotId, cond }) => {
      const hours = forecastHours(cond, now), inputsSummary = forecastInputs(cond);
      return { spot_id: spotId, issued_at: hourIso, computed_at: at, retrieved_at: at, versions, inputs: inputsSummary, hours: canonical(hours), sha256: sha256({ versions, inputs: inputsSummary, hours }) };
    }));
  });

  for (const st of BUOYS) await step(log, `buoySpectra:${st}`, async () => {
    const win = seriesWindow(cur.spec?.[st], now);
    const texts = Object.fromEntries(await Promise.all(SPEC_FILES.map(async e => [e, await fetchHead(`https://www.ndbc.noaa.gov/data/realtime2/${st}.${e}`, specBytes(clamp(win.lookH, BACKFILL_H, NDBC_KEEP_H)), 15000, fetchImpl)])));
    const recs = spectraFromFiles(texts, 1e6).filter(s => win.keep(s.t));
    const times = new Set(recs.map(s => s.t));
    // raw lines exactly as NDBC published them (lossless: precision, missing-value codes, separation frequency)
    const raw = [];
    for (const e of SPEC_FILES) for (const l of texts[e].split('\n')) if (l && !l.startsWith('#')) { const t = lineTime(l); if (times.has(t)) raw.push({ station: st, file: e, t: iso(t), line: l, ...mark(t) }); }
    await sink.insert('buoy_raw', raw);
    const n = await sink.insert('buoy_spectra', recs.map(s => { const bands = s.bands.map(b => [b.f, b.df, b.e, b.a1, b.a2, b.r1, b.r2]); return { station: st, t: iso(s.t), retrieved_at: at, ...mark(s.t), sep_freq: s.sepFreq, bands: canonical(bands), partitions: partitionSpectrum(s.bands), method: 'api/buoy.js watershed+dirsplit v2 (longShare)', sha256: sha256(bands) }; }));
    (nc.spec ||= {})[st] = nextSeries(cur.spec?.[st], [...times]);
    return n;
  });
  for (const st of BUOYS) await step(log, `buoyBulk:${st}`, async () => {
    const win = seriesWindow(cur.bulk?.[st], now);
    const text = await fetchHead(`https://www.ndbc.noaa.gov/data/realtime2/${st}.txt`, bulkBytes(clamp(win.lookH, BACKFILL_H, NDBC_KEEP_H)), 15000, fetchImpl);
    const lines = text.split('\n'), head = lines[0].replace(/^#/, '').trim().split(/\s+/);
    const rows = lines.filter(l => l && !l.startsWith('#')).map(l => ({ t: lineTime(l), line: l, f: l.trim().split(/\s+/) })).filter(x => win.keep(x.t));
    const n = await sink.insert('buoy_bulk', rows.map(x => ({ station: st, t: iso(x.t), retrieved_at: at, ...mark(x.t), row: Object.fromEntries(head.map((k, i) => [k, x.f[i]])), line: x.line })));
    (nc.bulk ||= {})[st] = nextSeries(cur.bulk?.[st], rows.map(x => x.t));
    return n;
  });
  await step(log, 'coops', async () => {
    let n = 0; const errors = [];
    // each series is bounded (a hanging NOAA gateway answers 504 only after ~60 s) and the series run in
    // parallel, so one slow station cannot hold the rest of the collection
    await Promise.all(COOPS_SERIES.map(async ([st, product]) => {
      const key = `${st}:${product}`, win = seriesWindow(cur.coops?.[key], now);
      const lo = Math.max(win.lo, now - COOPS_MAX_H * HOUR), hi = Math.min(win.hi, now);
      try {
        const r = await fetchImpl(`${COOPS}&product=${product}&station=${st}&begin_date=${coopsDate(lo)}&end_date=${coopsDate(hi)}${product === 'water_level' ? '&datum=MLLW' : ''}`, { signal: timeoutSignal(NOAA_TIMEOUT_MS) });
        if (!r.ok) throw new Error(`${r.status}`);
        const j = await r.json();
        if (j.error && !/no data/i.test(j.error.message || '')) throw new Error(String(j.error.message || 'error').slice(0, 80));
        const rows = (j.data || []).map(d => ({ t: Date.parse(d.t.replace(' ', 'T') + 'Z'), d })).filter(x => win.keep(x.t));
        n += await sink.insert('coops_obs', rows.map(x => ({ station: st, product, t: iso(x.t), retrieved_at: at, ...mark(x.t), value: x.d })));
        (nc.coops ||= {})[key] = nextSeries(cur.coops?.[key], rows.map(x => x.t));
      } catch (e) { errors.push(`${key} ${e.name === 'TimeoutError' || e.name === 'AbortError' ? `timeout ${NOAA_TIMEOUT_MS / 1000} s` : e.message}`); }
    }));
    if (errors.length === COOPS_SERIES.length) throw new Error(errors.join('; ').slice(0, 200));
    if (errors.length) log.coopsPartial = errors;
    return n;
  });
  await step(log, 'nwps', async () => {
    const { latest, previous } = await findRuns(now, fetchImpl);
    if (!latest) throw new Error('no NWPS run found on NOMADS');
    const stored = new Set(cur.nwps || []); let n = 0;
    for (const run of [previous, latest].filter(Boolean)) {
      if (stored.has(run)) continue;
      const data = await buildRun(run);
      n += await sink.insert('nwps_runs', [{ run, ref_time: data.runTime, posted_at: data.meta?.fileModified ?? data.fileModified ?? null, retrieved_at: at, data: canonical(data), sha256: sha256(data) }]);
      stored.add(run);
    }
    nc.nwps = [...stored].sort().slice(-8);
    return n;
  });
  if (critical) log.nwsGrid = { ok: true, rows: 0, skipped: 'storage ≥ 75 % of the free allowance — NWS grid snapshots paused (the app inputs still record what it used); the Worker stops all writes at 80 %' };
  else await step(log, 'nwsGrid', async () => {
    const rows = [], seen = new Set();
    nc.nwsPoint ||= {}; nc.nws ||= {};
    for (const [name, [lat, lon]] of Object.entries(NWS_POINTS)) {
      let pt = cur.nwsPoint?.[name];
      if (!pt) {
        const p = await fetchImpl(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, { headers: { Accept: 'application/geo+json', ...NWS_UA } });
        if (!p.ok) throw new Error(`nws points ${p.status}`);
        const pj = (await p.json()).properties || {};
        if (!pj.forecastGridData) continue;
        pt = { gid: `${pj.gridId}/${pj.gridX},${pj.gridY}`, url: pj.forecastGridData };
        nc.nwsPoint[name] = pt;
      }
      if (seen.has(pt.gid)) continue; seen.add(pt.gid);
      const g = await fetchImpl(pt.url, { headers: { Accept: 'application/geo+json', ...NWS_UA } });
      if (!g.ok) throw new Error(`nws grid ${g.status}`);
      const P = (await g.json()).properties || {};
      if (P.updateTime && cur.nws?.[pt.gid] === P.updateTime) continue;        // unchanged since the last snapshot
      const data = Object.fromEntries(NWS_FIELDS.filter(f => P[f]?.values).map(f => [f, { uom: P[f].uom || null, values: P[f].values.map(v => [v.validTime, v.value]) }]));
      rows.push({ grid_id: pt.gid, slot: hourIso, update_time: P.updateTime || null, retrieved_at: at, data: canonical(data), sha256: sha256(data) });
      nc.nws[pt.gid] = P.updateTime || null;
    }
    return sink.insert('nws_grid', rows);
  });
  await step(log, 'tides', async () => {
    const day = at.slice(0, 10), ymd = day.replace(/-/g, ''); let n = 0; nc.tides ||= {};
    for (const st of TIDE_STATIONS) {
      if (cur.tides?.[st] === day) continue;
      const r = await fetchImpl(`${COOPS}&product=predictions&interval=hilo&datum=MLLW&station=${st}&begin_date=${ymd}&range=48`, { signal: timeoutSignal(NOAA_TIMEOUT_MS) });
      if (!r.ok) throw new Error(`tides ${st} ${r.status}`);
      const j = await r.json(); if (!j.predictions) throw new Error(`tides ${st} empty`);
      n += await sink.insert('tide_predictions', [{ station: st, day, retrieved_at: at, data: canonical(j.predictions) }]);
      nc.tides[st] = day;
    }
    return n;
  });
  if (sink.tables) {   // bundle sink: summarize what this run recovered from earlier hours (catch-up) — never forecasts
    const rec = {};
    for (const t of ['buoy_spectra', 'buoy_bulk', 'coops_obs']) { const r = (sink.tables[t] || []).filter(x => x.recovered); if (r.length) rec[t] = { n: r.length, oldest: r.map(x => x.t).sort()[0] }; }
    log.recovered = rec;
  }
  const results = Object.entries(log).filter(([k, v]) => v && typeof v === 'object' && 'ok' in v).map(([, v]) => v);
  const failed = results.filter(x => !x.ok).length;
  const status = failed === 0 ? 'ok' : failed === results.length ? 'failed' : 'partial';
  const row = { id: hourIso.slice(0, 13), started_at: at, finished_at: iso(Date.now()), status, steps: log, app_version: { archive: ARCHIVE_VERSION, ...versions } };
  await sink.insert('collections', [row]).catch(() => {});
  return { id: row.id, hour: hourIso, status, steps: log, cursors: nc, versions };
}
