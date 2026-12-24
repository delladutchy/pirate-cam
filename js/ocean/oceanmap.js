// OCEAN MAP — the Map section. On the page it is a compact PREVIEW below Ocean Metrics: the map around
// the selected beach (still — no animation, no gestures, so a swipe over it scrolls the page), the layer
// and time it shows and the value off the beach. Tapping it opens the FULL map over the page (a sheet,
// ui/sheet.js), centred on the beach: Waves · Wind · Radar (period and sea temperature under More), the
// time it shows, a legend with units, the value at the beach, and taps anywhere for the value there.
// The same map element moves between the two, so opening is instant once the preview has loaded.
// One engine for every variable:
//   basemap (Satellite by default | Map, Dark | Light) + scalar colour field + directional motion
//   + Pirate View spots + optional buoy observations + point inspector, with two small panels:
//   Forecast (time, timeline, previous / play / next — collapsible) and Info (layer, legend,
//   source and model run or observation time).
// Loading never competes with the camera or the first screen: nothing (Leaflet, tiles, model data) is
// fetched until the preview is about to scroll into view and the camera is past connecting, or the map
// is opened.
// Data arrive as normalized frames (sources.js); the UI never depends on which model made them.
// Radar is NOAA/NWS MRMS (via NOAA nowCOAST) through the radar module — OBSERVED, past → now, it never
// follows a forecast time.
//
// Holds no app state: the app passes spots, results, the selected spot and the PirateCast time.
// A PirateCast selection moves the map to the nearest model frame (as the wind map did). Map
// scrubbing stays local for now (see SHARED TIME below) and is reported through `onTime`.

import { createField } from './field.js';
import { createBase } from './base.js';
import { createFlow } from './flow.js';
import { createTimeline, chipLabel, clockET, dayKey } from './timeline.js';
import { freshness, delayedLabel, UNAVAILABLE, ageText } from './freshness.js';
import { SCALES, cssColor } from './scales.js';
import { createSources, frameList, nearestFrame, sampleField, sampleDir, nearestFilled, SOURCES } from './sources.js';
import { BASE, DETAIL, TOPO } from '../map/provider.js';
import { mapMarkers, breaksBounds, BREAK_PAD } from '../map/model.js';
import { mapOptions, setupGestures, isCoarse } from '../map/gestures.js';
import { createRadar } from '../map/radar.js';
import { createSheet } from '../ui/sheet.js';
import { reducedMotion } from '../ui/motion.js';
import { prefs } from '../prefs.js';
import { compass, esc, MOON } from '../ui/format.js';

// Default framing: Cape May / Delaware Bay → Delaware beaches → Ocean City → Assateague, with
// enough Atlantic to the east to see swell coming in.
export const HOME = [[37.82, -75.72], [39.05, -73.72]];

export const BUOYS = [
  { id: '44084', name: 'Bethany Beach, DE', lat: 38.537, lon: -75.044 },
  { id: '44009', name: 'Delaware Bay, 26 NM SE of Cape May', lat: 38.46, lon: -74.692 },
  { id: '44091', name: 'Barnegat, NJ', lat: 39.772, lon: -73.769 },
  { id: '44099', name: 'Cape Henry, VA', lat: 36.915, lon: -75.722 },
];

const LAYERS = {
  waves: { label: 'Waves', scale: SCALES.waves, kind: 'wave', field: 'height', water: true },
  period: { label: 'Period', scale: SCALES.period, kind: 'wave', field: 'period', water: true },
  wind: { label: 'Wind', scale: SCALES.wind, kind: 'wind', field: 'speed', water: false },
  radar: { label: 'Radar', scale: SCALES.radar, kind: 'radar' },
  sst: { label: 'Sea temp', scale: SCALES.sst, kind: 'sst', field: 'temp', water: true },
};
const MAIN = ['waves', 'wind', 'radar'];   // the three choices on the map; the others are under More
const MORE = ['period', 'sst'];
const READ = { waves: 'Waves', period: 'Wave period', wind: 'Wind', radar: 'Radar', sst: 'Sea temp' };

const SVG = (d, extra = '') => `<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"${extra}>${d}</svg>`;
const ICONS = {
  waves: SVG('<path d="M2 8c2-2 4-2 6 0s4 2 6 0 3-1.5 4-1"/><path d="M2 13c2-2 4-2 6 0s4 2 6 0 3-1.5 4-1"/>'),
  period: SVG('<circle cx="10" cy="11" r="6.2"/><path d="M10 11V7.6M8.2 2.8h3.6"/>'),
  wind: SVG('<path d="M2 7.5h9.5a2.5 2.5 0 1 0-2.4-3.2"/><path d="M2 11h13a2.5 2.5 0 1 1-2.4 3.2"/><path d="M2 14.5h6"/>'),
  radar: SVG('<path d="M10 10 15.5 4.5"/><circle cx="10" cy="10" r="7.2"/><circle cx="10" cy="10" r="3.6"/>'),
  sst: SVG('<path d="M8 3.2a2 2 0 0 1 4 0v8.1a3.6 3.6 0 1 1-4 0z"/><path d="M10 7v6.2"/>'),
  buoys: SVG('<path d="M10 3v3M7 14l3-8 3 8"/><path d="M3 16.5c1.5-1 3-1 4.5 0s3 1 4.5 0 3-1 4.5 0"/>'),
  locate: SVG('<circle cx="10" cy="10" r="5.6"/><path d="M10 1.8v3.4M10 14.8v3.4M1.8 10h3.4M14.8 10h3.4"/><circle cx="10" cy="10" r="1.3" fill="currentColor"/>'),
  chev: SVG('<path d="m7 5 5 5-5 5"/>'),
  updown: SVG('<path d="m6.5 8 3.5-3.5L13.5 8M6.5 12l3.5 3.5 3.5-3.5"/>'),
  plus: SVG('<path d="M10 4.5v11M4.5 10h11"/>'),
  minus: SVG('<path d="M4.5 10h11"/>'),
  close: SVG('<path d="m5.5 5.5 9 9M14.5 5.5l-9 9"/>'),
  info: SVG('<circle cx="10" cy="10" r="7.4"/><path d="M10 9v5"/><circle cx="10" cy="6.2" r=".6" fill="currentColor"/>'),
};

let leafletLoading = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (!leafletLoading) {
    leafletLoading = new Promise((resolve, reject) => {
      const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/vendor/leaflet/leaflet.css';
      document.head.appendChild(css);
      const s = document.createElement('script'); s.src = '/vendor/leaflet/leaflet.js';
      s.onload = () => resolve(window.L); s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  return leafletLoading;
}
let coastLoading = null;
const loadCoast = () => (coastLoading ||= fetch('/data/coast-midatlantic.json').then(r => (r.ok ? r.json() : null)).catch(() => null));

const fmtDeg = d => `${compass(d)} ${Math.round(d)}°`;
const ago = ms => { const a = ageText(ms); return a === 'just now' ? a : `${a} ago`; };
const utcDay = t => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(t);
const utcHM = t => new Date(t).toISOString().slice(11, 16) + ' UTC';
/** "Run 18Z Nov 23" — model cycles are named in UTC, as NOAA names them. */
const runLabel = ms => `Run ${new Date(ms).toISOString().slice(11, 13)}Z ${utcDay(ms)}`;
const nyFmt = o => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...o });
const wdFmt = nyFmt({ weekday: 'short' }), hFmt = nyFmt({ hour: 'numeric' }), hmFmt = nyFmt({ hour: 'numeric', minute: '2-digit' });
/** "Today 3 PM", "Wed 9 AM" — the preview's time label (the full map spells it out with the date and zone). */
const shortWhen = t => `${dayKey(t) === dayKey(Date.now()) ? 'Today' : wdFmt.format(t)} ${hFmt.format(t)}`;

export function createOceanMap(section, { onSelectSpot, onTime = () => {}, sources: injected = null } = {}) {
  const slot = section.querySelector('.om-slot'), wrap = section.querySelector('.om-wrap'), mapEl = section.querySelector('.om-map');
  const creditsEl = section.querySelector('.om-cred-pop'), credBtn = section.querySelector('.om-cred-btn'), openBtn = section.querySelector('.om-open');
  const saved = prefs.ocean;
  const ui = {
    layer: LAYERS[saved.layer] ? saved.layer : 'waves', // Waves first; a layer the user picked is kept
    theme: saved.theme === 'light' ? 'light' : 'dark',
    base: saved.baseSet && saved.base === 'map' ? 'map' : 'sat', // satellite unless the user chose Map
    baseSet: !!saved.baseSet,
    timeOpen: saved.timeOpen === true, // the Forecast panel starts collapsed
    buoys: saved.buoys !== false,
    motion: saved.motion !== false,
    legend: !!saved.legend,
  };
  const save = () => { prefs.ocean = { layer: ui.layer, theme: ui.theme, base: ui.base, baseSet: ui.baseSet, buoys: ui.buoys, motion: ui.motion, legend: ui.legend, timeOpen: ui.timeOpen }; };
  const src = injected || createSources();
  const coarse = isCoarse();

  let L = null, map = null, field = null, flow = null, radar = null, coast = null, base = null;
  let tiles = { map: null, sat: [] }, markers = {}, icons = {}, buoyMarkers = {}, pinMarker = null;
  let latest = null, lastT = undefined, lastSpot = null, onScreen = false;
  let runs = null, runsErr = false, frames = [], idx = 0, selT = Date.now(), frame = null, frameErr = false, loadingIdx = -1;
  let playing = false, playTimer = 0, pin = null, rstate = { status: 'off' }, gen = 0;
  let full = false, sheet = null, sheetCredits = null, starting = null;

  // ---------- chrome (built once; map-independent) ----------
  wrap.classList.add('om-pv'); wrap.inert = true;   // the preview is a picture: the button over it is the control
  wrap.insertAdjacentHTML('beforeend', `
    <div class="om-top">
      <div class="om-layers" role="group" aria-label="Map layer">${MAIN.map(k => `<button type="button" data-layer="${k}" aria-pressed="false">${LAYERS[k].label}</button>`).join('')}</div>
      <div class="om-right">
        <div class="om-menuwrap">
          <button type="button" class="om-pill om-layerbtn" aria-haspopup="true" aria-expanded="false" aria-label="More layers and map options"><span class="nm">More</span><span class="ud">${ICONS.updown}</span></button>
          <div class="om-menu" role="menu" hidden>
            ${MORE.map(k => `<button type="button" role="menuitemradio" data-layer="${k}"><span class="ic">${ICONS[k]}</span>${READ[k]}</button>`).join('')}
            <div class="om-sep"></div>
            <label class="om-row"><span class="ic">${ICONS.buoys}</span>Buoys<input type="checkbox" class="om-buoys"><i class="sw" aria-hidden="true"></i></label>
            <label class="om-row"><span class="ic">${ICONS.wind}</span>Motion<input type="checkbox" class="om-motion"><i class="sw" aria-hidden="true"></i></label>
            <div class="om-seg" role="group" aria-label="Appearance"><button type="button" data-theme="dark">Dark</button><button type="button" data-theme="light">Light</button></div>
            <div class="om-seg" role="group" aria-label="Basemap"><button type="button" data-base="map">Map</button><button type="button" data-base="sat">Satellite</button></div>
            <div class="om-sep"></div>
            <button type="button" class="om-row om-infoitem"><span class="ic">${ICONS.info}</span>About this layer</button>
          </div>
        </div>
        <button type="button" class="om-sq om-locate" aria-label="Center on the selected beach">${ICONS.locate}</button>
        ${coarse ? '' : `<div class="om-zoom"><button type="button" class="om-sq om-zin" aria-label="Zoom in">${ICONS.plus}</button><button type="button" class="om-sq om-zout" aria-label="Zoom out">${ICONS.minus}</button></div>`}
      </div>
    </div>
    <div class="om-key" aria-live="polite"><div class="om-read"></div><div class="om-leg"></div></div>
    <div class="om-info" role="dialog" aria-label="Map info" hidden>
      <div class="om-ih"><span class="ic"></span><b class="om-inm"></b><button type="button" class="om-x om-iclose" aria-label="Close info">${ICONS.close}</button></div>
      <div class="om-legbody"></div>
      <div class="om-src"></div>
      <div class="om-ivalid"></div>
    </div>
    <div class="om-insp" hidden></div>
    <div class="om-time"></div>`);
  const $ = s => wrap.querySelector(s);
  const topEl = wrap.querySelector(':scope > .om-top');
  const menu = $('.om-menu'), layerBtn = $('.om-layerbtn'), info = $('.om-info'), infoBtn = $('.om-infoitem'), legBody = $('.om-legbody'), insp = $('.om-insp'), srcEl = $('.om-src');
  const readEl = $('.om-read'), legEl = $('.om-leg');
  const pvKey = openBtn?.querySelector('.om-pv-k'), pvRead = openBtn?.querySelector('.om-pv-v');
  const timeline = createTimeline($('.om-time'), { onPick: (i, o) => pickIndex(i, o), onPlay: () => togglePlay(), onStep: d => step(d), open: ui.timeOpen, onToggle: on => { ui.timeOpen = on; save(); } });

  // one panel at a time: the More menu and Info never overlap (the Forecast panel sits at the bottom)
  const openMenu = on => { menu.hidden = !on; layerBtn.setAttribute('aria-expanded', String(on)); if (on) openInfo(false); };
  const openInfo = on => { info.hidden = !on; if (on) openMenu(false); };
  layerBtn.addEventListener('click', e => { e.stopPropagation(); openMenu(menu.hidden); });
  infoBtn.addEventListener('click', e => { e.stopPropagation(); openInfo(true); info.querySelector('.om-iclose').focus({ preventScroll: true }); });
  $('.om-iclose').addEventListener('click', e => { e.stopPropagation(); openInfo(false); layerBtn.focus({ preventScroll: true }); });
  document.addEventListener('click', e => { if (!menu.hidden && !e.target.closest('.om-menuwrap')) openMenu(false); });
  // Escape closes the menu or Info first (and is then used up, so it doesn't also close the map)
  wrap.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!menu.hidden) { e.preventDefault(); e.stopPropagation(); openMenu(false); layerBtn.focus(); }
    else if (!info.hidden) { e.preventDefault(); e.stopPropagation(); openInfo(false); layerBtn.focus(); }
  });
  $('.om-layers').addEventListener('click', e => { const b = e.target.closest('[data-layer]'); if (b && b.dataset.layer !== ui.layer) setLayer(b.dataset.layer); });
  menu.addEventListener('click', e => {
    const b = e.target.closest('[data-layer]'); if (b) { setLayer(b.dataset.layer); openMenu(false); return; }
    const t = e.target.closest('[data-theme]'); if (t) { ui.theme = t.dataset.theme; save(); applyLook(); return; }
    const m = e.target.closest('[data-base]'); if (m) { ui.base = m.dataset.base; ui.baseSet = true; save(); applyLook(); }
  });
  $('.om-buoys').addEventListener('change', e => { ui.buoys = e.target.checked; save(); drawBuoys(); });
  $('.om-motion').addEventListener('change', e => { ui.motion = e.target.checked; save(); flow?.setMotion(ui.motion); });
  $('.om-locate').addEventListener('click', () => centerOnBeach(true));
  $('.om-zin')?.addEventListener('click', () => map?.zoomIn());
  $('.om-zout')?.addEventListener('click', () => map?.zoomOut());
  [menu, info, insp, topEl, $('.om-key'), $('.om-time')].forEach(el => ['pointerdown', 'dblclick', 'wheel', 'touchstart'].forEach(ev => el.addEventListener(ev, e => e.stopPropagation(), { passive: true })));
  openBtn?.addEventListener('click', () => openFull());
  // the preview's information control: the credits over the picture (nothing on the page moves); a tap
  // outside it, Escape, or the control again closes them
  const showCred = on => { if (!creditsEl || !credBtn) return; creditsEl.hidden = !on; credBtn.setAttribute('aria-expanded', String(on)); };
  credBtn?.addEventListener('click', e => { e.stopPropagation(); showCred(creditsEl.hidden); });
  document.addEventListener('pointerdown', e => { if (creditsEl && !creditsEl.hidden && !e.target.closest('.om-cred-pop, .om-cred-btn')) showCred(false); }, true);
  section.addEventListener('keydown', e => { if (e.key === 'Escape' && creditsEl && !creditsEl.hidden) { showCred(false); credBtn.focus({ preventScroll: true }); } });
  renderCredits();

  // ---------- lazy init ----------
  // The preview starts loading when it is about a screen away — after the app has laid the page out
  // (while it's loading the page is short and everything looks "near") and once the camera is past
  // connecting — so its libraries, tiles and first model frame never compete with the camera.
  const cameraSettled = () => new Promise(res => {
    const t0 = Date.now(), check = () => { const s = document.getElementById('media')?.dataset.camState; if ((s && s !== 'connecting') || Date.now() - t0 > 8000) res(); else setTimeout(check, 400); };
    check();
  });
  const idle = () => new Promise(r => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 1500 }) : setTimeout(r, 200)));
  // On the glance page the map can sit within a screen of the top: unless it is on the screen itself, it waits
  // for the first scroll, so a launch never fetches it (a scroll toward it still starts it a screen early).
  const scrolled = () => new Promise(res => {
    const r = mapEl.getBoundingClientRect();
    if (scrollY > 0 || (r.top < innerHeight && r.bottom > 0)) return res();
    addEventListener('scroll', () => res(), { once: true, passive: true });
  });
  const near = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { near.disconnect(); scrolled().then(cameraSettled).then(idle).then(start); } }, { rootMargin: '600px 0px' });
  let watching = false;
  const start = () => (starting ||= init());

  async function init() {
    try { [L, coast] = await Promise.all([loadLeaflet(), loadCoast()]); } catch { mapEl.innerHTML = '<p class="na">Map temporarily unavailable</p>'; return; }
    map = L.map(mapEl, mapOptions({ minZoom: 6, maxZoom: 14, zoomSnap: 0.25 }));
    setInteractive(full);
    homeFit();
    tiles.map = L.tileLayer(TOPO.url, { ...TOPO.options, className: 'om-basemap' });
    tiles.sat = [L.tileLayer(BASE.url, { ...BASE.options, className: 'om-sat' }), L.tileLayer(DETAIL.url, { ...DETAIL.options, className: 'om-sat' })];
    base = createBase(map, L, coast);
    field = createField(map, L, { coast });
    flow = createFlow(map, L, { reduced: reducedMotion, isWater: (x, y) => field.isWater(x, y) });
    flow.setMotion(ui.motion); flow.setTheme(ui.theme);
    applyLook();
    setupGestures(map, mapEl);
    map.on('click', e => { if (ui.layer === 'radar' || !full) return; setPin(e.latlng); });
    map.on('zoomend', () => { mapEl.classList.toggle('om-far', map.getZoom() < 10); placeInspector(); });
    map.on('move', placeInspector);
    mapEl.classList.toggle('om-far', map.getZoom() < 10);
    new IntersectionObserver(es => {
      onScreen = es.some(e => e.isIntersecting);
      syncActive();
      if (!onScreen && playing) stopPlay();
    }, { threshold: 0.05 }).observe(mapEl);
    if (latest) applyApp();
    drawBuoys();
    setLayer(ui.layer, true);
  }
  /** Animation only in the full map; radar scans are fetched only while the map can be seen. */
  function syncActive() {
    if (!map) return;
    flow.setActive(full && onScreen && ui.layer !== 'radar' && ui.layer !== 'sst');
    if (ui.layer === 'radar' && radar) { if (full || onScreen) radar.enable(); else radar.disable(); }
  }
  /** Preview: a picture (no pan, zoom or taps — the page scrolls over it). Full: every gesture. */
  function setInteractive(on) {
    if (!map) return;
    for (const h of ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom', 'boxZoom', 'keyboard']) if (map[h]) on ? map[h].enable() : map[h].disable();
  }

  // ---------- preview ⇄ full map ----------
  function ensureSheet() {
    if (sheet) return sheet;
    sheet = createSheet({ cls: 'sheet-map', label: 'Map' });
    sheetCredits = document.createElement('p'); sheetCredits.className = 'om-credits om-credits-sheet';
    sheet.on('close', () => { stopPlay(); openMenu(false); openInfo(false); hidePin(); });
    sheet.on('closed', closeFull);
    return sheet;
  }
  function openFull() {
    const s = ensureSheet();
    if (s.isOpen) return;
    const sp = latest?.spots.find(x => x.id === latest.spotId);
    s.open(openBtn, { title: 'Map', sub: sp ? `Around ${sp.fullName || sp.name}` : '', anchor: section });
    full = true;
    s.body.append(wrap, sheetCredits);
    wrap.classList.remove('om-pv'); wrap.classList.add('om-full'); wrap.inert = false;
    renderCredits();
    start().then(() => {
      if (!full || !map) return;
      setInteractive(true);
      map.invalidateSize({ animate: false });
      centerOnBeach(false);
      syncActive(); renderTime();
    });
    if (map) { setInteractive(true); map.invalidateSize({ animate: false }); centerOnBeach(false); syncActive(); }
  }
  function closeFull() {
    if (!full) return;
    full = false;
    slot.prepend(wrap);
    wrap.classList.remove('om-full'); wrap.classList.add('om-pv'); wrap.inert = true;
    if (!map) return;
    setInteractive(false);
    map.invalidateSize({ animate: false });
    centerOnBeach(false);
    syncActive();
  }
  /** Centre on the selected beach, close enough to read the beach names around it. */
  function centerOnBeach(animate) {
    if (!map || !latest) return;
    const sp = latest.spots.find(x => x.id === latest.spotId);
    if (!sp) return;
    const s = map.getSize(); if (!s.x || !s.y) return;
    const z = Math.min(full ? 11.5 : 10.75, map.getBoundsZoom(L.latLngBounds(breaksBounds(sp)), false));
    map.setView([sp.lat, sp.lon], z, { animate: !!animate && !reducedMotion() });
  }

  // Fit the Delmarva home view once the map has a real size. Built while hidden (the Wind view is
  // the default) it is 0×0, and fitting then would leave it stuck at minZoom, far offshore.
  let homed = false;
  function homeFit() {
    if (homed || !map) return;
    const sel = latest?.spots.find(x => x.id === latest.spotId), B = breaksBounds(sel);   // open on the beach, names readable
    const s = map.getSize(); if (!s.x || !s.y) { map.setView(sel ? [sel.lat, sel.lon] : L.latLngBounds(B).getCenter(), 11, { animate: false }); return; }
    homed = true;
    if (sel) centerOnBeach(false); else map.fitBounds(B, { ...BREAK_PAD, animate: false });
  }

  // ---------- look: appearance + basemap ----------
  function applyLook() {
    wrap.classList.toggle('om-light', ui.theme === 'light');
    wrap.classList.toggle('om-dark', ui.theme !== 'light');
    wrap.classList.toggle('om-satmode', ui.base === 'sat');
    menu.querySelectorAll('[data-theme]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.theme === ui.theme)));
    menu.querySelectorAll('[data-base]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.base === ui.base)));
    $('.om-buoys').checked = ui.buoys; $('.om-motion').checked = ui.motion;
    if (!map) return;
    if (ui.base === 'sat') { if (map.hasLayer(tiles.map)) map.removeLayer(tiles.map); tiles.sat.forEach(l => l.addTo(map)); base.setOn(false); }
    else { tiles.sat.forEach(l => map.hasLayer(l) && map.removeLayer(l)); tiles.map.addTo(map); base.setOn(true); base.setTheme(ui.theme); }
    flow.setTheme(ui.base === 'sat' ? 'dark' : ui.theme);
    field.setOpacity(ui.theme === 'light' && ui.base !== 'sat' ? 0.86 : 0.9);
    field.setLine(ui.theme === 'light' && ui.base !== 'sat' ? 'rgba(20,32,44,.5)' : 'rgba(235,242,250,.55)');
    renderCredits();
  }

  // ---------- layers ----------
  function setLayer(k, initial = false) {
    const prevKind = LAYERS[ui.layer]?.kind;
    ui.layer = k; save();
    const lay = LAYERS[k];
    wrap.querySelectorAll('.om-layers [data-layer]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.layer === k)));
    layerBtn.querySelector('.nm').textContent = MORE.includes(k) ? READ[k] : 'More';
    layerBtn.classList.toggle('on', MORE.includes(k));
    info.querySelector('.ic').innerHTML = ICONS[k];
    info.querySelector('.om-inm').textContent = lay.label;
    menu.querySelectorAll('[data-layer]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.layer === k)));
    wrap.classList.toggle('om-radar', k === 'radar');
    renderLegend(); renderRead();
    if (!map) return;
    stopPlay();
    if (k === 'radar') {
      field.clear(); flow.set(null); flow.setActive(false); hidePin(false);
      if (!radar) radar = createRadar(map, L, { reduced: reducedMotion, onState: s => { rstate = s; renderRadarTime(); } });
      syncActive(); // scans are fetched only while the map can be seen
      renderRadarTime();
      return;
    }
    radar?.disable();
    syncActive();
    if (lay.kind !== prevKind || initial || !frames.length) { frames = []; frame = null; }
    loadLayer();
  }

  async function loadLayer() {
    const my = ++gen, lay = LAYERS[ui.layer];
    frameErr = false;
    renderTime();
    try {
      if (lay.kind === 'sst') {
        frames = [{ fh: 0, t: 0 }];
        const f = await src.load('sst', 'latest', 0);
        if (my !== gen) return;
        frames = [{ fh: 0, t: f.validTime, label: 'Daily analysis' }]; idx = 0; frame = f;
      } else {
        runs = await src.getRuns(); runsErr = false;
        if (my !== gen) return;
        const run = runs[lay.kind];
        if (!run) throw new Error('no run');
        frames = frameList(run, Date.now(), runs.hours?.[lay.kind]);
        idx = nearestFrame(frames, selT);
        await showIndex(idx, my);
        return;
      }
      showFrame();
    } catch {
      if (my !== gen) return;
      runsErr = true; frame = null; field.clear(); flow.set(null);
      renderTime();
    }
  }

  async function showIndex(i, my = gen) {
    const lay = LAYERS[ui.layer];
    if (!frames[i]) return;
    idx = i; selT = frames[i].t; loadingIdx = i;
    renderTime();
    const run = runs?.[lay.kind];
    try {
      const f = await src.load(lay.kind, run, frames[i].fh);
      if (my !== gen || loadingIdx !== i) return;
      frame = f; frameErr = false; loadingIdx = -1;
      showFrame();
      if (full) src.prefetch(lay.kind, run, frames, i, playing ? 5 : 3); // the preview shows one frame: no prefetch
    } catch {
      if (my !== gen || loadingIdx !== i) return;
      loadingIdx = -1; frameErr = true;
      renderTime(); // keep the last good field on screen; the chip says this hour is missing
    }
  }

  function showFrame() {
    const lay = LAYERS[ui.layer];
    if (!frame || !lay.field) return;
    field.set({ frame, field: lay.field, scale: lay.scale, water: lay.water });
    flow.set(motionFor(frame, ui.layer));
    renderTime(); renderInspector(); renderSource(); renderRead();
  }

  function motionFor(f, k) {
    const g = f.grid;
    if (f.kind === 'wave') {
      return {
        vec: (lat, lon) => { const d = sampleDir(g, f.fields.dir, lat, lon); if (d !== d) return null; const h = sampleField(g, f.fields.height, lat, lon); const tr = (d + 180) * Math.PI / 180; return [Math.sin(tr) * h, Math.cos(tr) * h]; },
        pxPerFrame: m => 0.4 + Math.min(1.1, Math.sqrt(m) * 0.3), alpha: 0.85, width: 1.7, trail: 0.8, water: true,
      };
    }
    if (f.kind === 'wind') {
      return { vec: (lat, lon) => { const u = sampleField(g, f.fields.u, lat, lon), v = sampleField(g, f.fields.v, lat, lon); return u === u && v === v ? [u, v] : null; }, pxPerFrame: m => 0.25 + m * 0.07, alpha: 0.8, width: 1.3, trail: 0.85 };
    }
    return null; // SST: no directional motion
  }

  // ---------- time: pick / step / play ----------
  function pickIndex(i, { dragging } = {}) {
    if (ui.layer === 'radar') { radar?.goto(i); return; } // goto stops playback; the newest request wins
    if (playing) stopPlay();
    if (i === idx && frame && !dragging && loadingIdx < 0) return;
    showIndex(i);
    onTime(frames[i] ? new Date(frames[i].t) : null, { dragging, from: 'ocean' });
  }
  function step(d) {
    if (ui.layer === 'radar') { const st = rstate; if (st.frames) radar?.goto(Math.max(0, Math.min(st.frames - 1, (st.frame ?? 0) + d))); return; }
    if (playing) stopPlay();
    const n = Math.max(0, Math.min(frames.length - 1, idx + d));
    if (n !== idx) showIndex(n);
  }
  function togglePlay() {
    if (ui.layer === 'radar') { if (rstate.playing) radar?.pause(); else radar?.play(); return; }
    if (playing) stopPlay(); else startPlay();
  }
  function startPlay() {
    if (frames.length < 2 || ui.layer === 'sst') return;
    playing = true; renderTime();
    const tick = async () => {
      if (!playing) return;
      const n = idx + 1 >= frames.length ? 0 : idx + 1; // loop back to the first frame
      await showIndex(n);                                // waits for the real frame — never skips ahead
      if (!playing) return;
      playTimer = setTimeout(tick, reducedMotion() ? 1100 : n === frames.length - 1 ? 1400 : 520);
    };
    playTimer = setTimeout(tick, 150);
  }
  function stopPlay() { if (!playing) return; playing = false; clearTimeout(playTimer); playTimer = 0; renderTime(); }

  // ---------- rendering: time strip, source, legend ----------
  /** The Forecast panel, and the same valid / observed time spelled out in Info. */
  function setTl(o) {
    timeline.set(o); info.querySelector('.om-ivalid').textContent = o.chipTitle || '';
    if (pvKey) pvKey.innerHTML = `<b>${esc(READ[ui.layer])}</b>${o.short ? ` · ${esc(o.short)}` : ''}`;
  }
  function renderTime() {
    if (ui.layer === 'radar') return renderRadarTime();
    const lay = LAYERS[ui.layer];
    if (runsErr && !frame) {
      setTl({ frames: [], index: 0, mode: 'single', chip: `${lay.label} · ${UNAVAILABLE}`, short: 'not available', unavailable: true, disabled: true });
      renderSource();
      return;
    }
    if (!frames.length || (lay.kind !== 'sst' && !runs)) { setTl({ frames: [], index: 0, mode: 'single', chip: 'Loading…', short: 'loading…', loading: true, disabled: true }); return; }
    if (lay.kind === 'sst') {
      const t = frames[0].t;
      const fr = t ? freshness('sst', t) : null;
      setTl({
        frames, index: 0, mode: 'single', loading: !frame,
        chip: t ? `Sea temp · Analysis ${utcDay(t)} · ${fr.age} old` : 'Loading…', short: t ? `analysis ${utcDay(t)}` : 'loading…',
        chipNote: fr?.delayed ? delayedLabel(fr.ageMs) : 'satellite analysis',
        chipTitle: t ? `MUR SST daily analysis for ${utcDay(t)} ${utcHM(t)} — not a live reading` : '',
        unavailable: !!fr?.delayed,
      });
      return;
    }
    const f = frames[idx];
    const st = modelStatus();
    setTl({
      frames, index: idx, mode: 'forecast', playing,
      chip: `Forecast · ${chipLabel(f.t)}`, short: shortWhen(f.t),
      chipNote: frameErr ? 'not available' : loadingIdx === idx ? 'loading…' : st.delayed ? delayedLabel(st.ageMs) : '',
      chipTitle: `Forecast valid ${chipLabel(f.t)} · ${runLabel(f.t - f.fh * 3600e3)} (+${f.fh} h)`,
      loading: loadingIdx === idx, unavailable: frameErr || st.delayed,
    });
  }
  /** Model run age, and whether it's late (or the run check itself failed and we kept the last answer). */
  function modelStatus() {
    const run = runs?.[LAYERS[ui.layer].kind];
    if (!run) return { delayed: false, ageMs: NaN };
    const t = Date.UTC(+run.slice(0, 4), +run.slice(4, 6) - 1, +run.slice(6, 8), +run.slice(8, 10));
    const fr = freshness('model', t);
    return { delayed: fr.delayed || !!runs.stale, ageMs: fr.ageMs, stale: !!runs.stale };
  }
  function renderRadarTime() {
    if (ui.layer !== 'radar') return;
    const fr = radar?.frames || [];
    let chip, note = '', title = '';
    const obs = 'Observed radar (NOAA/NWS MRMS scan time, via NOAA nowCOAST) — it does not follow the forecast time';
    const newest = fr.length ? fr[fr.length - 1].t : null;
    const late = newest ? freshness('radar', newest) : null;
    const isLatest = rstate.t && newest && +rstate.t === +newest;
    const when = rstate.t ? (isLatest ? 'latest' : ago(Date.now() - rstate.t)) : '';
    if (rstate.status === 'unavailable') chip = `RADAR · ${UNAVAILABLE}`;
    else if (rstate.t && rstate.empty) { chip = 'RADAR · No precipitation in view'; note = `${clockET(rstate.t)} · ${when}`; title = `Radar scan ${clockET(rstate.t)}: no returns in this view. ${obs}`; }
    else if (rstate.t) { chip = `RADAR · ${clockET(rstate.t)}`; note = `observed · ${when}`; title = obs; }
    else chip = 'Radar · loading…';
    if (late?.delayed && rstate.status !== 'unavailable') note = delayedLabel(late.ageMs);
    setTl({
      frames: fr.length ? fr : [], index: rstate.frame ?? 0, mode: 'observed', playing: !!rstate.playing,
      chip, chipNote: note, chipTitle: title, short: rstate.t ? `observed ${hmFmt.format(rstate.t)}` : rstate.status === 'unavailable' ? 'not available' : 'loading…', unavailable: rstate.status === 'unavailable' || !!late?.delayed, loading: rstate.status === 'loading', disabled: rstate.status === 'unavailable' || !fr.length,
    });
    renderSource(); renderRead();
  }

  function renderSource() {
    let html = '', late = '';
    const kind = LAYERS[ui.layer].kind;
    if (ui.layer === 'radar') {
      html = '<b>Observed radar</b> · NOAA/NWS MRMS';
      const fr = radar?.frames || [];
      if (rstate.status === 'unavailable') late = UNAVAILABLE;
      else if (fr.length) { const f = freshness('radar', fr[fr.length - 1].t); if (f.delayed) late = delayedLabel(f.ageMs); }
    } else if (frame && kind === frame.kind) {
      const s = frame.source;
      if (frame.kind === 'sst') {
        const f = freshness('sst', frame.validTime);
        html = `<b>${esc(s.role)}</b> · ${esc(s.short)} · Analysis ${esc(utcDay(frame.validTime))} · ${esc(f.age)} old`;
        if (f.delayed) late = delayedLabel(f.ageMs);
      } else {
        html = `<b>${esc(s.role)}</b> · ${esc(s.short)} · ${esc(runLabel(frame.runTime))}`;
        const st = modelStatus();
        if (st.delayed) late = delayedLabel(st.ageMs);
      }
    } else if (runsErr) late = UNAVAILABLE;
    srcEl.innerHTML = html + (late ? ` <em class="om-late">${esc(late)}</em>` : '');
    srcEl.classList.toggle('late', !!late);
    layerBtn.classList.toggle('late', !!late); // a small dot: something is delayed — details in About this layer
  }

  function renderLegend() {
    const lay = LAYERS[ui.layer], sc = lay.scale;
    const steps = sc.legend;
    legBody.innerHTML = `<div class="om-legh">${esc(sc.units)}</div><div class="om-legrow">`
      + steps.map((v, i) => `<div class="om-legs" style="--c:${cssColor(sc, sc.discrete ? v : (i < steps.length - 1 ? (v + steps[i + 1]) / 2 : v + 1))}"><span>${v}${i === steps.length - 1 ? '+' : ''}</span></div>`).join('') + '</div>';
    // the full map's always-visible key: the same colours with their values and units (radar in words)
    const cells = steps.map((v, i) => `<i style="--c:${cssColor(sc, sc.discrete ? v : (i < steps.length - 1 ? (v + steps[i + 1]) / 2 : v + 1))}">${ui.layer === 'radar' ? '' : `${v}${i === steps.length - 1 ? '+' : ''}`}</i>`).join('');
    legEl.innerHTML = ui.layer === 'radar'
      ? `<span class="om-lgw">Light</span><span class="om-lgr">${cells}</span><span class="om-lgw">Heavy</span>`
      : `<span class="om-lgr">${cells}</span><span class="om-lgu">${esc(sc.units)}</span>`;
  }

  // ---------- the value at the selected beach (the full map's key and the preview) ----------
  // Waves, period and sea temperature are sampled just off the beach (the model's sea cells, a few
  // km out — the beach itself is on the land side of the grid); wind at the beach. Radar: the scan time.
  function beachValue() {
    const sp = latest?.spots.find(x => x.id === latest.spotId);
    if (!sp) return null;
    const name = sp.fullName || sp.name;
    if (ui.layer === 'radar') {
      if (rstate.status === 'unavailable') return { where: name, text: `Radar ${UNAVAILABLE.toLowerCase()}` };
      if (!rstate.t) return { where: name, text: 'Loading radar…' };
      return { where: name, text: rstate.empty ? `No rain or snow in view · ${hmFmt.format(rstate.t)}` : `Observed ${hmFmt.format(rstate.t)} · rain and snow in colour` };
    }
    if (!frame || frame.kind !== LAYERS[ui.layer].kind) return { where: name, text: 'Loading…' };
    const g = frame.grid, F = frame.fields;
    const sea = f => { for (const dx of [0, 0.04, 0.08, 0.13, 0.2, 0.3]) { const v = sampleField(g, f, sp.lat, sp.lon + dx); if (v === v) return [v, dx]; } return [NaN, 0]; };
    if (frame.kind === 'wave') {
      const [h, dx] = sea(F.height); if (h !== h) return { where: name, text: 'No model waves here' };
      const p = sampleField(g, F.period, sp.lat, sp.lon + dx), d = sampleDir(g, F.dir, sp.lat, sp.lon + dx);
      const bits = ui.layer === 'period' ? [`${Math.round(p)} sec`, `${h.toFixed(1)} ft`] : [`${h.toFixed(1)} ft`, p === p ? `${Math.round(p)} sec` : null];
      return { where: `Off ${name}`, text: [...bits, d === d ? `from ${compass(d)}` : null].filter(Boolean).join(' · '), short: bits[0] };
    }
    if (frame.kind === 'wind') {
      const v = sampleField(g, F.speed, sp.lat, sp.lon), d = sampleDir(g, F.dir, sp.lat, sp.lon), gu = F.gust ? sampleField(g, F.gust, sp.lat, sp.lon) : NaN;
      if (v !== v) return { where: name, text: 'No model wind here' };
      return { where: name, text: [`${Math.round(v)} mph`, d === d ? `from ${compass(d)}` : null, gu === gu && gu >= v + 3 ? `gusts ${Math.round(gu)}` : null].filter(Boolean).join(' · '), short: `${Math.round(v)} mph${d === d ? ' ' + compass(d) : ''}` };
    }
    if (frame.kind === 'sst') {
      const [v] = sea(F.temp); if (v !== v) return { where: name, text: 'No sea temp here' };
      return { where: `Off ${name}`, text: `${Math.round(v)}°F · satellite analysis`, short: `${Math.round(v)}°F` };
    }
    return null;
  }
  function renderRead() {
    const v = beachValue();
    readEl.innerHTML = v ? `<b>${esc(v.where)}</b> ${esc(v.text)}${ui.layer === 'radar' ? '' : ' <i class="om-tag">Model</i>'}` : '';
    if (pvRead) pvRead.textContent = v?.short ? `${v.where} · ${v.short}` : '';
  }

  function renderCredits() {
    const base = ui.base === 'sat'
      ? '<a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless – https://s2maps.eu</a> by <a href="https://eox.at" target="_blank" rel="noopener">EOX IT Services GmbH</a> (Contains modified Copernicus Sentinel data 2016 &amp; 2017) · USGS'
      : 'Map: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noopener">USGS The National Map</a>';
    // the page: the preview's information control holds the whole credit (the imagery credit is required while
    // Satellite is on); the full map: the whole list under it
    if (creditsEl) creditsEl.innerHTML = `<p><b>${ui.base === 'sat' ? 'Imagery' : 'Basemap'}</b> ${base}</p><p><b>Data</b> Coastline: Natural Earth · Waves: NOAA GFS-Wave · Wind: NOAA GFS · Sea temperature: MUR SST (NASA JPL) via NOAA CoastWatch · Buoys: NOAA NDBC · Radar: NOAA/NWS MRMS via NOAA nowCOAST.</p>`;
    if (sheetCredits) sheetCredits.innerHTML = `<span>${base} · Coastline: <a href="https://www.naturalearthdata.com" target="_blank" rel="noopener">Natural Earth</a> · Waves: NOAA GFS-Wave (WAVEWATCH III) · Wind: NOAA GFS · Sea temp: MUR SST (NASA JPL) via NOAA CoastWatch ERDDAP · Buoys: NOAA NDBC · Radar: NOAA/NWS MRMS via <a href="https://nowcoast.noaa.gov" target="_blank" rel="noopener">NOAA nowCOAST</a>. Regional model guidance — not a nearshore surf forecast; map data does not feed Pirate Score.</span>`;
  }

  // ---------- inspector ----------
  function setPin(ll) {
    pin = { lat: ll.lat, lng: ll.lng };
    if (!pinMarker) pinMarker = L.marker(ll, { icon: L.divIcon({ className: 'om-pin', html: '<i></i>', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(map);
    else pinMarker.setLatLng(ll);
    renderInspector();
  }
  function hidePin(forget = true) { insp.hidden = true; if (pinMarker) { map.removeLayer(pinMarker); pinMarker = null; } if (forget) pin = null; }
  function inspectorLines() {
    if (!pin || !frame) return null;
    const { lat, lng } = pin, g = frame.grid, F = frame.fields;
    const t = frames[idx]?.t ?? frame.validTime;
    const sstAge = frame.kind === 'sst' ? freshness('sst', frame.validTime) : null;
    const valid = frame.kind === 'sst' ? `Analysis ${utcDay(frame.validTime)} ${utcHM(frame.validTime)} · ${sstAge.age} old` : `Valid ${chipLabel(t)} · ${runLabel(frame.runTime)}`;
    const nearNote = nearestFilled(frame, lat, lng) ? 'Near the coast: nearest model cell' : '';
    if (frame.kind === 'wave') {
      const h = sampleField(g, F.height, lat, lng), p = sampleField(g, F.period, lat, lng), d = sampleDir(g, F.dir, lat, lng);
      if (h !== h) return { head: 'No wave data here', sub: 'Land or outside the model grid' };
      const main = ui.layer === 'period' ? `${Math.round(p)} sec` : `${h.toFixed(1)} ft`;
      const other = ui.layer === 'period' ? `${h.toFixed(1)} ft` : `${Math.round(p)} sec`;
      return { head: main, lines: [other, `from ${fmtDeg(d)}`], foot: [valid, nearNote].filter(Boolean).join(' · '), tag: 'Model', src: 'Regional wave model · NOAA GFS-Wave' };
    }
    if (frame.kind === 'wind') {
      const s = sampleField(g, F.speed, lat, lng), d = sampleDir(g, F.dir, lat, lng), gu = F.gust ? sampleField(g, F.gust, lat, lng) : NaN;
      if (s !== s) return { head: 'No wind data here', sub: 'Outside the model grid' };
      return { head: `${Math.round(s)} mph`, lines: [gu === gu ? `Gust ${Math.round(gu)} mph` : null, `from ${fmtDeg(d)}`].filter(Boolean), foot: valid, tag: 'Model', src: 'Regional weather model · NOAA GFS 10 m wind' };
    }
    if (frame.kind === 'sst') {
      const v = sampleField(g, F.temp, lat, lng);
      if (v !== v) return { head: 'No sea temp here', sub: 'Land or outside the analysis' };
      return { head: `${Math.round(v)}°F`, lines: [], foot: [valid, nearNote].filter(Boolean).join(' · '), tag: 'Analysis', src: 'Satellite analysis · MUR SST — not a live reading' };
    }
    return null;
  }
  function renderInspector() {
    if (!pin || ui.layer === 'radar' || !full) { insp.hidden = true; return; }
    const d = inspectorLines();
    if (!d) { insp.hidden = true; return; }
    insp.innerHTML = `<button type="button" class="om-x" aria-label="Close">${ICONS.close}</button>
      <div class="om-iv">${esc(d.head)}</div>${d.sub ? `<div class="om-il">${esc(d.sub)}</div>` : ''}
      ${(d.lines || []).map(l => `<div class="om-il">${esc(l)}</div>`).join('')}
      ${d.foot ? `<div class="om-if">${esc(d.foot)}</div>` : ''}${d.src ? `<div class="om-is">${d.tag ? `<b class="om-tag">${esc(d.tag)}</b> ` : ''}${esc(d.src)}</div>` : ''}`;
    insp.querySelector('.om-x').addEventListener('click', e => { e.stopPropagation(); hidePin(); });
    insp.hidden = false;
    placeInspector();
  }
  function placeInspector() {
    if (!pin || insp.hidden || !map) return;
    const p = map.latLngToContainerPoint([pin.lat, pin.lng]), W = mapEl.clientWidth, H = mapEl.clientHeight;
    const w = insp.offsetWidth || 150, h = insp.offsetHeight || 90;
    let x = p.x + 14, y = p.y - h - 10;
    if (x + w > W - 8) x = p.x - w - 14;
    if (y < 56) y = p.y + 14;
    insp.style.transform = `translate(${Math.max(6, Math.min(W - w - 6, x))}px, ${Math.max(6, Math.min(H - h - 96, y))}px)`;
  }

  // ---------- buoys (observations) ----------
  function drawBuoys() {
    if (!map) return;
    for (const b of BUOYS) {
      if (!ui.buoys) { if (buoyMarkers[b.id]) { map.removeLayer(buoyMarkers[b.id]); delete buoyMarkers[b.id]; } continue; }
      if (buoyMarkers[b.id]) continue;
      const m = L.marker([b.lat, b.lon], { icon: L.divIcon({ className: 'om-buoy', html: `<i title="NDBC ${b.id}"></i>`, iconSize: [0, 0] }), keyboard: true, title: `NDBC ${b.id} · ${b.name}`, zIndexOffset: -2000 }).addTo(map); // spots always stay on top
      m.bindPopup('<div class="om-bp">Loading NDBC ' + b.id + '…</div>', { className: 'om-popup', closeButton: true, autoPanPaddingTopLeft: [10, 60], autoPanPaddingBottomRight: [10, 110] });
      m.on('popupopen', async () => {
        let html;
        try {
          const r = await fetch(`/api/buoy?station=${b.id}`);
          const o = r.ok ? await r.json() : null;
          if (!o || o.error) throw new Error();
          const rows = [
            o.waveHeightFt != null ? `Observed wave <b>${o.waveHeightFt} ft</b>` : null,
            o.dominantPeriodS != null ? `Period <b>${o.dominantPeriodS} sec</b>` : null,
            o.waveFromDeg != null ? `From <b>${fmtDeg(o.waveFromDeg)}</b>` : null,
            o.waterTempF != null ? `Water <b>${o.waterTempF}°F</b>` : null,
          ].filter(Boolean);
          const when = o.observedAt || o.waterObservedAt;
          const fr = when ? freshness('buoy', when) : null;
          html = `<div class="om-bk">Observation · offshore buoy</div><div class="om-bt">NDBC ${b.id}</div><div class="om-bn">${esc(b.name)}</div>`
            + (rows.length ? rows.map(x => `<div>${x}</div>`).join('') : '<div>No recent reports</div>')
            + (when ? `<div class="om-bu">Observed ${esc(clockET(Date.parse(when)))} · ${esc(ago(fr.ageMs))}</div>` : '')
            + (fr?.delayed ? `<div class="om-bu om-late">${esc(delayedLabel(fr.ageMs))}</div>` : '');
        } catch { html = `<div class="om-bt">NDBC ${b.id}</div><div class="om-late">${UNAVAILABLE}</div>`; }
        m.setPopupContent(`<div class="om-bp">${html}</div>`);
      });
      buoyMarkers[b.id] = m;
    }
  }

  // ---------- spots (from the app) ----------
  function applyApp() {
    if (!map || !latest) return;
    const { spots, results, spotId, t } = latest;
    const ms = mapMarkers(spots, results, t);
    for (const m of ms) {
      const near = ms.find(o => o !== m && Math.abs(o.lat - m.lat) < 0.02 && Math.abs(o.lon - m.lon) < 0.02);
      const place = near ? (m.lat < near.lat ? 'below' : 'above') : 'right';
      const html = `<div class="wm-spot ${m.id === spotId ? 'active' : ''} ${m.tone ? 'tone-' + m.tone : ''}${m.night ? ' night' : ''} lbl-${place}"><i></i><span class="wm-lbl"><b>${esc(m.name.toUpperCase())}</b>${m.score != null ? ` ${m.night ? MOON : ''}${m.score.toFixed(1)}` : ''}</span></div>`;
      if (!markers[m.id]) {
        markers[m.id] = L.marker([m.lat, m.lon], { icon: L.divIcon({ className: 'wm-icon', html, iconSize: [0, 0] }), keyboard: true, title: m.fullName, riseOnHover: true })
          .on('click', () => onSelectSpot(m.id)).addTo(map);
      } else if (icons[m.id] !== html) markers[m.id].setIcon(L.divIcon({ className: 'wm-icon', html, iconSize: [0, 0] })); // only when it changed: no flicker while scrubbing
      icons[m.id] = html;
      markers[m.id].setZIndexOffset(m.id === spotId ? 1000 : 0);
    }
    // another beach: the preview follows it (always centred on the selected beach); the full map moves only
    // when the new beach is off screen (a beach tapped on the map is already in view)
    if (lastSpot && spotId !== lastSpot) {
      const sp = spots.find(x => x.id === spotId);
      if (!full) centerOnBeach(false);
      else if (sp && !map.getBounds().pad(-0.08).contains([sp.lat, sp.lon])) map.setView([sp.lat, sp.lon], map.getZoom(), { animate: !reducedMotion() });
      if (sp && sheet?.isOpen) sheet.setTitle('Map', `Around ${sp.fullName || sp.name}`);
    }
    lastSpot = spotId;
  }

  // SHARED TIME: PirateCast → map. A new PirateCast selection moves the map to the nearest real
  // model frame (forecast layers only — radar stays observed). Map → PirateCast is reported via
  // onTime() but the app does not act on it yet: PirateCast scores daylight 15-minute steps, and
  // pushing a night model hour into it would change the score card and dock.
  function followApp(t) {
    const want = t ? t.getTime() : Date.now();
    selT = want;
    if (!map || ui.layer === 'radar' || ui.layer === 'sst' || !frames.length) return;
    stopPlay();
    const i = nearestFrame(frames, want);
    if (i !== idx || !frame) showIndex(i);
  }

  return {
    update(data) {
      latest = data;
      if (!watching && document.body.dataset.state !== 'loading') { watching = true; requestAnimationFrame(() => near.observe(section)); }
      const tKey = data.t ? data.t.getTime() : null;
      if (tKey !== lastT) { lastT = tKey; followApp(data.t); }
      applyApp(); renderRead();
    },
    /** Open the full map over the page (the preview's tap does the same). */
    open: () => openFull(),
    close: () => sheet?.close(),
    get full() { return full; },
    get sheet() { return sheet; },
    get ready() { return !!map; },
    get map() { return map; },
    get radar() { return radar; },
    get layer() { return ui.layer; },
    get particles() { return flow; },
    get field() { return field; },
    get state() { return { layer: ui.layer, theme: ui.theme, base: ui.base, buoys: ui.buoys, motion: ui.motion, legend: ui.legend, timeOpen: timeline.open, info: !info.hidden, idx, frames: frames.length, t: frames[idx]?.t ?? null, playing, loading: loadingIdx >= 0, frameErr, runsErr, run: runs?.[LAYERS[ui.layer]?.kind] ?? null, kind: frame?.kind ?? null, validTime: frame?.validTime ?? null, pin, cache: src.size }; },
    setLayer, step, togglePlay, pick: i => pickIndex(i, {}),
    inspect: (lat, lng) => setPin({ lat, lng }),
  };
}
