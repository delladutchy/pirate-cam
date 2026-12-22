// Radar in the Weather card's rain outlook: one still picture of the latest NOAA radar scan, centred on
// the beach being viewed, with the scan's own time, and an optional replay of the last hour of scans.
//
// Same source as the ocean map's Radar mode (js/map/radar.js): the NOAA/NWS MRMS base-reflectivity
// mosaic published by NOAA nowCOAST, at the exact scan times its WMS lists. It is OBSERVED radar only:
// nothing here extrapolates where rain is heading or when it arrives.
//
// Light by design — this module is imported only when the rain outlook is first opened, and nothing is
// requested before that. Opening costs the ~10 KB scan list, one radar image the size of the box
// (typically 5–40 KB), the Natural Earth coastline the map also uses (drawn here as land and water, so
// the picture is never blank while tiles load) and a few faint USGS topo tiles for place names. The last
// hour (~15 scans) is fetched only when Play is pressed, one scan at a time.
import { listUrl, parseList, pickFrames, frameUrl, isEmptyImage, playStep } from '../map/radar.js';
import { TOPO } from '../map/provider.js';
import { esc, time } from './format.js';

const R = 6378137, MIN = 60e3, LIST_TTL = 2 * MIN, POLL = 4 * MIN, HISTORY = 60 * MIN, MAX_PX = 900;
// Two areas, both centred on the beach (ground width at the Delaware coast, for a phone-wide box):
export const ZOOMS = { near: 8.3, region: 7 };   // ≈ 85 mi and ≈ 200 mi across
const LAND = { water: '#08111d', land: '#172a40', edge: 'rgba(150,180,210,.36)' };

/** Web-Mercator metres of a lat/lon. */
export function project(lat, lon) {
  const k = Math.PI / 180;
  return [R * lon * k, R * Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, lat)) * k / 2))];
}
/** The view of a w×h box centred on (lat, lon) at zoom z: the Mercator box (for the radar image),
 *  metres per pixel, and the ground scale. */
export function viewFor(lat, lon, z, w, h) {
  const res = (2 * Math.PI * R) / (256 * 2 ** z), [cx, cy] = project(lat, lon);
  return { z, w, h, res, cx, cy, lat, lon, groundRes: res * Math.cos(lat * Math.PI / 180),
    bbox: [cx - (w / 2) * res, cy - (h / 2) * res, cx + (w / 2) * res, cy + (h / 2) * res] };
}
/** A round scale-bar length in miles that fits in about a quarter of the box. */
export function scaleBar(v) {
  const miPx = 1609.344 / v.groundRes, max = v.w * 0.3;
  const mi = [100, 50, 25, 20, 10, 5, 2, 1].find(m => m * miPx <= max) || 1;
  return { mi, px: Math.round(mi * miPx) };
}
const agoText = (t, now) => { const m = Math.max(0, Math.round((now - t) / MIN)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };

const PLAY = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 2.2v7.6L9.8 6z"/></svg>';
const PAUSE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 2.2h2.2v7.6H3zM6.8 2.2H9v7.6H6.8z"/></svg>';

export function createRainRadar({
  fetchText = u => fetch(u).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); }),
  fetchJSON = u => fetch(u).then(r => (r.ok ? r.json() : null)),
  fetchBlob = u => fetch(u, { mode: 'cors' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); }),
  now = () => Date.now(),
  reduced = () => matchMedia?.('(prefers-reduced-motion: reduce)').matches,
} = {}) {
  const el = document.createElement('div');
  el.className = 'wr';
  el.innerHTML = `<div class="wr-box" role="img" aria-label="Radar map">`
    + `<canvas class="wr-base" aria-hidden="true"></canvas><div class="wr-tiles" aria-hidden="true"></div><img class="wr-img" alt="" aria-hidden="true">`
    + `<span class="wr-pin" aria-hidden="true"><i></i><b></b></span>`
    + `<span class="wr-time"><b>Radar</b> <span class="wr-tt">Loading…</span></span>`
    + `<span class="wr-scale" aria-hidden="true"><i></i><b></b></span><span class="wr-cr" aria-hidden="true">NOAA MRMS</span>`
    + `<span class="wr-dry" aria-live="polite"></span><span class="wr-prog" aria-hidden="true"><i></i></span></div>`
    + `<div class="wr-ctl"><button type="button" class="wr-play" aria-pressed="false" disabled>${PLAY}<span>Last hour</span></button>`
    + `<div class="seg wr-zoom" role="group" aria-label="Radar area"><button type="button" data-z="near" aria-pressed="true">Nearby</button><button type="button" data-z="region" aria-pressed="false">Region</button></div></div>`
    + `<p class="wr-leg"><span class="wr-grad" aria-hidden="true"></span><span>Light → heavy</span><span class="wr-ob">Observed radar · not a forecast</span></p>`;
  const $ = s => el.querySelector(s);
  const box = $('.wr-box'), canvas = $('.wr-base'), tiles = $('.wr-tiles'), img = $('.wr-img'), tt = $('.wr-tt'), dry = $('.wr-dry'), playBtn = $('.wr-play'), prog = $('.wr-prog i');

  let spot = null, zoom = 'near', view = null, viewKey = '', open = false, gen = 0;
  let scans = null, listAt = 0, frames = [], idx = -1, playing = false, timer = 0, poll = 0;
  let cache = new Map();          // frame URL → Promise<{ src: blob URL, empty }>
  let coast = null, coastP = null;
  const status = { state: 'idle', t: null, empty: null };

  // ---------- base map: land + water from the coastline, faint USGS topo on top for names ----------
  function drawBase() {
    const v = view, dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(v.w * dpr); canvas.height = Math.round(v.h * dpr);
    const x = canvas.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.fillStyle = LAND.water; x.fillRect(0, 0, v.w, v.h);
    if (!coast?.polygons) return;
    const [x0, , , y1] = v.bbox, px = (lon, lat) => { const [mx, my] = project(lat, lon); return [(mx - x0) / v.res, (y1 - my) / v.res]; };
    const p = new Path2D();
    for (const poly of coast.polygons) for (const ring of poly) {
      ring.forEach(([lon, lat], k) => { const [a, b] = px(lon, lat); k ? p.lineTo(a, b) : p.moveTo(a, b); });
      p.closePath();
    }
    x.fillStyle = LAND.land; x.fill(p, 'evenodd');
    x.strokeStyle = LAND.edge; x.lineWidth = 1; x.stroke(p);
  }
  function drawTiles() {
    const v = view, zt = Math.max(0, Math.min(16, Math.round(v.z))), k = 2 ** (v.z - zt), size = 256 * k;
    const world = 2 * Math.PI * R, ox = (v.bbox[0] + world / 2) / v.res, oy = (world / 2 - v.bbox[3]) / v.res; // box's top-left in zoom-z pixels
    const html = [];
    for (let ty = Math.floor(oy / size); ty * size < oy + v.h; ty++) for (let tx = Math.floor(ox / size); tx * size < ox + v.w; tx++) {
      const url = TOPO.url.replace('{z}', zt).replace('{y}', ty).replace('{x}', tx);
      html.push(`<img src="${url}" alt="" decoding="async" draggable="false" style="left:${Math.round(tx * size - ox)}px;top:${Math.round(ty * size - oy)}px;width:${Math.ceil(size)}px;height:${Math.ceil(size)}px">`);
    }
    tiles.innerHTML = html.join('');
  }
  function drawFrame() {
    const v = view, s = scaleBar(v);
    $('.wr-pin b').textContent = spot.name || '';
    $('.wr-scale i').style.width = s.px + 'px';
    $('.wr-scale b').textContent = `${s.mi} mi`;
  }

  // ---------- radar ----------
  async function loadList(force = false) {
    if (!force && scans && now() - listAt < LIST_TTL) return scans;
    const next = parseList(await fetchText(listUrl()));
    if (!next.length) throw new Error('no radar scans');
    scans = next; listAt = now();
    return scans;
  }
  function image(frame) {
    const v = view, k = Math.min(1, MAX_PX / Math.max(v.w, v.h));
    const url = frameUrl(frame.id, v.bbox, Math.max(64, Math.round(v.w * k)), Math.max(64, Math.round(v.h * k)));
    if (!cache.has(url)) {
      const p = (async () => {
        const blob = await fetchBlob(url);
        if (!/^image\//.test(blob.type)) throw new Error('not an image');   // WMS errors arrive as XML
        let empty = null;
        try { const bmp = await createImageBitmap(blob); empty = isEmptyImage(bmp); bmp.close?.(); } catch { /* unreadable: no dry check */ }
        return { src: URL.createObjectURL(blob), empty };
      })();
      p.catch(() => cache.delete(url));
      cache.set(url, p);
    }
    return cache.get(url);
  }
  function dropCache() { for (const p of cache.values()) p.then(r => { if (r.src !== img.src) URL.revokeObjectURL(r.src); }, () => {}); cache = new Map(); }

  function label(i) {
    const f = frames[i], latest = i === frames.length - 1;
    status.t = f.t;
    tt.innerHTML = `${esc(time(f.t))} <span class="wr-ago">· ${esc(agoText(+f.t, now()))}</span>`;
    box.classList.toggle('wr-old', !latest);
    prog.style.width = frames.length > 1 ? `${Math.round((i / (frames.length - 1)) * 100)}%` : '0';
  }
  function setDry(empty) {
    status.empty = empty;
    dry.textContent = empty === true ? 'No rain on radar in this area' : '';
    box.setAttribute('aria-label', `Radar map centred on ${spot.fullName || spot.name}${status.t ? `, scan at ${time(status.t)}` : ''}.${empty === true ? ' No rain showing in this area.' : ''}`);
  }
  async function showFrame(i, my) {
    const rec = await image(frames[i]);
    if (my !== gen) return false;
    img.src = rec.src; img.classList.add('on'); idx = i;
    label(i); setDry(rec.empty);
    return true;
  }
  /** The latest scan for the current view (falling back to the next newest if one won't render). */
  async function latest({ force = false } = {}) {
    const my = ++gen;
    stopPlay();
    set('loading');
    try {
      await loadList(force);
      if (my !== gen) return;
      frames = pickFrames(scans, { spanMs: HISTORY });
      for (let i = frames.length - 1; i >= Math.max(0, frames.length - 4); i--) {
        try { if (await showFrame(i, my)) set('ready'); return; } catch { /* that scan failed: try the one before */ }
      }
      throw new Error('radar images failed');
    } catch {
      if (my !== gen) return;
      img.classList.remove('on'); frames = []; idx = -1;
      tt.textContent = 'unavailable right now'; setDry(null); set('error');
    }
  }
  function set(state) {
    status.state = state;
    el.dataset.state = state;
    if (state === 'loading') { tt.textContent = 'Loading…'; dry.textContent = ''; }
    playBtn.disabled = state !== 'ready' || frames.length < 2;
  }

  // ---------- last hour ----------
  // any stop — Pause, the end of the hour, a new beach or area, closing — leaves the button and bar at rest
  function stopPlay() {
    clearTimeout(timer); timer = 0;
    if (!playing) return;
    playing = false; el.classList.remove('wr-playing');
    playBtn.setAttribute('aria-pressed', 'false'); playBtn.innerHTML = `${PLAY}<span>Last hour</span>`;
  }
  function play() {
    if (status.state !== 'ready' || playing || frames.length < 2) return;
    const my = gen;
    playing = true; el.classList.add('wr-playing');
    playBtn.setAttribute('aria-pressed', 'true'); playBtn.innerHTML = `${PAUSE}<span>Pause</span>`;
    let i = idx >= frames.length - 1 ? -1 : idx;
    const step = Math.max(350, playStep(frames.length, reduced()));
    const tick = async () => {
      if (!playing || my !== gen) return;
      i += 1;
      for (let k = i + 1; k <= Math.min(frames.length - 1, i + 3); k++) image(frames[k]).catch(() => {}); // a few ahead
      // each scan waits for its own picture; one that fails is skipped, never faked
      let ok = false;
      try { ok = await showFrame(i, my); } catch { ok = true; }
      if (!ok || !playing) return;
      if (i >= frames.length - 1) { stopPlay(); return; }   // ends on the latest scan
      timer = setTimeout(tick, step);
    };
    timer = setTimeout(tick, 60);
  }

  // ---------- layout ----------
  function measure() {
    const w = Math.round(box.clientWidth), h = Math.round(box.clientHeight);
    return w > 0 && h > 0 ? [w, h] : null;
  }
  /** Re-centre for the beach / area / box size; nothing is re-fetched when none of them changed. */
  function layout({ refresh = false } = {}) {
    if (!open || !spot) return;
    const m = measure();
    if (!m) return;
    const key = `${spot.id}|${zoom}|${m[0]}x${m[1]}`;
    if (key === viewKey) { if (refresh) latest(); return; }   // re-opened on the same view: just check for a newer scan
    viewKey = key;
    view = viewFor(spot.lat, spot.lon, ZOOMS[zoom], m[0], m[1]);
    img.classList.remove('on'); dropCache();
    drawBase(); drawTiles(); drawFrame();
    if (!coast) (coastP ||= fetchJSON('/data/coast-midatlantic.json').catch(() => null)).then(c => { coast = c; if (view) drawBase(); });
    latest();
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => layout()) : null;

  el.addEventListener('click', e => {
    if (e.target.closest('.wr-play')) { if (playing) stopPlay(); else play(); return; }
    const z = e.target.closest('[data-z]');
    if (z && z.dataset.z !== zoom) {
      zoom = z.dataset.z;
      for (const b of el.querySelectorAll('[data-z]')) b.setAttribute('aria-pressed', String(b.dataset.z === zoom));
      layout();
    }
  });
  // while open on the latest scan, look for a newer one every ~4 min (one ~10 KB request)
  const tickPoll = () => {
    if (!open || playing || status.state !== 'ready' || idx !== frames.length - 1 || document.hidden || !el.isConnected) return;
    const had = frames.at(-1)?.id;
    loadList(true).then(s => { if (s[0]?.id !== had && open && !playing) latest(); }, () => {});
  };

  return {
    el,
    /** Show radar for this beach (call again on a beach switch or repaint: no-op when unchanged). */
    show(s) {
      if (!s) return;
      const changed = spot?.id !== s.id;
      spot = s;
      if (changed) stopPlay();
      if (!open) { open = true; ro?.observe(box); clearInterval(poll); poll = setInterval(tickPoll, POLL); layout({ refresh: true }); }
      else layout();
    },
    hide() {
      if (!open) return;
      open = false; gen++; stopPlay();
      ro?.unobserve(box); clearInterval(poll);
    },
    get status() { return { ...status, zoom, frames: frames.length, idx, playing, view: view && { z: view.z, w: view.w, h: view.h, bbox: view.bbox } }; },
  };
}
