// Live camera player — same behaviour as the original Skim Cams file:
// Angelcam feeds are iframes with the PIRATE VIEW badge; DelDOT feeds are HLS
// <video> played through hls.js (works in Chrome/Firefox/Android/Safari),
// falling back to native HLS when hls.js isn't supported.
// hls.js is now loaded only the first time an HLS camera is opened.
//
// Reliability (js/ui/camsupervisor.js decides, this file carries it out): a failed, frozen or
// stale camera is rebuilt or reloaded on its own, with a status line over the picture, and every
// failure is logged — console "[camera]" lines and window.__pvCamLog (last 200 events). See docs/CAMERAS.md.
import { createCamSupervisor, hlsConfig, POLICY } from './camsupervisor.js';

let hlsLoader = null;

function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (!hlsLoader) {
    hlsLoader = new Promise(resolve => {
      // index.html is still loading it for an Inlet launch camera: wait for that copy, not a second one
      const early = document.querySelector('script[data-early-hls]');
      const s = early && !early.__pvDone ? early : document.createElement('script');
      s.addEventListener('load', () => { if (!window.Hls) { hlsLoader = null; s.remove(); } resolve(window.Hls || null); }); // e.g. a captive portal's page
      // a failed download (e.g. offline for a moment) must not decide the rest of the visit: the next
      // attempt loads it again
      s.addEventListener('error', () => { hlsLoader = null; s.remove(); resolve(null); });
      if (s !== early) { s.src = '/vendor/hls.light.min.js'; document.head.appendChild(s); }
    });
  }
  return hlsLoader;
}

// ---------- diagnostics ----------
const LOG_MAX = 200;
const WARN = new Set(['fatal', 'stall', 'start-timeout', 'load-timeout', 'retry-scheduled', 'waiting-for-network', 'autoplay-blocked']);
const noQuery = u => typeof u === 'string' ? u.split('?')[0] : undefined; // never log stream tokens
function camLog(ev, d) {
  const entry = { t: new Date().toISOString(), ev, ...d };
  try { (window.__pvCamLog ||= []).push(entry); if (window.__pvCamLog.length > LOG_MAX) window.__pvCamLog.splice(0, window.__pvCamLog.length - LOG_MAX); } catch { /* no window */ }
  (WARN.has(ev) ? console.warn : console.info)('[camera]', ev, d);
}

const STATUS_TEXT = {
  connecting: 'Connecting to camera…',
  reconnecting: 'Reconnecting…',
  stalled: 'Waiting for the camera…',
  offline: 'You’re offline — the camera reconnects when the connection is back',
};
const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: id => clearTimeout(id) };
const isAngelcam = c => c.kind === 'iframe' && /(^|\.)angelcam\.com$/.test((() => { try { return new URL(c.src).hostname; } catch { return ''; } })());

// Broadcast-style bug, top-left, sized by CSS to the Angelcam logo underneath
// (that logo scales with the player height: 7% of it, clamped 15–30 px).
const SKULL = '<svg viewBox="0 0 100 100" aria-hidden="true"><g stroke="#fff" stroke-width="9" stroke-linecap="round"><line x1="16" y1="62" x2="84" y2="94"/><line x1="84" y1="62" x2="16" y2="94"/></g><path fill="#fff" d="M50 8c-19 0-32 13-32 30 0 10 5 17 11 21v10c0 3 2 5 5 5h32c3 0 5-2 5-5V59c6-4 11-11 11-21C82 21 69 8 50 8z"/><circle cx="38" cy="40" r="8" fill="#0a0b0c"/><circle cx="62" cy="40" r="8" fill="#0a0b0c"/><path d="M50 50l-5 9h10z" fill="#0a0b0c"/></svg>';
const BUG = `${SKULL}<span>PIRATE VIEW</span>`;

// The "unavailable" panel (after a few failed attempts; retrying continues behind it) and the small
// status line ("Connecting…", "Reconnecting…", offline) over the last picture.
function showStatus(media, state, onRetry) {
  media.dataset.camState = state;
  if (state === 'playing' || state === 'blocked') releaseHeld(media); // live again, or the play button must show
  let fail = media.querySelector('.cam-fail'), line = media.querySelector('.cam-status');
  if (state === 'unavailable') {
    if (!fail) {
      fail = document.createElement('div');
      fail.className = 'cam-fail';
      fail.innerHTML = '<p>Live camera temporarily unavailable</p><p class="cam-fail-sub">Retrying automatically</p><button type="button">Try again</button>';
      fail.querySelector('button').onclick = onRetry;
      media.appendChild(fail);
    }
  } else fail?.remove();
  const text = STATUS_TEXT[state];
  if (text && state !== 'unavailable') {
    if (!line) { line = document.createElement('div'); line.className = 'cam-status'; line.setAttribute('role', 'status'); media.appendChild(line); }
    line.textContent = text; line.dataset.state = state;
  } else line?.remove();
}

// The last picture of a player being rebuilt (or suspended in the background), held on a canvas so a
// reconnect is not a black screen. It is shown greyed out and dimmed under the status line (app.css), never
// as live, and goes as soon as the new player is really playing. Only for <video>: an iframe's picture
// can't be read. If the browser can't draw the video (some native-HLS players), the canvas stays empty and
// the reconnect looks as it did before.
function holdFrame(media, v) {
  if (!v || v.readyState < 2 || !v.videoWidth) return; // nothing on screen: keep any frame already held
  try {
    const cv = media.querySelector('.cam-held') || Object.assign(document.createElement('canvas'), { className: 'cam-held' });
    cv.setAttribute('aria-hidden', 'true');
    cv.width = v.videoWidth; cv.height = v.videoHeight;
    cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
    if (!cv.isConnected) media.appendChild(cv);
  } catch { /* drawing refused: reconnect without a held picture */ }
}
function releaseHeld(media) {
  const cv = media.querySelector('.cam-held');
  if (cv) { cv.width = cv.height = 0; cv.remove(); } // frees the bitmap at once
}

// One live camera on the page at a time: building another, or the same one again, tears this one down.
let current = null;

/** A <video> fed by hls.js (or native HLS on Safari without MSE): every (re)build is a fresh element and,
 *  for hls.js, a fresh instance — so a new Wowza session at the live edge. */
function hlsPlayer(media, c, sup) {
  let video = null, hls = null, gen = 0, userPaused = false, tearing = false;
  const off = new Set();
  const on = (el, ev, fn) => { el.addEventListener(ev, fn); off.add(() => el.removeEventListener(ev, fn)); };
  function teardown(hold = true) { // hold: keep the last picture on screen (a rebuild or suspend, not leaving the camera)
    if (hold) holdFrame(media, video);
    gen++; tearing = true;
    off.forEach(f => f()); off.clear();
    if (hls) { try { hls.destroy(); } catch { /* already gone */ } hls = null; }
    if (video) { try { video.pause(); video.removeAttribute('src'); video.load(); } catch { /* detached */ } video.remove(); video = null; }
    tearing = false; userPaused = false;
  }
  function play() {
    const p = video?.play?.();
    // NotAllowedError → 'blocked', which also drops a held picture so the play button shows. Other refusals
    // (e.g. NotSupportedError while the source is down) are failures the supervisor rebuilds from: the held
    // picture stays.
    if (p && p.catch) p.catch(e => { if (e && e.name === 'NotAllowedError') sup.event('blocked'); });
  }
  async function start() {
    teardown();
    const my = gen;
    const e = video = document.createElement('video'); e.controls = true; e.autoplay = true; e.muted = true; e.playsInline = true;
    media.prepend(e); // under the status line / panel
    // a viewer's own pause (while the page is visible) is not a stall; pauses the browser makes are
    on(e, 'pause', () => { if (!tearing && !document.hidden) userPaused = true; });
    on(e, 'play', () => { userPaused = false; });
    on(e, 'timeupdate', () => sup.event('progress'));
    const Hls = await loadHls();
    if (my !== gen) return; // torn down (another camera, a retry) while hls.js loaded
    if (Hls && Hls.isSupported()) {
      const h = hls = new Hls(hlsConfig());
      h.on(Hls.Events.ERROR, (_, d) => {
        const info = { type: d.type, details: d.details, code: d.response?.code, url: noQuery(d.url || d.frag?.url || d.context?.url) };
        if (!d.fatal) { console.debug('[camera] hls non-fatal', c.name, info); return; }
        sup.event('fatal', info);
      });
      h.on(Hls.Events.MANIFEST_PARSED, () => { if (my === gen) play(); });
      h.loadSource(c.src); h.attachMedia(e);
    } else if ((Hls || !(window.MediaSource || window.ManagedMediaSource)) && e.canPlayType('application/vnd.apple.mpegurl')) {
      // native HLS only where hls.js can't run (older iPhones): a failed hls.js download is retried instead
      on(e, 'error', () => sup.event('fatal', { type: 'networkError', details: 'nativeError', code: e.error?.code }));
      e.src = c.src; play();
    } else {
      sup.event('fatal', { type: 'otherError', details: 'hlsjsUnavailable' }); // hls.js failed to load: retried by the rebuild
    }
  }
  return {
    start, stop: hold => teardown(hold !== false),
    recoverMedia: () => { if (hls) { holdFrame(media, video); hls.recoverMediaError(); play(); } else start(); },
    jumpToLive() {
      if (!video) return;
      const live = hls?.liveSyncPosition ?? (video.seekable?.length ? video.seekable.end(video.seekable.length - 1) - 3 : null);
      if (Number.isFinite(live) && live > video.currentTime + 1) video.currentTime = live;
      play();
    },
    resume: play,
    reload: start,
    sample: () => video ? { t: video.currentTime, paused: userPaused } : { t: null, paused: false },
  };
}

/** Angelcam (with our badge) and YouTube iframes. The page can't see their picture; it can only reload them. */
function framePlayer(media, c, sup, early = null) {
  let frame = null;
  function start() {
    if (early) { adopt(early); early = null; return; }
    frame?.remove();
    const e = frame = document.createElement('iframe'); e.src = c.src;
    if (c.kind === 'youtube') {
      // YouTube's own embed player, unmodified (no overlay on its branding). YouTube needs the
      // referrer to identify the embedding site.
      e.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture'; e.allowFullscreen = true;
      e.referrerPolicy = 'strict-origin-when-cross-origin';
      e.title = `${c.name} live camera (YouTube)`;
    } else {
      e.allow = 'autoplay; fullscreen; picture-in-picture'; e.allowFullscreen = true;
      e.title = `${c.name} live camera`;
    }
    // Until the provider's page has loaded, its document paints white (Angelcam and YouTube; seen at launch and on
    // switching in iOS Safari): a black cover keeps the camera area dark, under the status line. It goes on load
    // (measured 0.3–0.6 s before the first picture), or after 3 s at the latest. A cover, not a hidden iframe: a
    // hidden player may count as invisible to the browser's autoplay rules.
    const cover = media.querySelector('.cam-cover') || Object.assign(document.createElement('div'), { className: 'cam-cover' });
    if (!cover.isConnected) media.appendChild(cover);
    const uncover = () => { if (frame === e) cover.remove(); };
    setTimeout(uncover, 3000);
    e.addEventListener('load', () => { uncover(); if (frame === e) sup.event('loaded'); }, { once: true });
    media.prepend(e);
    addBug();
  }
  function addBug() {
    if (c.kind !== 'youtube' && !media.querySelector('.pv-bug')) {
      const bug = document.createElement('div');
      bug.className = 'pv-bug';
      bug.innerHTML = BUG;
      media.appendChild(bug);
    }
  }
  // The player index.html started before this code loaded (same camera): kept as it is, loading or loaded —
  // moving or rebuilding an iframe would load the provider's page again.
  function adopt(e) {
    frame = e;
    e.removeAttribute('data-early');
    e.title = c.kind === 'youtube' ? `${c.name} live camera (YouTube)` : `${c.name} live camera`;
    media.__pvAdopted = true;
    const cover = media.querySelector('.cam-cover');
    const uncover = () => { if (frame === e) cover?.remove(); };
    if (e.__pvLoaded) { uncover(); setTimeout(() => { if (frame === e) sup.event('loaded'); }, 0); }
    else {
      setTimeout(uncover, 3000);
      e.addEventListener('load', () => { uncover(); if (frame === e) sup.event('loaded'); }, { once: true });
    }
    addBug();
  }
  return { start, reload: start, stop: () => { frame?.remove(); frame = null; }, recoverMedia() {}, jumpToLive() {}, resume() {}, sample: () => null };
}

export function renderMedia(media, c) {
  // the first camera may already be playing: started by index.html for this same camera
  const early = !current && c.kind !== 'hls' ? [...media.querySelectorAll('iframe[data-early]')].find(f => f.getAttribute('src') === c.src) || null : null;
  current?.destroy(); current = null;
  if (early) { for (const n of [...media.children]) if (n !== early && !n.classList.contains('cam-cover')) n.remove(); }
  else media.innerHTML = '';
  media.dataset.kind = c.kind; // which player is showing (decides whether our full-screen button is needed)
  const video = c.kind === 'hls';
  let player = null;
  const act = {
    start: () => player.start(), stop: () => player.stop(), recoverMedia: () => player.recoverMedia(),
    jumpToLive: () => player.jumpToLive(), resume: () => player.resume(), reload: () => player.reload(),
    sample: () => player.sample(),
    status: s => {
      showStatus(media, s, () => sup.event('retry'));
      // an Angelcam / YouTube camera's page has loaded: once its first picture is surely in (even on a slow connection,
      // where a first 6 s segment takes ~6–10 s), hls.js into the cache for a later switch to the Inlet
      if (s === 'loaded' && !video) setTimeout(warmHls, WARM_HLS_AFTER_LOAD_MS);
    },
  };
  const sup = createCamSupervisor({
    kind: video ? 'hls' : 'iframe', name: c.name, clock: realClock, act, log: camLog,
    visible: () => !document.hidden, online: () => navigator.onLine !== false,
    maxAgeMs: isAngelcam(c) ? POLICY.angelcamMaxAgeMs : null,
  });
  player = video ? hlsPlayer(media, c, sup) : framePlayer(media, c, sup, early);
  const me = current = { sup, destroy() { sup.destroy(); player.stop(false); if (current === me) current = null; } };
  sup.begin();
}

/** hls.js fetched into the browser's cache when the page is idle, so a later switch to an Inlet camera doesn't wait
 *  for its download (~125 KB compressed; vercel.json caches /vendor/ for a day). Measured on a slow phone-like
 *  connection, switching from Dewey to Southside: hls.js took ~0.45 s after the tap before the stream could even
 *  be asked for. Fetched, not run: no script work on the page, and never a stream. */
// Not sooner: 3 s after the page's load it landed in the middle of Bethany South's first segment on a 4 Mbps connection and
// put its first picture 0.6 s later. Not at all when the browser asks to save data.
export const WARM_HLS_AFTER_LOAD_MS = 12e3;
let hlsWarmed = false;
export function warmHls() {
  if (hlsWarmed || window.Hls || hlsLoader || navigator.connection?.saveData) return;
  hlsWarmed = true;
  const go = () => { try { fetch('/vendor/hls.light.min.js', { priority: 'low' }).catch(() => { hlsWarmed = false; }); } catch { hlsWarmed = false; } };
  if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 5000 }); else setTimeout(go, 500);
}

// The page's own signals, passed to whichever camera is showing.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => current?.sup.event(document.hidden ? 'hidden' : 'visible'));
  window.addEventListener('online', () => current?.sup.event('online'));
  window.addEventListener('offline', () => current?.sup.event('offline'));
  window.addEventListener('pageshow', e => { if (e.persisted) current?.sup.event('wake'); }); // back/forward cache
}

// ---------- full screen ----------
// Pirate View's own full screen (the expand icon under the camera): the camera fills the screen
// — the browser's Fullscreen API where it exists (desktop, Android, iPad), the whole window on
// iPhone (no Fullscreen API for page elements there; rotate for the largest picture). Inside it,
// swipe left / right (or ‹ ›, or the arrow keys) to move to the next or previous camera; a slim
// bar shows the beach. The bottom strip is left to the player, so its own controls still work.
// Providers' own players and full-screen buttons are untouched (their full screen can't see our
// swipes). Exit with ✕, the expand icon or Escape.
const EXPAND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
const COLLAPSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';

export function createFullscreen(viewer, button, { onSwipe = () => {} } = {}) {
  const doc = document;
  const elementFs = !!(viewer.requestFullscreen || viewer.webkitRequestFullscreen) && !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
  const fsEl = () => doc.fullscreenElement || doc.webkitFullscreenElement;
  const isActive = () => viewer.classList.contains('is-fs');

  function mark(on) {
    viewer.classList.toggle('is-fs', on);
    viewer.classList.toggle('pseudo-fs', on && !(fsEl() === viewer));
    doc.documentElement.classList.toggle('pseudo-fs-on', on && !(fsEl() === viewer));
    button.innerHTML = on ? COLLAPSE : EXPAND;
    button.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
    button.title = button.getAttribute('aria-label');
  }
  async function set(on) {
    if (on) {
      if (elementFs) { try { await (viewer.requestFullscreen ? viewer.requestFullscreen() : viewer.webkitRequestFullscreen()); } catch { /* refused: fill the window instead */ } }
      mark(true);
    } else {
      if (fsEl() === viewer) { try { await (doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen()); } catch { /* already out */ } }
      mark(false);
    }
  }
  const onFsChange = () => { if (isActive() && fsEl() !== viewer && !viewer.classList.contains('pseudo-fs')) mark(false); };
  doc.addEventListener('fullscreenchange', onFsChange); doc.addEventListener('webkitfullscreenchange', onFsChange);
  button.addEventListener('click', () => set(!isActive()));
  viewer.querySelector('.fs-exit')?.addEventListener('click', () => set(false));
  viewer.querySelector('.fs-prev')?.addEventListener('click', () => onSwipe(-1));
  viewer.querySelector('.fs-next')?.addEventListener('click', () => onSwipe(1));
  doc.addEventListener('keydown', e => {
    if (!isActive()) return;
    if (e.key === 'Escape') { set(false); e.stopImmediatePropagation(); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); onSwipe(e.key === 'ArrowRight' ? 1 : -1); }
  });
  // swipe: a deliberate sideways stroke on the picture (not the player's bottom control strip)
  const layer = viewer.querySelector('.fs-swipe');
  let start = null;
  layer?.addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId }; layer.setPointerCapture?.(e.pointerId); });
  layer?.addEventListener('pointerup', e => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y, dt = performance.now() - start.t; start = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 900) onSwipe(dx < 0 ? 1 : -1); // finger moves left → next
    else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) viewer.classList.toggle('fs-bar-hidden'); // a tap shows / hides the bar
  });
  layer?.addEventListener('pointercancel', () => { start = null; });
  mark(false);
  return { active: isActive, exit: () => set(false), enter: () => set(true) };
}
