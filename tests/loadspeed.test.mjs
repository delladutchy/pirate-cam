// Loading speed (browser-only behaviour) must never change what the app forecasts.
//  1. progressive loading: a beach drawn early with live observations still pending ends with exactly the
//     same forecast as waiting for everything (checked against an archived hour, every rated beach)
//  2. without enableResilience() (server-side archive, replay tools) the cache behaves exactly as before
//  3. with it: stale-while-revalidate for forecast products, and the last good copy during an outage
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';

const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };

test('progressive load ends with the identical forecast to waiting for everything, every beach (archived 2026-11-30T23 inputs)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-load-')), d = join(dir, 'v1', 'hourly', '2026', '11', '30'); mkdirSync(d, { recursive: true });
  for (const h of ['22', '23']) copyFileSync(new URL(`./fixtures/archive/2026-11-30T${h}.ndjson.gz`, import.meta.url), join(d, `2026-11-30T${h}.ndjson.gz`));
  const { inputsFor } = await import('../archive/tools/bundles.mjs');
  const { withFrozenClock, forecastHours, canonical } = await import('../api/_archive/core.js');
  const { inputs, header } = inputsFor(dir, '2026-11-30T23');
  const now = Date.parse(header.collectedAt);
  const native = globalThis.fetch;
  // live CO-OPS observations arrive late; everything else at once
  globalThis.fetch = async u => {
    const r = inputs.get(String(u));
    if (/tidesandcurrents.*date=latest/.test(String(u))) await new Promise(res => setTimeout(res, 40));
    return r ? new Response([204, 304].includes(r.status) ? null : r.body, { status: r.status, headers: { 'content-type': r.type || 'application/json' } })
      : new Response('{"error":"not recorded"}', { status: 404 });
  };
  try {
    await withFrozenClock(now, async () => {
      const { spots } = await import('../js/config/spots.js');
      const { loadSpotData } = await import('../js/data/load.js');
      const { buildConditions } = await import('../js/engine/conditions.js');
      const { clearMemoryCache } = await import('../js/data/http.js');
      let checked = 0;
      for (const spot of spots.filter(s => s.sources?.nwps)) {
        clearMemoryCache(); store.clear();
        const partials = [];
        const data = await loadSpotData(spot, { afterMs: 5, onPartial: p => partials.push(p) });
        assert.equal(partials.length, 1, `${spot.id}: drawn early once`);
        assert.ok(partials[0].pending.includes('wind'), `${spot.id}: observed wind was pending`);
        assert.equal(partials[0].status.wind, null, 'pending is not reported as unavailable');
        clearMemoryCache(); store.clear();
        const plain = await loadSpotData(spot);   // exactly what the server-side archive does
        const a = canonical(forecastHours(buildConditions(spot, data, new Date(now)), now)), b = canonical(forecastHours(buildConditions(spot, plain, new Date(now)), now));
        assert.ok(a.length > 1000);
        assert.equal(a, b, `${spot.id}: final forecast identical with and without early drawing`);
        checked++;
      }
      assert.ok(checked >= 4);
    });
  } finally { globalThis.fetch = native; }
});

test('without enableResilience the cache behaves exactly as before (swr/fallback ignored)', async () => {
  const { getJSON, clearMemoryCache } = await import('../js/data/http.js');
  clearMemoryCache(); store.clear();
  store.set('pv:c:https://x/a', JSON.stringify({ at: Date.now() - 3600e3, data: { old: 1 } }));
  const native = globalThis.fetch; let n = 0;
  globalThis.fetch = async () => { n++; throw new Error('offline'); };
  try { await assert.rejects(getJSON('https://x/a', { ttlMs: 60e3, swrMs: 864e5, fallbackMs: 864e5 })); assert.equal(n, 1); }
  finally { globalThis.fetch = native; }
});

test('with enableResilience: stale copy at once + background refresh; last good copy in an outage', async () => {
  const { getJSON, clearMemoryCache, enableResilience, refreshes, degraded } = await import('../js/data/http.js');
  clearMemoryCache(); store.clear(); enableResilience(true);
  const native = globalThis.fetch;
  try {
    store.set('pv:c:https://x/grid', JSON.stringify({ at: Date.now() - 3600e3, data: { v: 'old' } }));
    globalThis.fetch = async () => new Response(JSON.stringify({ v: 'new' }), { status: 200 });
    assert.deepEqual(await getJSON('https://x/grid', { ttlMs: 60e3, swrMs: 6 * 3600e3 }), { v: 'old' }, 'stale copy returned at once');
    assert.equal(refreshes().length, 1); await Promise.allSettled(refreshes());
    assert.deepEqual(await getJSON('https://x/grid', { ttlMs: 60e3, swrMs: 6 * 3600e3 }), { v: 'new' }, 'refreshed copy afterwards');
    // too old for swr → normal fetch; it fails → last good copy within fallbackMs, flagged as degraded
    store.set('pv:c:https://x/tide', JSON.stringify({ at: Date.now() - 10 * 3600e3, data: { v: 'kept' } }));
    globalThis.fetch = async () => new Response('504', { status: 504 });
    assert.deepEqual(await getJSON('https://x/tide', { ttlMs: 60e3, swrMs: 3600e3, fallbackMs: 864e5 }), { v: 'kept' });
    assert.ok(degraded().has('https://x/tide'));
    // a daily-changing URL falls back to the previous day's copy of the same product
    globalThis.fetch = async () => new Response(JSON.stringify({ day: 1 }), { status: 200 });
    await getJSON('https://x/pred?begin=1', { ttlMs: 60e3, fallbackMs: 7 * 864e5, fallbackKey: 'pred:1' });
    globalThis.fetch = async () => { throw new Error('offline'); };
    assert.deepEqual(await getJSON('https://x/pred?begin=2', { ttlMs: 60e3, fallbackMs: 7 * 864e5, fallbackKey: 'pred:1' }), { day: 1 });
    // live observations carry no swr/fallback: an outage stays an outage
    await assert.rejects(getJSON('https://x/obs', { ttlMs: 60e3 }));
  } finally { globalThis.fetch = native; enableResilience(false); }
});
