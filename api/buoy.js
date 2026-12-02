// GET /api/buoy?station=44084            → the latest usable observation (small JSON)
// GET /api/buoy?station=44084&spectra=24 → the last N hourly directional spectra, partitioned into
//                                          wave systems (height, periods, direction, spread, share)
// GET /api/buoy?station=44084&detail=1   → the newest directional spectrum as raw bands (for the Ocean
//                                          Metrics spectrum and wave grouping) plus 72 h of water
//                                          temperature. Display only; fetched on demand by the panel.
// GET /api/buoy?station=44084&history=14 → the last N days (≤ 14) of wave records, compact, for
//                                          storm memory (engine/storm.js). NDBC keeps 45 days in
//                                          this same file, so the history is durable without any
//                                          storage of our own.
// NDBC realtime text files don't allow browser (CORS) access, so this function fetches and parses
// them. Cached at Vercel's edge: latest 10 min, history 30 min (NDBC updates every 30 min).

const ALLOWED = new Set(['44084', '44009', '44091', '44099']); // Pirate View spots' buoy + the ocean map's buoy overlay
const COLS = ['YY', 'MM', 'DD', 'hh', 'mm', 'WDIR', 'WSPD', 'GST', 'WVHT', 'DPD', 'APD', 'MWD', 'PRES', 'ATMP', 'WTMP'];

export function parseRealtime(text, now = Date.now()) {
  const lines = text.split('\n').filter(l => l && !l.startsWith('#'));
  const rows = lines.slice(0, 12).map(l => {
    const f = l.trim().split(/\s+/);
    const r = {}; COLS.forEach((c, i) => { r[c] = f[i]; });
    r.t = Date.UTC(+r.YY, +r.MM - 1, +r.DD, +r.hh, +r.mm);
    return r;
  }).filter(r => Number.isFinite(r.t) && now - r.t < 3 * 3600e3); // ignore anything older than 3 h

  // Latest non-missing value for each field (fields can be "MM" on a single report).
  const latest = key => {
    for (const r of rows) { const v = parseFloat(r[key]); if (r[key] !== 'MM' && Number.isFinite(v)) return { v, t: r.t }; }
    return null;
  };
  const wv = latest('WVHT'), dp = latest('DPD'), ap = latest('APD'), md = latest('MWD'), wt = latest('WTMP');
  return {
    observedAt: wv ? new Date(wv.t).toISOString() : null,
    waveHeightFt: wv ? +(wv.v * 3.28084).toFixed(1) : null,
    dominantPeriodS: dp ? dp.v : null,
    averagePeriodS: ap ? ap.v : null,
    waveFromDeg: md ? md.v : null,
    waterTempF: wt ? +(wt.v * 9 / 5 + 32).toFixed(0) : null,
    waterObservedAt: wt ? new Date(wt.t).toISOString() : null,
  };
}

/** Wave records of the last `days` days, oldest first: { t0 (ms), step: null, rows: [[min since t0,
 *  WVHT m, DPD s|null, APD s|null, MWD deg|null]] } — rows with no WVHT are left out (gaps stay gaps). */
export function parseHistory(text, now = Date.now(), days = 14) {
  const from = now - days * 86400e3, out = [];
  const num = s => (s === 'MM' || s == null ? null : (Number.isFinite(parseFloat(s)) ? parseFloat(s) : null));
  for (const l of text.split('\n')) {
    if (!l || l.startsWith('#')) continue;
    const f = l.trim().split(/\s+/);
    const t = Date.UTC(+f[0], +f[1] - 1, +f[2], +f[3], +f[4]);
    if (!Number.isFinite(t) || t < from || t > now + 3600e3) continue;
    const hs = num(f[8]);
    if (hs == null) continue;
    out.push([t, hs, num(f[9]), num(f[10]), num(f[11])]);
  }
  out.sort((a, b) => a[0] - b[0]);
  const t0 = out.length ? out[0][0] : null;
  return { t0, rows: out.map(([t, ...r]) => [Math.round((t - t0) / 60e3), ...r]) };
}

// ---------------- directional wave spectrum (NDBC realtime2 .data_spec / .swdir / .swdir2 / .swr1 / .swr2) ----------------
// Hourly, 64 frequency bands. Per band: spectral density E (m²/Hz), mean direction α1 (° true, waves
// coming FROM), principal direction α2, and the normalized directional moments r1, r2 (Longuet-
// Higgins et al. 1963; NDBC Tech. Doc. 96-01). NDBC's own swell / wind-sea split (.spec SwH / WWH)
// needs a separation frequency, which is often missing (9.999) — this partitioning does not use it.
export const SPEC_FILES = ['data_spec', 'swdir', 'swdir2', 'swr1', 'swr2'];

/** Lines "YY MM DD hh mm [sep] v (f) v (f) …" → Map(tMs → { sep, values: [[f, v], …] }). */
export function parseSpecFile(text, withSep = false) {
  const out = new Map();
  for (const l of String(text).split('\n')) {
    if (!l || l.startsWith('#')) continue;
    const f = l.trim().split(/\s+/);
    const t = Date.UTC(+f[0], +f[1] - 1, +f[2], +f[3], +f[4]);
    if (!Number.isFinite(t)) continue;
    const values = []; const re = /(-?[\d.]+)\s*\(([\d.]+)\)/g; let m;
    while ((m = re.exec(l))) values.push([+m[2], +m[1]]);
    out.set(t, { sep: withSep ? parseFloat(f[5]) : null, values });
  }
  return out;
}

/** Combine the five files into hourly band lists: [{ t, sepFreq, bands: [{ f, df, e, a1, a2, r1, r2 }] }],
 *  newest first, at most `hours` records. Records missing any file, or with mismatched bands, are skipped. */
export function spectraFromFiles(texts, hours = 24) {
  const S = parseSpecFile(texts.data_spec, true), A1 = parseSpecFile(texts.swdir), A2 = parseSpecFile(texts.swdir2), R1 = parseSpecFile(texts.swr1), R2 = parseSpecFile(texts.swr2);
  const out = [];
  for (const [t, s] of [...S.entries()].sort((a, b) => b[0] - a[0])) {
    if (out.length >= hours) break;
    const a1 = A1.get(t), a2 = A2.get(t), r1 = R1.get(t), r2 = R2.get(t);
    if (!a1 || !r1 || a1.values.length !== s.values.length || r1.values.length !== s.values.length) continue;
    const f = s.values.map(v => v[0]);
    const bands = s.values.map(([fi, e], i) => {
      const lo = i ? (fi + f[i - 1]) / 2 : fi - (f[1] - f[0]) / 2, hi = i < f.length - 1 ? (fi + f[i + 1]) / 2 : fi + (fi - f[i - 1]) / 2;
      return { f: fi, df: hi - lo, e: Math.max(0, e), a1: a1.values[i][1], a2: a2 ? a2.values[i]?.[1] ?? null : null, r1: Math.min(1, Math.max(0, r1.values[i][1])), r2: r2 ? r2.values[i]?.[1] ?? null : null };
    });
    out.push({ t, sepFreq: Number.isFinite(s.sep) && s.sep < 9 ? s.sep : null, bands });
  }
  return out;
}

const RAD = Math.PI / 180;
const angd = (a, b) => { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; };
/** Bulk statistics of a set of bands: Hm0 = 4√m0, Tp (peak band), Te = m₋₁/m0 (energy period),
 *  Tm01 = m0/m1, mean direction and directional spread from the energy-weighted first moments. */
export function bandStats(bands) {
  let m0 = 0, m1 = 0, mm1 = 0, x = 0, y = 0, peak = null;
  for (const b of bands) {
    const e = b.e * b.df; if (!(e > 0)) continue;
    m0 += e; m1 += e * b.f; mm1 += e / b.f;
    x += e * b.r1 * Math.cos(b.a1 * RAD); y += e * b.r1 * Math.sin(b.a1 * RAD);
    if (!peak || b.e > peak.e) peak = b;
  }
  if (!(m0 > 0)) return null;
  const R = Math.hypot(x, y) / m0;
  return {
    hm0: 4 * Math.sqrt(m0), m0, tp: 1 / peak.f, te: mm1 / m0, tm01: m0 / m1,
    dir: (Math.atan2(y, x) / RAD + 360) % 360, spread: Math.sqrt(Math.max(0, 2 * (1 - R))) / RAD, peakDir: peak.a1,
    steepness: (4 * Math.sqrt(m0)) / (9.81 * (1 / peak.f) ** 2 / (2 * Math.PI)), fLo: bands[0].f, fHi: bands[bands.length - 1].f,
  };
}

/**
 * Partition one spectrum into wave systems (watershed on the frequency spectrum, then a directional
 * split where one frequency segment holds two clearly different directions). Parameters are
 * documented, not tuned: peaks ≥ 5 % of the largest (smoothed) density; neighbouring peaks with a
 * shallow trough (> 75 % of the smaller peak) and directions within 45° are one system; a segment is
 * split by direction when its two parts differ by > 50° and each holds ≥ 15 % of its energy;
 * systems below Hm0 0.05 m are merged into the adjacent system.
 * → { total, partitions: [stats + { fRange }] } sorted by energy, largest first.
 */
export function partitionSpectrum(bands, o = {}) {
  const P = { peakFrac: 0.05, troughFrac: 0.75, mergeDirDeg: 45, splitDirDeg: 50, splitMinShare: 0.15, minHm0: 0.05, ...o };
  const n = bands.length, E = bands.map(b => b.e);
  const S = E.map((_, i) => { const a = E[Math.max(0, i - 1)], c = E[Math.min(n - 1, i + 1)]; return (a + E[i] + c) / 3; });
  const smax = Math.max(...S);
  if (!(smax > 0)) return { total: null, partitions: [] };
  const peaks = [];
  for (let i = 0; i < n; i++) if (S[i] >= P.peakFrac * smax && (i === 0 || S[i] >= S[i - 1]) && (i === n - 1 || S[i] > S[i + 1])) peaks.push(i);
  // segments between troughs
  let segs = [];
  let start = 0;
  for (let k = 0; k < peaks.length - 1; k++) {
    let tmin = peaks[k] + 1;
    for (let i = peaks[k] + 1; i < peaks[k + 1]; i++) if (S[i] < S[tmin]) tmin = i;
    segs.push({ a: start, b: tmin - 1, peak: peaks[k], trough: S[tmin] });
    start = tmin;
  }
  segs.push({ a: start, b: n - 1, peak: peaks[peaks.length - 1] ?? 0, trough: null });
  const dirOf = (a, b) => bandStats(bands.slice(a, b + 1))?.dir;
  // merge weakly separated neighbours that also share a direction
  for (let k = 0; k < segs.length - 1;) {
    const A = segs[k], B = segs[k + 1];
    const shallow = A.trough != null && A.trough > P.troughFrac * Math.min(S[A.peak], S[B.peak]);
    const da = dirOf(A.a, A.b), db = dirOf(B.a, B.b);
    if (shallow && da != null && db != null && angd(da, db) <= P.mergeDirDeg) { segs.splice(k, 2, { a: A.a, b: B.b, peak: S[A.peak] >= S[B.peak] ? A.peak : B.peak, trough: B.trough }); }
    else k++;
  }
  // directional split (one level)
  const out = [];
  for (const sg of segs) {
    const tot = bandStats(bands.slice(sg.a, sg.b + 1));
    let best = null;
    if (tot) for (let k = sg.a; k < sg.b; k++) {
      const L = bandStats(bands.slice(sg.a, k + 1)), R = bandStats(bands.slice(k + 1, sg.b + 1));
      if (!L || !R || L.m0 < P.splitMinShare * tot.m0 || R.m0 < P.splitMinShare * tot.m0) continue;
      const d = angd(L.dir, R.dir);
      if (d > P.splitDirDeg && (!best || d > best.d)) best = { k, d };
    }
    if (best) { out.push([sg.a, best.k]); out.push([best.k + 1, sg.b]); } else out.push([sg.a, sg.b]);
  }
  // merge tiny systems into a neighbour (the one closer in direction)
  let parts = out.map(([a, b]) => ({ a, b, s: bandStats(bands.slice(a, b + 1)) })).filter(p => p.s);
  for (let changed = true; changed && parts.length > 1;) {
    changed = false;
    const i = parts.findIndex(p => p.s.hm0 < P.minHm0);
    if (i < 0) break;
    const L = parts[i - 1], R = parts[i + 1], p = parts[i];
    const j = !L ? i + 1 : !R ? i - 1 : angd(L.s.dir, p.s.dir) <= angd(R.s.dir, p.s.dir) ? i - 1 : i + 1;
    const a = Math.min(parts[j].a, p.a), b = Math.max(parts[j].b, p.b);
    parts.splice(Math.min(i, j), 2, { a, b, s: bandStats(bands.slice(a, b + 1)) });
    changed = true;
  }
  const r = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
  const pub = s => ({ hm0: r(s.hm0), tp: r(s.tp, 1), te: r(s.te, 1), tm01: r(s.tm01, 1), dir: Math.round(s.dir), spread: Math.round(s.spread), steepness: r(s.steepness, 4), energyShare: null });
  const total = bandStats(bands);
  return {
    total: pub(total),
    // longShare: fraction of the system's energy at periods ≥ 8 s. A 1-D system can hold both a
    // long-period swell and a shorter, older sea from a nearby direction (validated against a 2-D
    // MEM partition, Nov 25–29 2026); this keeps that composition visible instead of one label.
    partitions: parts.map(p => { const sl = bands.slice(p.a, p.b + 1), m0 = sl.reduce((a, b) => a + b.e * b.df, 0), lo = sl.filter(b => b.f <= 0.125 + 1e-9).reduce((a, b) => a + b.e * b.df, 0); return { ...pub(p.s), energyShare: r(p.s.m0 / total.m0, 3), longShare: m0 > 0 ? r(lo / m0, 3) : null, periodRange: [r(1 / bands[p.b].f, 1), r(1 / bands[p.a].f, 1)] }; }).sort((x, y) => y.energyShare - x.energyShare),
  };
}

// NDBC realtime2 files hold 45 days, newest first; only the head is needed. A byte Range keeps a
// spectra request to ~5 × 50 KB instead of ~5 × 1 MB (realtime2 answers 206; a 200 with the whole
// file is handled too). A 206 can end mid-line: the partial last line is dropped, never parsed.
const UA = { 'User-Agent': 'PirateView (skim conditions app)' };
export async function fetchHead(url, maxBytes, timeoutMs = 7000, fetchImpl = fetch) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { signal: ctl.signal, headers: maxBytes ? { ...UA, Range: `bytes=0-${maxBytes - 1}` } : UA });
    if (!r.ok) throw new Error(`NDBC ${r.status}`);              // 206 is ok
    const text = await r.text();
    return r.status === 206 && !text.endsWith('\n') ? text.slice(0, text.lastIndexOf('\n') + 1) : text;
  } finally { clearTimeout(timer); }
}
/** Water temperature rows of the last `hours` hours, oldest first: [[tMs, °C]] (missing values left out). */
export function parseWtmp(text, now = Date.now(), hours = 72) {
  const out = [];
  for (const l of String(text).split('\n')) {
    if (!l || l.startsWith('#')) continue;
    const f = l.trim().split(/\s+/);
    const t = Date.UTC(+f[0], +f[1] - 1, +f[2], +f[3], +f[4]), v = f[14];
    if (!Number.isFinite(t) || t < now - hours * 3600e3 || t > now + 3600e3 || v === 'MM' || !Number.isFinite(parseFloat(v))) continue;
    out.push([t, parseFloat(v)]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}
const r4 = x => (Number.isFinite(x) ? +x.toPrecision(4) : null);
/** One spectrum record → the compact detail payload (bands rounded to the files' own precision). */
export function detailRecord(rec) {
  return { t: new Date(rec.t).toISOString(), sepFreq: rec.sepFreq,
    bands: rec.bands.map(b => ({ f: +b.f.toFixed(4), df: +b.df.toFixed(4), e: r4(b.e), a1: b.a1, a2: b.a2, r1: b.r1, r2: b.r2 })), ...partitionSpectrum(rec.bands) };
}

const specBytes = hours => 1200 + (2 * hours + 4) * 1000;     // ≤ 1 kB per record, half-hourly worst case
const txtBytes = days => (days ? 400 + days * 48 * 100 : 16000);

export default async function handler(req, res) {
  const station = String((req.query && req.query.station) || '44084');
  if (!ALLOWED.has(station)) return res.status(400).json({ error: 'unknown station' });
  try {
    if (req.query && req.query.spectra) {
      const hours = Math.min(48, Math.max(1, parseInt(req.query.spectra, 10) || 24));
      const texts = Object.fromEntries(await Promise.all(SPEC_FILES.map(async ext => [ext, await fetchHead(`https://www.ndbc.noaa.gov/data/realtime2/${station}.${ext}`, specBytes(hours))])));
      const recs = spectraFromFiles(texts, hours).map(s => ({ t: new Date(s.t).toISOString(), sepFreq: s.sepFreq, ...partitionSpectrum(s.bands) }));
      if (!recs.length) throw new Error('no spectra');
      res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=3600');
      return res.status(200).json({ station, method: 'watershed + directional split on NDBC directional spectra (api/buoy.js)', units: { hm0: 'm', tp: 's', te: 's (m-1/m0)', dir: 'deg true, from', spread: 'deg', longShare: 'fraction of energy at periods ≥ 8 s' }, records: recs });
    }
    if (req.query && req.query.detail) {
      const [texts, txt] = await Promise.all([
        Promise.all(SPEC_FILES.map(async ext => [ext, await fetchHead(`https://www.ndbc.noaa.gov/data/realtime2/${station}.${ext}`, specBytes(2))])).then(Object.fromEntries),
        fetchHead(`https://www.ndbc.noaa.gov/data/realtime2/${station}.txt`, txtBytes(3)).catch(() => ''),
      ]);
      const rec = spectraFromFiles(texts, 1)[0];
      if (!rec) throw new Error('no spectra');
      res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=3600');
      return res.status(200).json({ station, ...detailRecord(rec), wtmp: parseWtmp(txt), units: { f: 'Hz', e: 'm²/Hz', a1: 'deg true, from', r1: 'normalized moment', wtmp: '[ms, °C]' } });
    }
    const days = Math.min(14, Math.max(1, parseInt((req.query && req.query.history) || '0', 10) || 0));
    const text = await fetchHead(`https://www.ndbc.noaa.gov/data/realtime2/${station}.txt`, txtBytes(req.query && req.query.history ? days : 0));
    if (req.query && req.query.history) {
      res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=3600');
      return res.status(200).json({ station, days, ...parseHistory(text, Date.now(), days) });
    }
    const data = { station, ...parseRealtime(text) };
    res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=1800');
    return res.status(200).json(data);
  } catch {
    res.setHeader('Cache-Control', 'public, s-maxage=60');
    return res.status(502).json({ error: 'buoy unavailable' });
  }
}
