// fetch with timeout + small TTL cache (memory, then localStorage so a reload or
// a second tab doesn't refetch). A failed request never throws past the caller's
// Promise — callers decide what "unavailable" looks like.

const mem = new Map();
const LS_PREFIX = 'pv:c:';

// `version` stamps a cached entry with the shape of its data: when a transform changes what it
// keeps (e.g. new forecast fields), bumping the version makes older copies count as a miss, so a
// deploy can never show data that is missing the new fields.
function readCache(key, ttlMs, version) {
  const hit = mem.get(key);
  if (hit && hit.v === version && Date.now() - hit.at < ttlMs) return hit.data;
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    if (raw) {
      const { at, data, v = null } = JSON.parse(raw);
      if (v === version && Date.now() - at < ttlMs) { mem.set(key, { at, data, v }); return data; }
    }
  } catch { /* storage unavailable */ }
  return undefined;
}

function writeCache(key, data, persist, version) {
  const entry = { at: Date.now(), data, v: version };
  mem.set(key, entry);
  if (!persist) return;
  try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(entry)); } catch { /* quota / private mode */ }
}

/** inflight de-duplication so several spots sharing a station fetch it once */
const inflight = new Map();

// ---- browser-only resilience (opt-in: the app calls enableResilience(); the server-side archive and
// the replay tools never do, so what they fetch and record is unchanged) ----
//  • swrMs: a cached copy that has expired but is younger than swrMs is returned at once and refreshed
//    in the background (forecast products only — never live observations). refreshes() lists the
//    refreshes in flight so the app can redraw when they land.
//  • fallbackMs: if the request fails or times out, the last good copy (younger than fallbackMs) is used
//    instead, and the URL is listed in degraded() so the page can say it is showing an earlier copy.
//    `fallbackKey` lets a request whose URL changes daily (tide predictions start "yesterday") fall
//    back to the previous day's copy of the same product.
let resilient = false;
export function enableResilience(on = true) { resilient = on; }
const refreshing = new Map(), degradedSet = new Set();
export const refreshes = () => [...refreshing.values()];
export const degraded = () => new Set(degradedSet);
const FB = 'pv:fb:';
function readAny(key, version) {   // the stored copy regardless of age: { at, data } or undefined
  const m = mem.get(key); if (m && m.v === version) return m;
  try { const raw = localStorage.getItem(LS_PREFIX + key); if (raw) { const e = JSON.parse(raw); if ((e.v ?? null) === version) return e; } } catch {}
  return undefined;
}
function readFallback(fbKey, version, maxAge) {
  try { const raw = localStorage.getItem(FB + fbKey); if (!raw) return undefined; const e = JSON.parse(raw); if ((e.v ?? null) === version && Date.now() - e.at < maxAge) return e.data; } catch {}
  return undefined;
}

/** Forget the in-memory copies (server-side archive runs: every hour must fetch, and record, fresh inputs). */
export function clearMemoryCache() { mem.clear(); inflight.clear(); }

export async function getJSON(url, opts = {}) {
  const { ttlMs = 10 * 60e3, version = null, swrMs = 0, fallbackMs = 0, fallbackKey = null } = opts;
  const key = url;
  const cached = readCache(key, ttlMs, version);
  if (cached !== undefined) return cached;
  if (!resilient || (!swrMs && !fallbackMs)) return fetchJSON(url, opts);
  if (swrMs) {
    const old = readAny(key, version);
    if (old && Date.now() - old.at < swrMs) {   // stale-while-revalidate
      if (!refreshing.has(key)) {
        const r = fetchJSON(url, opts).then(() => { degradedSet.delete(key); }, () => { if (fallbackMs) degradedSet.add(key); }).finally(() => refreshing.delete(key));
        refreshing.set(key, r);
      }
      return old.data;
    }
  }
  try { const d = await fetchJSON(url, opts); degradedSet.delete(key); return d; }
  catch (e) {
    if (fallbackMs) {
      const fb = (fallbackKey && readFallback(fallbackKey, version, fallbackMs)) ?? (() => { const o = readAny(key, version); return o && Date.now() - o.at < fallbackMs ? o.data : undefined; })();
      if (fb !== undefined) { degradedSet.add(key); return fb; }
    }
    throw e;
  }
}

async function fetchJSON(url, { timeoutMs = 9000, persist = true, transform, version = null, fallbackKey = null } = {}) {
  const key = url;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json, application/geo+json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json && json.error) throw new Error('source error');
      const data = transform ? transform(json) : json;
      writeCache(key, data, persist, version);
      if (resilient && fallbackKey && persist) try { localStorage.setItem(FB + fallbackKey, JSON.stringify({ at: Date.now(), data, v: version })); } catch {}
      return data;
    } finally {
      clearTimeout(timer);
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}
