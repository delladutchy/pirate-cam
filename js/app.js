// Pirate View — wiring: routing, spot/camera switching, data refresh, and the single "selected
// forecast time" that the Score card (its answer, best time, day chips, hour steps and graph), the tide
// card, Ocean Metrics and the maps all share. Page order: beaches → camera → Score → Tide → Weather →
// Ocean Metrics → Map. The page is a glance: every card opens its explanation in a sheet over the page
// (Score: graph, week, why; Tide: chart and times; Ocean Metrics: Waves · Wind · Water; Weather; Map),
// all the same way (ui/sheet.js): tap to open, ✕ to close, back at the same place.
import { cams, camSlug } from './config/cameras.js';
import { spots, spotById, resolveHash } from './config/spots.js';
import { setFeatureOverrides, parseFeatureParam } from './config/features.js';
// Feature flags (js/config/features.js) can be switched for a preview: ?ff=skimSingleEnergy,-windBlend
// (?exp=skim-single is kept as an alias). Nothing is stored; a plain URL always uses the defaults.
try { const q = new URLSearchParams(location.search); setFeatureOverrides({ ...parseFeatureParam(q.get('ff')), ...(q.get('exp') === 'skim-single' ? { skimSingleEnergy: true } : {}) }); } catch { /* no location */ }
import { loadSpotData } from './data/load.js';
import { enableResilience, refreshes, degraded } from './data/http.js';
import { buildConditions } from './engine/conditions.js';
import { renderMedia, createFullscreen } from './ui/camera.js';
import { createTideGraph } from './ui/tidegraph.js';
import { mountScore, updateScore, renderTideCard, renderTideDetail, renderTideAt, scoreTake, renderDetails, timeLabel } from './ui/conditions.js';
import { createSheet } from './ui/sheet.js';
import { sampleAt } from './map/model.js';
import { createDayGraph, band, spanStart } from './ui/daygraph.js';
import { forecastDays } from './engine/days.js';
import { windRelation } from './engine/score.js';
import { skimRangeFor, snapToSkim } from './engine/skim.js';
import { spotOutlook, spotDayBest } from './engine/week.js';
import { createDayCards } from './ui/week.js';
import { renderSel, renderFacts, renderSportMenu, bestText } from './ui/forecastbar.js';
import { SPORTS } from './engine/sports.js';
import { createOceanPanel } from './ui/oceanmetrics.js';
import { createWeatherDashboard } from './ui/wxdash.js';
import { resolveSelection, stepHourTarget } from './engine/timeline.js';
import { recommendFor } from './engine/recommend.js';
import { createOceanMap } from './ocean/oceanmap.js';
import { esc } from './ui/format.js';
import { reducedMotion, countUp } from './ui/motion.js';
import { prefs } from './prefs.js';
import { shops, shopSection } from './config/shops.js';
import { windowQuality } from './engine/recommend.js';
import { MOON } from './ui/format.js';
import { time } from './ui/format.js';

const $ = s => document.querySelector(s);
const camBySlug = Object.fromEntries(cams.map(c => [camSlug(c), c]));
const slugs = Object.keys(camBySlug);
const REFRESH_MS = 10 * 60e3;
// Loading speed (browser only — the server-side archive builds forecasts without any of this):
//  • cached forecast products are drawn at once and refreshed in the background (data/http.js)
//  • a NOAA outage falls back to the last good forecast/tide copy instead of showing nothing
//  • a beach is drawn as soon as its forecast is in; sources still loading after EARLY_MS (usually
//    live observations) fill in when they arrive. The final result is the same as waiting for everything.
const EARLY_MS = 1000;
enableResilience();

// selT: the selected forecast time (Date), or null for "now". explicitNow: the user asked for
// "Now" (the Now buttons) — otherwise, once today's forecast hours are over, the page opens on
// the next day's best time so the Score card, its graph and the tide card all show the same day.
// hidden calibration panel (?calibrate) — loaded only on request, never for normal visitors
const calib = new URLSearchParams(location.search).has('calibrate') ? import('./ui/calibrate.js').then(m => m.mountCalibrate(document.querySelector('#score'))) : null;
// Every visit opens on Skim with the Score card showing the answer and the best time; tapping it opens the
// Score sheet: the conditions behind it, the hour steps, day chips, graph and why. The sport and the graph
// can be changed during the visit; only the Today / Week range is remembered. pcOpen: the Score sheet is open.
const state = { sport: 'skim', spotId: null, cam: null, results: {}, selT: null, explicitNow: false, view: 'forecast',
  graph: { mode: 'score', range: prefs.pirateCast.range === 'day' ? 'day' : '5d' }, pcOpen: false, r5: 0 }; // results[spotId] = conditions | 'error'

// ---------- routing ----------
const VIEWS = { '#favorites': 'favorites', '#shop': 'shop' };
function initialRoute() {
  return (!VIEWS[location.hash] && resolveHash(location.hash, slugs))
    || (prefs.favorite && spotById(prefs.favorite) && resolveHash('#' + prefs.favorite, slugs))
    || resolveHash('#dewey', slugs);
}

function select(spotId, cam) {
  const spot = spotById(spotId);
  const camChoices = spot.cams.length ? spot.cams : spot.nearbyCams || [];
  cam = camChoices.includes(cam) ? cam : camChoices[0];
  const spotChanged = spotId !== state.spotId, camChanged = cam !== state.cam;
  state.spotId = spotId; state.cam = cam;
  if (state.view === 'forecast') history.replaceState(null, '', '#' + (cam === spot.cams[0] || !spot.cams.length ? spot.id : cam));
  if (camChanged) showCamera();
  else if (spotChanged) showCaption(); // same camera, new spot (e.g. Conquest → Dewey): update the caption, never reload the player
  renderSpotNav();
  renderAngles();
  if (spotChanged) { renderConditions(true); ensureLoaded(spotId); updateMap(); }
}

window.addEventListener('hashchange', route);
function route() {
  const v = VIEWS[location.hash];
  if (v) return showView(v);
  const r = resolveHash(location.hash, slugs);
  showView('forecast');
  if (r) select(r.spotId, r.cam);
  else history.replaceState(null, '', '#' + state.spotId);
}

// ---------- views: forecast (default) · favorites · shop ----------
function showView(v) {
  const was = state.view;
  state.view = v;
  document.body.dataset.view = v;
  $('#favView').hidden = v !== 'favorites';
  $('#shopView').hidden = v !== 'shop';
  $('#favNav').toggleAttribute('aria-current', v === 'favorites');
  $('#shopNav').toggleAttribute('aria-current', v === 'shop');
  if (v === 'favorites') renderFavorites();
  if (v === 'shop') renderShop();
  if (v !== was) window.scrollTo(0, 0);
  if (v === 'forecast' && was !== 'forecast') { // layout came back: redraw what measures its width
    const r = current(); if (r) { lastDayKey = ''; setTime(state.selT, { from: 'view' }); if (tideSheet.isOpen) tideGraph.render(r, state.selT || r.now, { force: true }); }
  }
}
// "‹ Forecast" and the logo go back to the forecast of the current beach
document.addEventListener('click', e => {
  const a = e.target.closest('[data-back], #homeLink');
  if (!a) return;
  e.preventDefault();
  location.hash = '#' + state.spotId;
});

// ---------- camera ----------
function showCamera() {
  const c = state.cam && camBySlug[state.cam];
  const media = $('#media');
  if (!c) { media.innerHTML = '<div class="cam-fail"><p>Live camera temporarily unavailable</p></div>'; return; }
  renderMedia(media, c);
  showCaption();
}

function showCaption() {
  const spot = spotById(state.spotId), c = state.cam && camBySlug[state.cam];
  if (!c) return;
  const angle = c.name.replace(/^(Bethany|Inlet) /, ''); // "Dewey Beach" / "Bethany · Ocean" / "Southside · Overview"
  $('.viewer .fs-name').textContent = c.name === spot.fullName || !spot.cams.includes(state.cam) ? c.name : `${spot.name} · ${angle}`;
}

function renderAngles() {
  const spot = spotById(state.spotId);
  const list = spot.cams.length ? spot.cams : spot.nearbyCams || [];
  const el = $('#angles');
  const nearby = !spot.cams.length; // no camera of its own: the borrowed camera stays labelled as nearby
  if (list.length < 2 && !nearby) { el.innerHTML = ''; return; }
  const label = slug => { const n = camBySlug[slug].name; return spot.cams.length ? n.replace(/^(Bethany|Inlet) /, '') : n; };
  el.innerHTML = (nearby ? '<span class="angles-k">Nearby cams</span>' : '') +
    list.map(s => `<button class="angle ${s === state.cam ? 'active' : ''}" data-cam="${s}">${esc(label(s))}</button>`).join('');
}
$('#angles').addEventListener('click', e => { const b = e.target.closest('[data-cam]'); if (b) select(state.spotId, b.dataset.cam); });

// ---------- beach selector: every beach's score at the ONE selected time ----------
// Now → current scores; a forecast time → each beach's score at that time. The time they are for is
// the Score card's label (with its Now button); the row itself carries no second time label.
function chipHTML(s) {
  const r = viewOf(state.results[s.id]);
  let val = `<span class="sv muted">${r === undefined ? '' : '–'}</span>`;
  if (r && r !== 'error' && r.score.reason !== 'not-configured') {
    const x = sampleAt(r.timeline, state.selT), nt = x.skimmable === false; // night: the score, muted, with a moon
    if (x.score != null) val = `<span class="sv tone-${x.tone}${nt ? ' night' : ''}">${nt ? MOON : '<i></i>'}${x.score.toFixed(1)}</span>`;
    else if (r._pending?.length) val = '<span class="sv muted"></span>'; // still loading: no dash yet
  }
  return val;
}
function renderSpotNav() {
  $('#spots').innerHTML = spots.map(s => `<button class="spot ${s.id === state.spotId ? 'active' : ''}" data-spot="${s.id}" aria-label="${esc(s.fullName)}"><span class="sn">${esc(s.name)}</span>${chipHTML(s)}</button>`).join('');
  syncChips();
  renderWeek();
  if (state.view === 'favorites') renderFavorites();
}
/** Refresh the chips' scores for the selected time (cheap: no rebuild). */
function syncChips() {
  for (const b of document.querySelectorAll('#spots .spot')) { const h = chipHTML(spotById(b.dataset.spot)), v = b.querySelector('.sv'); if (v && v.outerHTML !== h) v.outerHTML = h; }
}
$('#spots').addEventListener('click', e => { const b = e.target.closest('[data-spot]'); if (b) select(b.dataset.spot); });

// ---------- conditions ----------
const loading = new Map();   // one load per beach at a time
function ensureLoaded(spotId, force = false) {
  if (loading.has(spotId)) return loading.get(spotId);
  if (!force && state.results[spotId] && state.results[spotId] !== 'error') return Promise.resolve();
  const p = loadSpot(spotId).finally(() => loading.delete(spotId));
  loading.set(spotId, p);
  return p;
}
async function loadSpot(spotId) {
  const spot = spotById(spotId);
  // another beach only changes its own score on its button (updated in place, not a rebuild of the row and
  // the day cards under the viewer's finger) and on the map
  const show = () => {
    if (spotId === state.spotId) { renderSpotNav(); renderConditions(); }
    else { syncChips(); updateMap(); if (state.view === 'favorites') renderFavorites(); }
  };
  const build = data => (Object.values(data.status).some(Boolean) ? buildConditions(spot, data) : 'error');
  const hasComplete = () => { const r = state.results[spotId]; return r && r !== 'error' && !r._pending; };
  const onPartial = d => {
    if (hasComplete()) return;          // never replace a complete result with a partial one
    const r = buildConditions(spot, d); r._pending = d.pending;
    state.results[spotId] = r; show();
  };
  try {
    state.results[spotId] = build(await loadSpotData(spot, { afterMs: EARLY_MS, onPartial }));
  } catch (err) {
    console.warn('conditions failed', spotId, err);
    state.results[spotId] = 'error';
  }
  show();
  // stale-while-revalidate: cached forecast copies drawn above are being refreshed — redraw once they land
  const pending = refreshes();
  if (pending.length) {
    await Promise.allSettled(pending);
    try { const r = build(await loadSpotData(spot)); if (r !== 'error') { state.results[spotId] = r; show(); } } catch {}
  }
}

// ---------- the ONE shared selected time ----------
// state.selT is the exact selected time (null = now). Weather/score come from the nearest
// real forecast sample (15-min steps from hourly NWS values — nothing is interpolated);
// the tide, which is a continuous NOAA-predicted curve, follows the exact time.
function current() { const r = state.results[state.spotId]; return r && r !== 'error' ? viewOf(r) : null; }

// ---------- sport view: Skim (the Pirate Score) · Body · Surf ----------
// Display only. Every timeline sample already carries all three ratings (engine/sports.js); choosing
// Body or Surf shows that sport's EXISTING score wherever the Pirate Score is shown (the Score card,
// day cards, beach chips, maps). Nothing is recomputed by a scoring engine; the skim result
// and everything else (tide, wind, waves, Ocean Metrics) is the same object underneath.
const views = { body: new WeakMap(), surf: new WeakMap() };
function viewOf(r) {
  const k = state.sport;
  if (!r || r === 'error' || k === 'skim') return r;
  let v = views[k].get(r);
  if (v) return v;
  const pick = x => { const q = x.sports?.[k]; return { ...x, score: q?.score ?? null, label: q?.label ?? null, tone: q?.tone ?? null, confidence: q?.confidence ?? null, reasons: q?.reasons || [], factors: null, weights: null }; };
  v = Object.create(r);
  v.timeline = r.timeline.map(pick);
  const rated = r.score.reason !== 'not-configured' && r.timeline.some(x => x.sports?.[k]);
  v.score = { ...r.score, ...pick(r.timeline[0]), reason: rated ? r.score.reason : 'not-configured' };
  v._days = null; v.dayWindows = null; v.sport = k;
  views[k].set(r, v);
  return v;
}
const viewResults = () => Object.fromEntries(Object.entries(state.results).map(([id, r]) => [id, viewOf(r)]));
function renderSportBar() {
  const r = state.results[state.spotId], ok = r && r !== 'error';
  renderSportMenu($('#sportBtn'), $('#sportMenu'), ok ? sampleAt(r.timeline, state.selT) : null, state.sport);
  const t = `${(SPORTS.find(x => x.key === state.sport) || SPORTS[0]).name} Score`;
  if ($('#scoreTitle').textContent !== t) $('#scoreTitle').textContent = t;
}
// the compact sport dropdown at the start of the beach row (for this visit only: every visit opens on Skim)
function sportMenu(open) { $('#sportMenu').hidden = !open; $('#sportBtn').setAttribute('aria-expanded', String(open)); }
$('#sportBtn').addEventListener('click', () => sportMenu($('#sportMenu').hidden));
$('#sportMenu').addEventListener('click', e => {
  const b = e.target.closest('[data-sport]'); if (!b) return;
  sportMenu(false);
  if (b.dataset.sport === state.sport) return;
  state.sport = b.dataset.sport;
  lastDayKey = ''; renderSpotNav(); renderConditions();
});
document.addEventListener('pointerdown', e => { if (!$('#sportMenu').hidden && !e.target.closest('#sportPick')) sportMenu(false); });
// iOS Safari shows a control's :active (pressed) look only when the page listens for touches
document.addEventListener('touchstart', () => {}, { passive: true });
// focus rings on the page's controls only for keyboard use: a finger that closes a sheet gets focus back on
// what it tapped (for VoiceOver and keys) without a ring drawn around it
addEventListener('keydown', e => { if (e.key === 'Tab') document.documentElement.classList.add('kbd'); }, true);
addEventListener('pointerdown', () => document.documentElement.classList.remove('kbd'), true);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sportMenu').hidden) { sportMenu(false); $('#sportBtn').focus(); } });

/** Days + each day's skim window and DAY'S BEST, computed once per loaded result. The same
 *  spotDayBest feeds the weekly outlook, so a day chip lands exactly on the graph's BEST.
 *  (Go/Wait keeps using bestWindow: the earliest good-enough opportunity.) */
function dayInfo(r) {
  if (!r._days) {
    r._days = forecastDays(r.timeline, r.now);
    const HOUR = 3600e3, nowHour = Math.floor(r.now / HOUR) * HOUR;
    for (const d of r._days) {
      d.hours = skimRangeFor(d, r.hours); // useful hours, scored: 1 h before sunrise → 1 h after sunset
      // what the forecast graph shows: the whole day (today from the current hour — earlier
      // forecast data isn't kept, and is never made up)
      d.view = { start: new Date(d.index === 0 ? Math.max(d.start.getTime(), nowHour) : d.start.getTime()), end: d.end };
    }
    r.dayWindows = r._days.map(d => spotDayBest(r, d));
  }
  return r._days;
}
const dayOf = (r, t) => dayInfo(r).find(d => t >= d.start && t < d.end) || dayInfo(r)[0];
/** The day the Score card and its graph show: always the day of the selected time
 *  ("Now" → today), so the graph, the tide card and the score card never disagree. */
function viewDay(r, t) {
  return t ? dayOf(r, t) : dayInfo(r)[0];
}
/** When "Now" wasn't asked for and little or nothing of today's PirateCast hours is left (under
 *  2 h, so today's graph would be almost empty — past forecast data isn't kept, and is never made
 *  up), the page opens on the next day's best time (or its first step). Now still shows today. */
const LATE_MS = 2 * 3600e3;
function autoTime(r) {
  const days = dayInfo(r);
  if (state.explicitNow || !days[0].hours || days[0].hours.end - r.now >= LATE_MS) return null;
  const next = days.find(d => d.index > 0 && d.hours);
  if (!next) return null;
  const w = r.dayWindows[next.index];
  return w?.bestT || snapToSkim(next.hours.start, r.hours, { dir: 1, min: r.now });
}

/** What the forecast graph spans: the selected day, or 5 days that include it (the 5-day
 *  window only moves when the selection leaves it). */
function graphRange(r, day) {
  if (state.graph.range !== '5d' || !state.pcOpen) return day.view; // compact: the viewed day, hour by hour
  const days = dayInfo(r), n = Math.min(5, days.length);
  let k = state.r5;
  if (day.index < k || day.index > k + n - 1) k = Math.max(0, Math.min(day.index, days.length - n));
  state.r5 = k;
  return { start: days[k].view.start, end: days[k + n - 1].end };
}
function syncPcControls() {
  for (const b of document.querySelectorAll('[data-pc]')) { const [k, v] = b.dataset.pc.split(':'); b.setAttribute('aria-pressed', state.graph[k] === v); }
  $('.wv-legend').hidden = state.graph.mode !== 'waves';
  $('.dg-legend').hidden = state.graph.mode === 'waves';
}
document.querySelector('.pc-ctl').addEventListener('click', e => {
  const b = e.target.closest('[data-pc]'); if (!b) return;
  const [k, v] = b.dataset.pc.split(':');
  if (state.graph[k] === v) return;
  state.graph[k] = v; prefs.pirateCast = { range: state.graph.range };
  syncPcControls(); lastDayKey = ''; setTime(state.selT, { from: 'view' });
});
for (const id of ['#pcNow', '#sdNow', '#tdNow']) $(id).addEventListener('click', () => setTime(null, { from: 'now' }));
// The Score card's hour steps (beside the selected time, while its forecast is open): one whole hour earlier / later. Earlier than the
// current hour is Now; the day cards change day, the hourly weather and the graph pick any hour.
function stepHour(dir) {
  const r = current(); if (!r) return;
  const t = stepHourTarget({ sel: state.selT, now: r.now, end: r.timeline.at(-1).t, dir });
  if (t === undefined) return;
  setTime(t, { from: t ? 'step' : 'now' });
}
for (const p of ['sd', 'td']) { $(`#${p}Prev`).addEventListener('click', () => stepHour(-1)); $(`#${p}Next`).addEventListener('click', () => stepHour(1)); }
function syncSteps(r) {
  const prev = !r || !state.selT, next = !r || stepHourTarget({ sel: state.selT, now: r.now, end: r.timeline.at(-1).t, dir: 1 }) === undefined;
  for (const p of ['sd', 'td']) { $(`#${p}Prev`).disabled = prev; $(`#${p}Next`).disabled = next; }
}

// ---------- the sheets the cards open: Score, Tide, Ocean Metrics (Weather and the Map make their own) ----------
// Each sheet takes its content from the page's hidden source (index.html .sh-src) once, at start; what is in a
// closed sheet is not drawn (the graphs, the tide chart, the Ocean Metrics dashboard) until it opens.
const scoreSheet = createSheet({ cls: 'sheet-wx sheet-glance', label: 'Skim Score' });
const tideSheet = createSheet({ cls: 'sheet-wx sheet-glance', label: 'Tide' });
const omSheet = createSheet({ cls: 'sheet-wx sheet-glance sheet-om', label: 'Ocean Metrics' });
const srcSheet = createSheet({ cls: 'sheet-wx sheet-glance', label: 'Sources' });
srcSheet.body.appendChild($('#srcDetail'));
$('#srcOpen').addEventListener('click', e => srcSheet.open(e.currentTarget, { title: 'Sources', sub: '', anchor: $('footer.help') }));
scoreSheet.body.appendChild($('#scoreDetail'));
tideSheet.body.appendChild($('#tideDetail'));
omSheet.body.appendChild($('#oceanMetrics'));
$('.sh-src').remove();
const spotName = () => spotById(state.spotId)?.fullName || '';
const whenText = () => { const r = current(); return r ? timeLabel(state.selT, r) : 'Now'; };
// Under each sheet's title, always in view while its content scrolls: the beach, and the day and time
// everything in it is for ("Now · 3:12 PM", "Today 6 PM", "Tomorrow 9 AM", "Fri 9 AM").
const NYK = d => d.toLocaleDateString('en-US', { timeZone: 'America/New_York' });
function whenWords(t) {
  if (!t) return `Now · ${time(new Date())}`;
  const k = NYK(t), now = new Date(), day = k === NYK(now) ? 'Today' : k === NYK(new Date(+now + 864e5)) ? 'Tomorrow' : t.toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' });
  return `${day} ${t.getMinutes() ? time(t) : time(t).replace(':00', '')}`;
}
const sheetSub = () => ({ html: `<b class="sh-beach">${esc(spotName())}</b><span class="sh-when${state.selT ? ' is-sel' : ''}">${state.selT ? '' : '<i class="pc-live" aria-hidden="true"></i>'}${esc(whenWords(state.selT))}</span>` });
function sheetSubs() {
  const s = sheetSub();
  if (scoreSheet.isOpen) scoreSheet.setTitle($('#scoreTitle').textContent, s);
  if (tideSheet.isOpen) tideSheet.setTitle('Tide', s);
  if (omSheet.isOpen) omSheet.setTitle(oceanPanel.title || 'Ocean Metrics', s);
}
function openScore(from) {
  state.pcOpen = true;
  scoreSheet.open(from, { title: $('#scoreTitle').textContent, sub: sheetSub(), anchor: $('#scorePanel'), focus: () => $('#scoreOpen') });
  const r = current(); if (r) { lastDayKey = ''; setTime(state.selT, { from: 'view' }); markWeek(); }
}
scoreSheet.on('closed', () => { state.pcOpen = false; });
$('#scoreOpen').addEventListener('click', e => {
  // a tap on the card's graph opens the details at the time tapped (the whole card is one button over it)
  const g = e.detail ? $('#cardGraph svg') : null, b = g?.getBoundingClientRect();
  if (b && e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom) { const t = cardGraph.timeAt(e.clientX); if (t) setTime(t, { from: 'graph' }); }
  openScore(e.currentTarget);
});
// the best time: on the card it opens the Score sheet at that time; in the sheet it goes there
$('#pcSel').addEventListener('click', e => {
  const b = e.target.closest('.sx-best'); if (!b || b.disabled || !b.dataset.t) return;
  setTime(new Date(+b.dataset.t), { from: 'week' });
  openScore($('#scoreOpen'));
});
$('#sdSel').addEventListener('click', e => {
  const b = e.target.closest('.sx-best'); if (!b || b.disabled || !b.dataset.t) return;
  setTime(new Date(+b.dataset.t), { from: 'week' });
});
function openTide(from) {
  tideSheet.open(from, { title: 'Tide', sub: sheetSub(), anchor: $('#tidePanel'), focus: () => $('#tideOpen') });
  sheetSubs();
  const r = current(); if (r) { tideGraph.render(r, state.selT || r.now, { force: true }); setTime(state.selT, { from: 'view' }); }
}
$('#tideOpen').addEventListener('click', e => openTide(e.currentTarget));
function openOcean(part, from) {
  omSheet.open(from, { title: 'Ocean Metrics', sub: sheetSub(), anchor: $('#metricsPanel'), focus: () => $(`#omTiles [data-om="${part}"]`) });
  oceanPanel.show(part);
}
/** The best time the Score card offers. Now on Skim: the window the Go/Wait verdict is about (the
 *  earliest good-enough opportunity within 3 days), so the verdict and the best time agree. Otherwise
 *  the selected day's best (Now: the rest of today, else the next day that has one). When that best is
 *  still POOR, the first later day with a better complete forecast is offered instead ("Better"), so
 *  the card always answers "when?" — or the poor best stays when nothing better is forecast. */
function bestFor(r, t, day) {
  const g = r.window, at = +(t || r.now);
  let w = !t && state.sport === 'skim' && g?.start && windowQuality(g) ? g : r.dayWindows[day.index];
  if (!t && !w?.start) w = r.dayWindows.find((x, i) => i > day.index && x?.start);
  if (!w?.start) return null;
  if (windowQuality(w) === 'poor') {
    const nx = r.dayWindows.find((x, i) => i > day.index && x?.start && x.complete && +x.bestT > at && windowQuality(x) !== 'poor');
    if (nx) return { ...nx, better: true };
  }
  return w;
}
syncPcControls();

let lastDayKey = '';
// The Score card's graph: the next three days, always on the page. Its box is already its final height (.sx-graph).
// The first drawing waits for the camera's start (its page loaded, or its stream playing; 4 s at most) and then an idle
// moment: in Safari the provider's player shares this page's main thread, and ~10–25 ms of drawing (4× slower CPU)
// in the middle of its start would be time added to the first picture.
let cardKey = '', cardReady = false, cardIdle = 0;
function scheduleCard() {
  if (cardReady || cardIdle) return;
  const go = () => { cardIdle = window.requestIdleCallback ? requestIdleCallback(drawCard, { timeout: 1500 }) : setTimeout(drawCard, 300); };
  const started = () => /^(loaded|playing)$/.test($('#media').dataset.camState || '');
  if (started()) return go();
  cardIdle = -1;
  const mo = new MutationObserver(() => { if (started()) { mo.disconnect(); clearTimeout(fb); go(); } });
  mo.observe($('#media'), { attributes: true, attributeFilter: ['data-cam-state'] });
  const fb = setTimeout(() => { mo.disconnect(); go(); }, 4000);
}
function cardSpan(r, day) {
  const days = dayInfo(r), n = Math.min(3, days.length);
  const k = spanStart(viewDay(r, autoTime(r)).index, day.index, days.length, n);   // from the day the card opens on
  return { k, range: { start: days[k].view.start, end: days[k + n - 1].end } };
}
function drawCard({ dragging = false } = {}) {
  cardReady = true;
  const r = current(); if (!r) return;
  const t = state.selT, day = viewDay(r, t), { k, range } = cardSpan(r, day);
  const key = [r.spot.id, state.sport, k, +range.start, +range.end, +r.now, $('#cardGraph').clientWidth].join('|');
  if (key !== cardKey) { cardKey = key; cardGraph.render(r, day, t, range, { days: dayInfo(r), weather: false }); }
  else cardGraph.place(t, dragging, day);
}
function setTime(t, { from = '', dragging = false, step = 0 } = {}) {
  const r = current(); if (!r) return;
  if (from === 'now' || from === 'back') state.explicitNow = true;
  else if (t || step) state.explicitNow = false;
  if (!t && !step) t = autoTime(r);
  // Any forecast time from now to the end of the forecast, day or night (no snapping): every
  // graph and control reports picks here, and everything follows this one value.
  t = resolveSelection({ t, step, current: state.selT, now: r.now, end: r.timeline.at(-1).t }); // null = live now
  if (t && step) { const q = 15 * 60e3, g = new Date(Math.round(t / q) * q); t = g > r.now ? g : t; } // keyboard steps stay on the 15-min forecast grid
  state.selT = t;
  const raw = sampleAt(r.timeline, t);
  // night (outside 1 h before sunrise → 1 h after sunset): the same conditions score, shown as night
  const dayNow = viewDay(r, t);
  const s = { ...raw, night: raw.skimmable === false };
  const label = timeLabel(t, r);
  const tideEng = t && r.tide && r.tide.covers(t) ? r.tide.at(t) : s.tide;
  // displayed tide = the drawn curve (NOAA 6-min predictions where published); events stay NOAA hi/lo
  const tc = r.tideCurve?.at(t || r.now);
  const tideNow = tideEng && tc ? { ...tideEng, height: tc.height, rising: tc.rising, rateFtHr: tc.rateFtHr } : tideEng;
  const shown = { ...s, tide: tideNow };
  const relation = windRelation(r.spot.profile.shoreFacingDeg, s.wind);
  const rec = state.sport === 'skim' ? recommendFor(r, raw, t, r.dayWindows[dayNow.index]) : null; // Go/Wait advice is skim's
  const bw = bestFor(r, t, dayNow);
  const best = bw ? { w: bw, text: bestText(bw, t || r.now, r.now), better: !!bw.better } : null;
  renderSel($('#pcSel'), r, shown, { rec, isNow: !t, best });
  if (cardReady) drawCard({ dragging }); else scheduleCard();
  if (state.pcOpen) {   // the Score sheet
    renderSel($('#sdSel'), r, shown, { rec, isNow: !t, best });
    $('#sdTake').innerHTML = scoreTake(r, shown, { rec, label });
    renderFacts($('#pcFacts'), r, shown, { isNow: !t, relation });
    updateScore($('#score'), r, shown, { isNow: !t, relation, rec });
  }
  if (calib) calib.then(c => c.update(r, r.timeline[0])); // an observation is of NOW: it stores the forecast for now
  renderTideCard($('#tideHead'), r);
  $('#tideOpen').setAttribute('aria-label', `${$('#tideHead').getAttribute('aria-label') || 'Tide'}. Opens the tide chart and times.`);
  renderSportBar();
  // the tide chart (in the Tide sheet) is one continuous multi-day curve under a fixed centre marker: drags
  // follow instantly, other time changes glide there (no rebuilds, also across midnight)
  if (tideSheet.isOpen) {
    tideGraph.render(r, t || r.now, { instant: dragging });
    renderTideDetail({ take: $('#tdTake'), at: $('#tdAt'), days: $('#tdDays'), src: $('#tdSrc') }, r, { selT: t });
  }
  // the forecast graph: rebuilt only when what it spans changes (day, 5-day window, mode, data) —
  // never while a 5-day drag crosses midnight; otherwise only the marker moves
  const day = dayNow, range = graphRange(r, day);
  oceanPanel.render(state.results[state.spotId], sampleAt(state.results[state.spotId].timeline, t), t, { isNow: !t, label, range, dragging });   // Ocean Metrics: same beach, same time, same span
  if (state.pcOpen) { // the graph is drawn only while the forecast is open
    const key = [r.spot.id, state.graph.range === '5d' ? '5d' : day.index, +range.start, +range.end, state.graph.mode, +r.now].join('|');
    if (key !== lastDayKey) { lastDayKey = key; dayGraph.render(r, day, t, range, { mode: state.graph.mode, days: dayInfo(r), weather: false }); }
    else dayGraph.place(t, dragging, day);
  }
  for (const id of ['#dayLabel', '#sdLabel', '#tdLabel']) {
    const dl = $(id), h = t ? esc(label) : '<i class="pc-live" aria-hidden="true"></i>Now';
    if (dl.innerHTML !== h) dl.innerHTML = h;
    dl.classList.toggle('is-live', !t);
  }
  $('#pcDayBtn').textContent = day.label;
  syncChips();
  for (const id of ['#pcNow', '#sdNow', '#tdNow']) $(id).hidden = !t;
  syncSteps(r);
  sheetSubs();
  if (!dragging) { updateMap(); markWeek(); }
  else scheduleMap();
}

// ---------- day chips (the weekly outlook, inside the Score card's forecast) ----------
// One chip per forecast day for the beach being viewed: its best score. A chip selects that day's best
// time; Today returns to live Now.
const dayCards = createDayCards($('#pcDays'), { onPick: pickWeekDay });
let outlook = null;
function renderWeek() {
  const r = current();
  outlook = r ? spotOutlook(r) : null;
  dayCards.render(outlook, { pending: (!r && state.results[state.spotId] === undefined) || !!r?._pending?.length, sel: weekSel()?.dayIndex ?? null, live: !state.selT });
}
function weekSel() {
  const r = current();
  return r ? { dayIndex: viewDay(r, state.selT).index, spotId: state.spotId } : null;
}
function markWeek() { dayCards.mark(weekSel()?.dayIndex ?? null, !state.selT); } // highlight the day being looked at, no rebuild
function pickWeekDay(i) {
  if (i === 0) return setTime(null, { from: 'now' });          // Today: back to live conditions
  const b = outlook?.days[i]?.best; if (!b) return;
  setTime(b.w.bestT, { from: 'week' });
}

// Ocean Metrics: no time control of its own — chart taps report to the shared time like the other graphs.
// Its three readings are on the page; each opens the dashboard (one sheet) at its part.
const oceanPanel = createOceanPanel($('#oceanMetrics'), { onPick: (t, o = {}) => setTime(t, { from: 'graph', dragging: !!o.dragging }),
  tilesEl: $('#omTiles'), whenEl: $('#metricsPanel .omx-when'), isOpen: () => omSheet.isOpen, onOpen: (part, b) => openOcean(part, b), sheet: omSheet, onView: () => sheetSubs() });
// the Weather section after the Tide card: always Now; drawn (and its extra NWS reports fetched) only on screen
const wxDash = createWeatherDashboard($('#weatherPanel'));
const tideGraph = createTideGraph($('#tideGraph'), { onPick: (t, o = {}) => setTime(t, { from: 'graph', dragging: !!o.dragging }),
  onPreview: t => { const r = current(); if (r) renderTideAt($('#tdAt'), r, Math.abs(t - (state.selT || r.now)) < 60e3 ? state.selT : t); } });   // while a finger drags the chart: the level line follows
const oceanMap = createOceanMap($('#oceanPanel'), { onSelectSpot: id => select(id) });
const dayGraph = createDayGraph($('#dayGraph'), { onPick: (t, o = {}) => setTime(t, { from: 'graph', dragging: !!o.dragging, step: o.step || 0 }) });
const cardGraph = createDayGraph($('#cardGraph'), { compact: true });
function updateMap() {
  const r = current();
  const data = { spots, results: viewResults(), spotId: state.spotId, t: state.selT, label: r ? timeLabel(state.selT, r) : 'Now' };
  oceanMap.update(data);
}
let mapT = 0; // while scrubbing, refresh the map at most ~6×/s
function scheduleMap() { if (!mapT) mapT = setTimeout(() => { mapT = 0; updateMap(); }, 160); }

function fadeIn(...els) {
  if (reducedMotion()) return;
  for (const el of els) { el.classList.remove('fadein'); void el.offsetWidth; el.classList.add('fadein'); }
}

function renderConditions(spotSwitch = false) {
  const r = viewOf(state.results[state.spotId]);
  const spot = spotById(state.spotId);
  { const raw = state.results[state.spotId]; wxDash.render(raw && raw !== 'error' ? raw : null, { error: raw === 'error', spot }); }
  document.body.dataset.state = r === undefined ? 'loading' : r === 'error' ? 'error' : 'ready';
  syncFavorite();
  if (r === undefined || r === 'error') {
    $('#score').className = 'score';
    $('#score').innerHTML = '';
    for (const id of ['#tideGraph', '#dayGraph', '#cardGraph']) $(id).innerHTML = ''; cardKey = ''; renderSportBar(); oceanPanel.reset();
    renderTideCard($('#tideHead'), r === 'error' ? { spot } : null); syncSteps(null);
    $('#tideOpen').setAttribute('aria-label', `${$('#tideHead').getAttribute('aria-label') || 'Tide'}. Opens the tide chart and times.`);
    // loading: the Score card keeps its size with quiet placeholders (no "No data", no jump when data lands)
    renderSel($('#pcSel'), null, null, { error: r === 'error' });
    renderFacts($('#pcFacts'), null, null, { error: r === 'error' });
    $('#dayLabel').innerHTML = ''; $('#pcNow').hidden = true;
    renderWeek();
    tideGraph.reset();
    return;
  }
  if (state.selT && state.selT < r.now) state.selT = null;
  const prevScore = spotSwitch ? parseFloat($('#pcSel .sx-num')?.dataset.v) : NaN; // for the spot-switch count-up
  mountScore($('#score'), r);
  tideGraph.reset();
  lastDayKey = ''; cardKey = '';
  setTime(state.selT, { from: 'spot' });     // sync everything to the shared time
  if (spotSwitch) { // count the score card up from the previous spot's score
    const card = $('#pcSel .sx-num'), to = parseFloat(card?.dataset.v);
    countUp([{ el: card, format: v => v.toFixed(1) }], prevScore, to);
  }
  renderDetails($('#score .obs'), r);
  const missing = Object.entries(r.status).filter(([, ok]) => ok === false).map(([k]) => ({ tide: 'tides', wind: 'observed wind', buoy: 'wave buoy', forecast: 'forecast', nwps: 'nearshore wave forecast (no Pirate Score without it)', swell: 'swell directions (wave size less certain)' }[k])).filter(Boolean);
  const wm = r.current.waveModelInfo;
  const late = wm && (wm.fallback || wm.stale) ? ` Nearshore waves: ${wm.fallback ? 'previous NWPS run' : 'NWPS run is late'}.` : '';
  const loadingNow = r._pending?.length ? ' Updating live readings…' : '';
  const hosts = [...degraded()].map(u => { try { return new URL(u, location.href).host; } catch { return ''; } });
  const earlier = [hosts.some(h => h.includes('weather.gov')) && 'forecast', hosts.some(h => h.includes('tidesandcurrents')) && 'tides'].filter(Boolean);
  const copy = earlier.length ? ` NOAA not responding — showing the last ${earlier.join(' and ')} received.` : '';
  $('#score .src').textContent = ((missing.length ? `Temporarily unavailable: ${missing.join(', ')}.` : '') + late + copy + loadingNow).trim();
  if (spotSwitch) fadeIn($('#scorePanel'));
}

// Redraw the graphs only when the WIDTH changes: iPhone Safari fires resize whenever its toolbar
// shows or hides during a scroll, and rebuilding then made the graphs flicker under the finger.
let resizeT, lastW = window.innerWidth;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    if (window.innerWidth === lastW) return;
    lastW = window.innerWidth;
    const r = current(); if (r) { if (tideSheet.isOpen) tideGraph.render(r, state.selT || r.now, { force: true }); lastDayKey = ''; setTime(state.selT, { from: 'resize' }); }
  }, 150);
});


// ---------- full screen: swipe between cameras ----------
// Every camera once, in beach order (Dewey → Bethany's angles → the Inlet → Ocean City), each with
// the beach that owns it. A swipe in full screen moves along this list and selects that beach.
const CAM_ORDER = (() => {
  const seen = new Set(), list = [];
  for (const sp of spots) for (const slug of sp.cams) if (!seen.has(slug) && camBySlug[slug]) {
    seen.add(slug);
    const owner = spots.find(o => o.cams[0] === slug) || sp;
    list.push({ spotId: owner.id, cam: slug });
  }
  return list;
})();
function swipeCam(dir) {
  const i = CAM_ORDER.findIndex(x => x.cam === state.cam);
  const next = CAM_ORDER[((i < 0 ? 0 : i) + dir + CAM_ORDER.length) % CAM_ORDER.length];
  select(next.spotId, next.cam);
}
const camFullscreen = createFullscreen($('.viewer'), $('#fsBtn'), { onSwipe: swipeCam });

// ---------- favorites (this browser only, no account) ----------
const isFav = id => prefs.favorites.includes(id);
function toggleFavorite(id) {
  const f = prefs.favorites;
  prefs.favorites = f.includes(id) ? f.filter(x => x !== id) : [...f, id];
  syncFavorite();
  if (state.view === 'favorites') renderFavorites();
}
function syncFavorite() {
  const on = isFav(state.spotId), b = $('#favBtn'), name = spotById(state.spotId)?.fullName || 'this beach';
  b.setAttribute('aria-pressed', on);
  b.setAttribute('aria-label', on ? `Remove ${name} from Favorites` : `Add ${name} to Favorites`);
  b.title = b.getAttribute('aria-label');
}
$('#favBtn').addEventListener('click', () => toggleFavorite(state.spotId));

const dayName = (d, now) => { const k = x => x.toLocaleDateString('en-US', { timeZone: 'America/New_York' }); return k(d) === k(now) ? 'Today' : k(d) === k(new Date(now.getTime() + 864e5)) ? 'Tomorrow' : d.toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' }); };
/** A provider-supported still for a beach's camera: YouTube's own thumbnail for the Ocean City
 *  streams. Angelcam and DelDOT offer no still image (their players fetch video even when paused),
 *  so those tiles show a quiet camera mark instead — no streams run on this page. */
function camStill(spot) {
  const slug = (spot.cams[0] || spot.nearbyCams?.[0]), c = slug && camBySlug[slug];
  const id = c && c.kind === 'youtube' && c.src.match(/embed\/([\w-]{6,})/)?.[1];
  return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null;
}
const CAMMARK = '<svg class="fv-cam" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10.5l5-3v9l-5-3z"/></svg>';
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6l2.5 5.3 5.8.7-4.3 4 1.1 5.8L12 16.6l-5.1 2.8 1.1-5.8-4.3-4 5.8-.7z"/></svg>';
/** One favorite tile: camera still, name, the score NOW (colour-coded, moon at night), the best
 *  upcoming daylight time, and a filled star that removes it. The whole tile opens the beach. */
function favCard(id) {
  const spot = spotById(id); if (!spot) return '';
  const r = state.results[id];
  let tone = 'none', score = '<span class="fv-num fv-na">…</span>', best = '';
  if (r === 'error') score = '<span class="fv-num fv-na">–</span>';
  else if (r) {
    const n = r.timeline[0], nt = n.skimmable === false;
    if (r.score.reason === 'not-configured') score = '<span class="fv-lbl">Not rated</span>';
    else if (r.score.score != null) { tone = band(r.score.score); /* the graphs' green / amber / red */ score = `<span class="fv-num">${r.score.score.toFixed(1)}</span><span class="fv-lbl">${nt ? MOON : ''}${r.score.label}</span>`; }
    else score = '<span class="fv-num fv-na">–</span>';
    const w = r.window, q = windowQuality(w);
    if (r.score.reason !== 'not-configured' && w && w.start && q) best = `<span class="fv-best band-${band(w.bestScore)}"><span class="k">Best</span> ${w.state === 'now' ? 'now' : dayName(w.bestT, r.now) + ' ' + time(w.bestT)} · <b>${w.bestScore.toFixed(1)}</b></span>`;
  }
  const still = camStill(spot);
  return `<a class="favtile band-${tone}" href="#${id}" data-fav="${id}" aria-label="${esc(spot.fullName)} — open forecast">
    <span class="fv-prev">${still ? `<img src="${esc(still)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : CAMMARK}</span>
    <span class="fv-body"><span class="fv-name">${esc(spot.name)}</span><span class="fv-score">${score}</span>${best}</span>
    <button type="button" class="fv-star" data-remove="${id}" aria-label="Remove ${esc(spot.fullName)} from Favorites" title="Remove from Favorites">${STAR}</button>
  </a>`;
}
function renderFavorites() {
  const ids = prefs.favorites.filter(id => spotById(id));
  const el = $('#favList');
  if (!ids.length) {
    el.innerHTML = `<div class="empty"><p class="empty-h">No favorites yet</p><p>Tap the ☆ under a beach's camera.</p><a href="#" class="pillbtn" data-back>Back to beaches</a></div>`;
    return;
  }
  el.innerHTML = ids.map(favCard).join('');
  for (const img of el.querySelectorAll('.fv-prev img')) img.addEventListener('error', () => { img.parentElement.innerHTML = CAMMARK; }, { once: true });
}
$('#favList').addEventListener('click', e => {
  const x = e.target.closest('[data-remove]');
  if (x) { e.preventDefault(); e.stopPropagation(); toggleFavorite(x.dataset.remove); } // the star never opens the beach
});

// ---------- shop ----------
function renderShop() {
  $('#shopTitle').textContent = shopSection.title;
  $('#shopNote').textContent = shopSection.note;
  // each tile: the shop's logo as the square (on white, as the shops use it), name and town below;
  // a logo that doesn't load leaves a text square with the name
  $('#shopGrid').innerHTML = shops.map(sh => `<a class="shoptile${sh.logo ? ' has-logo' : ''}" href="${esc(sh.url)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(sh.name)}, ${esc(sh.town)} — official website (opens in a new tab)">
    <span class="shop-sq">${sh.logo ? `<img src="${esc(sh.logo)}" alt="${esc(sh.name)} logo" loading="lazy" referrerpolicy="no-referrer">` : ''}<span class="shop-n">${esc(sh.name)}</span></span>
    <span class="shop-cap"><span class="shop-t">${esc(sh.town)}</span><span class="shop-go">Visit site ↗</span></span></a>`).join('');
  for (const img of $('#shopGrid').querySelectorAll('img')) img.addEventListener('error', () => img.closest('.shoptile').classList.remove('has-logo'), { once: true });
}

// the clock in an open sheet's "Now · 3:12 PM" line keeps up (nothing else is redrawn)
setInterval(() => { if (!state.selT && !document.hidden && (scoreSheet.isOpen || tideSheet.isOpen || omSheet.isOpen)) sheetSubs(); }, 30e3);

// Test hook, only with ?debug in the URL.
if (new URLSearchParams(location.search).has('debug')) window.__pv = { state, oceanMap, wxDash, tideGraph, setTime, prefs, get outlook() { return outlook; } };

// ---------- start ----------
const first = initialRoute(), firstView = VIEWS[location.hash] || 'forecast';
state.view = firstView; // before select(): a #favorites / #shop link keeps its address
select(first.spotId, first.cam);
syncFavorite();
showView(firstView);
if (prefs.camOnly) prefs.camOnly = false; // "Cam only" was retired: full screen does that job

// The beach on screen loads first; the other beaches (their scores on the beach buttons and the map) follow
// once it is drawn, one at a time, each when the browser is idle. Started all at once (iPhone Safari has no
// requestIdleCallback: 600 ms after launch) they competed with the first beach and its camera for the network
// and the main thread, and as they share NOAA downloads they finished together: long blocks of work while the
// page and the camera were starting (measured in docs/LAUNCH.md: the longest one about halved with a slow CPU).
const idle = () => new Promise(r => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 2000 }) : setTimeout(r, 250)));
const settled = (p, id) => p.catch(e => console.warn('conditions failed', id, e)); // one beach failing never stops the others
async function loadOthers(force = false) {
  for (const s of spots) if (s.id !== state.spotId) { await idle(); await settled(ensureLoaded(s.id, force), s.id); }
}
settled(ensureLoaded(state.spotId), state.spotId).then(() => loadOthers());

// Ambient refresh — conditions only; the camera is never reloaded.
setInterval(() => {
  if (document.hidden) return;
  settled(ensureLoaded(state.spotId, true), state.spotId).then(() => loadOthers(true));
}, REFRESH_MS);
document.addEventListener('visibilitychange', () => {
  const r = current();
  if (!document.hidden && r && Date.now() - r.now > REFRESH_MS) ensureLoaded(state.spotId, true);
});

