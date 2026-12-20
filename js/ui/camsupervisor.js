// Live-camera supervisor: decides when a camera player is rebuilt, recovered in place, sent back to the
// live edge, reloaded, or reported as unavailable. Pure logic — js/ui/camera.js feeds it player events
// and carries out its actions; tests/camera.test.mjs drives it with a fake clock.
//
// Root causes it addresses (measured, see docs/CAMERAS.md):
//  • any fatal hls.js error (a DelDOT outage of a few seconds) left "temporarily unavailable" up for good;
//  • a picture that freezes without an error (stalled live edge, hanging download, sleep / wake) was
//    never noticed;
//  • Angelcam's embed carries a stream token that expires 2 h after the iframe loads, and Angelcam's own
//    page only reloads when the camera is reported offline; once expired the stream answers 401 (whether
//    Angelcam's player renews it through the server's redirects is unverified, so it is reloaded at 100 min);
//  • nothing reacted to the network coming back, the page coming back from the background, or a sleep.

export const POLICY = {
  tickMs: 2000,               // watchdog period (also detects a sleeping device: the clock jumps)
  wakeGapMs: 30e3,            // a tick this late means the device slept or the page was frozen
  startTimeoutMs: 20e3,       // no moving picture this long after a (re)build → rebuild
  stillMs: 4000,              // picture not moving this long while it should play → "stalled" status, so a frozen
                              // picture is not taken for live (shorter rebuffers pass without a message)
  stallMs: 20e3,              // picture not moving this long while it should play → jump to live, then rebuild
                              // (DelDOT's live edge was measured standing still for up to ~40 s)
  healthyMs: 10e3,            // real playback this long resets the back-off
  blipMs: 5000,               // offline shorter than this: an iframe player is left alone
  unavailableAfter: 3,        // consecutive failed attempts before the "unavailable" panel (retries continue)
  mediaRecoveriesMax: 2,      // in-place media-error recoveries before a rebuild
  mediaRecoveryWindowMs: 60e3,
  hiddenSuspendMs: 30e3,      // a page hidden this long stops downloading video
  iframeStaleMs: 10 * 60e3,   // an iframe player hidden this long is reloaded on return
  iframeLoadTimeoutMs: 30e3,  // an iframe that never loads is reloaded
  angelcamMaxAgeMs: 100 * 60e3, // Angelcam stream tokens live 2 h (measured: exp − iat = 7200 s)
};

const DELAYS = [1000, 2000, 4000, 8000, 15000];
/** Back-off before reconnect attempt n (0-based): 1 s, 2 s, 4 s, 8 s, then every 15 s (two small
 *  playlist requests — a returning feed is back on screen within ~15 s). */
export const retryDelay = n => DELAYS[Math.min(Math.max(0, n | 0), DELAYS.length - 1)];

/** hls.js settings for DelDOT's Wowza streams: a ~25–30 s live window, segments up to 29 s long. */
export function hlsConfig() {
  return {
    liveDurationInfinity: true,
    backBufferLength: 30,               // default Infinity keeps every played second in memory
    // Falling behind the live window (sleep, slow network) is handled by the supervisor's stall watchdog
    // (jump to live, then rebuild): hls.js's latency limit counts target durations (up to 29 s here), which is
    // longer than DelDOT's whole live window, so it would never trigger.
    // hls.js replaces (does not merge) a given fragLoadPolicy, so it is complete here.
    fragLoadPolicy: { default: {        // default: 10 s to first byte, 120 s in all
      maxTimeToFirstByteMs: 8000,       // a server that stops answering fails in seconds…
      maxLoadTimeMs: 45000,             // …but a slow, working download of a 29 s segment is never cut off
      timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
      errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 4000 } } },
  };
}


/**
 * kind: 'hls' (hls.js or native <video>) or 'iframe' (Angelcam / YouTube — the page cannot see their picture).
 * act: { start, stop, recoverMedia, jumpToLive, resume, reload, status(state), sample() → {t, paused} }
 * states: connecting, playing, stalled, reconnecting, unavailable, offline, paused, blocked, loaded
 * clock: { now, setTimeout, clearTimeout }; visible() / online(): the page's current state.
 * status states: connecting · playing · reconnecting · unavailable · offline · paused (hidden) · blocked · loaded (iframe)
 *
 * Three independent timers: the watchdog tick, the reconnect back-off, and the hidden-page grace period.
 */
export function createCamSupervisor({ kind, name = '', clock, act, log = () => {}, visible = () => true, online = () => true, maxAgeMs = null, policy = {} }) {
  const P = { ...POLICY, ...policy };
  const isVideo = kind !== 'iframe';
  let dead = false, state = 'idle', failures = 0;
  let tickTimer = null, retryTimer = null, hiddenTimer = null, lastTick = 0;
  // video: last sample, last real movement, when the current stretch of playing began
  let lastT = null, lastSampleAt = 0, lastMoveAt = 0, playingSince = 0, everPlayed = false, jumped = false, blocked = false;
  let builtAt = 0, mediaRecoveries = [], suspended = false, needsRebuild = false; // needsRebuild: the player failed while offline
  let hiddenAt = null, wasPlaying = false, offlineAt = null;
  let loadedAt = null, refreshDue = false; // iframe

  const L = (ev, d = {}) => log(ev, { cam: name, kind, ...d });
  const setStatus = s => { if (state === s) return; state = s; act.status(s); };
  const clear = t => { if (t) clock.clearTimeout(t); return null; };
  const isOffline = () => state === 'offline' && !online();

  // ---------- watchdog ----------
  function tick() {
    tickTimer = null;
    if (dead) return;
    const now = clock.now(), gap = now - lastTick; lastTick = now;
    schedTick();
    if (gap > P.wakeGapMs && visible()) { L('wake', { gapMs: gap }); onWake(); return; }
    if (suspended || retryTimer) return;
    if (isVideo) watchVideo(now); else watchFrame(now);
    if (state === 'offline' && online()) handlers.online(); // the 'online' event never came
  }
  const schedTick = () => { if (!tickTimer && !dead) tickTimer = clock.setTimeout(tick, P.tickMs); };

  /** Real playback: time advances at about the wall-clock rate. A seek (ours to the live edge, hls.js's
   *  start position) moves currentTime at once and is not playback. */
  function sample(now) {
    const s = act.sample() || {};
    const t = Number.isFinite(s.t) ? s.t : null;
    const wall = (now - lastSampleAt) / 1000;
    const dt = t != null && lastT != null ? t - lastT : 0;
    lastT = t; lastSampleAt = now;
    return { moved: dt > 0.05 && dt <= wall * 1.5 + 0.75, paused: !!s.paused, t };
  }
  function watchVideo(now) {
    const s = sample(now);
    if (s.moved) {
      const stillFor = now - lastMoveAt;
      lastMoveAt = now; blocked = false;
      if (isOffline()) { everPlayed = true; return; } // playing out its buffer: keep saying offline
      if (state === 'stalled') { L('resumed', { stillMs: stillFor }); setStatus('playing'); }
      else if (!everPlayed || state !== 'playing') {
        L(everPlayed ? 'recovered' : 'playing', everPlayed ? { from: state } : { startupMs: now - builtAt }); // startup time only after a (re)build
        everPlayed = true; playingSince = now; setStatus('playing');
      }
      if (now - playingSince >= P.healthyMs) { failures = 0; jumped = false; }
      return;
    }
    if (isOffline()) return;                          // nothing to retry until the network is back
    if (blocked || (s.paused && everPlayed)) { // waiting for the viewer: not a stall
      lastMoveAt = now; if (state === 'stalled') setStatus('playing'); return;
    }
    if (!everPlayed) { if (now - builtAt >= P.startTimeoutMs) { L('start-timeout', { ms: now - builtAt }); fail('start-timeout'); } return; }
    if (now - lastMoveAt >= P.stallMs) {
      if (!jumped) { jumped = true; lastMoveAt = now; L('stall', { t: s.t, action: 'jumpToLive' }); setStatus('reconnecting'); act.jumpToLive(); }
      else { L('stall', { t: s.t, action: 'rebuild' }); fail('stall'); }
    } else if (state === 'playing' && now - lastMoveAt >= P.stillMs) { L('still', { t: s.t, ms: now - lastMoveAt }); setStatus('stalled'); }
  }
  function watchFrame(now) {
    if (state === 'offline') return;
    if (loadedAt == null && now - builtAt >= P.iframeLoadTimeoutMs) { L('load-timeout', { ms: now - builtAt }); reload('load-timeout'); return; }
    if (maxAgeMs && loadedAt != null && now - builtAt >= maxAgeMs) { if (visible()) reload('token-refresh'); else refreshDue = true; }
  }

  // ---------- actions ----------
  function build(reason) {
    retryTimer = clear(retryTimer);
    if (isVideo && !visible()) return suspend(reason || 'hidden'); // never (re)connect in the background
    hiddenTimer = clear(hiddenTimer);
    const now = clock.now();
    builtAt = now; lastMoveAt = now; everPlayed = false; jumped = false; blocked = false; suspended = false; loadedAt = null; needsRebuild = false;
    if (reason) L('rebuild', { reason, attempt: failures });
    setStatus(failures >= P.unavailableAfter ? 'unavailable' : failures ? 'reconnecting' : 'connecting');
    act.start();
    if (isVideo) { const s = act.sample(); lastT = Number.isFinite(s?.t) ? s.t : null; lastSampleAt = now; } // first tick can see movement
  }
  function reload(reason) {
    if (isVideo) return build(reason);
    retryTimer = clear(retryTimer); refreshDue = false;
    builtAt = clock.now(); loadedAt = null;
    L('reload', { reason }); setStatus('connecting'); act.reload();
  }
  function fail(reason) {
    if (dead) return;
    retryTimer = clear(retryTimer);
    if (!online()) { L('waiting-for-network', { reason }); needsRebuild = true; setStatus('offline'); offlineAt ??= clock.now(); return; }
    if (!visible()) return suspend(reason);          // reconnect when the viewer comes back, not in the background
    const delay = retryDelay(failures);
    failures++;
    setStatus(failures >= P.unavailableAfter ? 'unavailable' : 'reconnecting');
    L('retry-scheduled', { reason, attempt: failures, delayMs: delay });
    retryTimer = clock.setTimeout(() => { retryTimer = null; if (!dead) build(reason); }, delay);
  }
  function suspend(reason) {
    retryTimer = clear(retryTimer); hiddenTimer = clear(hiddenTimer);
    if (suspended) return;
    suspended = true; L('suspend', { reason }); act.stop(); setStatus('paused');
  }
  function onWake() { isVideo ? build('wake') : reload('wake'); }

  // ---------- events ----------
  const handlers = {
    fatal(d = {}) {
      L('fatal', { type: d.type, details: d.details, code: d.code, url: d.url });
      if (suspended) return;
      if (d.type === 'mediaError') {
        const now = clock.now();
        mediaRecoveries = mediaRecoveries.filter(t => now - t < P.mediaRecoveryWindowMs);
        if (mediaRecoveries.length < P.mediaRecoveriesMax) { mediaRecoveries.push(now); lastMoveAt = now;
          if (state !== 'offline' && state !== 'unavailable') setStatus('reconnecting'); // keep those messages
          act.recoverMedia(); return;
        }
        mediaRecoveries = [];
      }
      fail(d.details || d.type || 'fatal');
    },
    // the <video>'s timeupdate: the picture may have moved — no need to wait for the next watchdog tick
    progress() { if (isVideo && !suspended && !retryTimer) watchVideo(clock.now()); },
    // play() refused (autoplay blocked): the player shows its play button; no timeouts until the viewer plays
    blocked() { L('autoplay-blocked', {}); blocked = true; setStatus('blocked'); },
    wake() { L('wake', { reason: 'pageshow' }); if (visible()) onWake(); else hiddenAt ??= clock.now() - P.hiddenSuspendMs; },
    loaded() { loadedAt = clock.now(); if (!isVideo && state !== 'offline') setStatus('loaded'); },
    hidden() {
      hiddenAt = clock.now();
      wasPlaying = (state === 'playing' || state === 'stalled') && !(isVideo && act.sample()?.paused);
      if (isVideo && !suspended) { hiddenTimer = clear(hiddenTimer); hiddenTimer = clock.setTimeout(() => { hiddenTimer = null; if (!dead && !visible()) suspend('hidden'); }, P.hiddenSuspendMs); }
    },
    visible() {
      const now = clock.now(), away = hiddenAt == null ? 0 : now - hiddenAt;
      hiddenAt = null; hiddenTimer = clear(hiddenTimer);
      lastTick = now; // the time away is judged here, by the wall clock — not again by the next tick
      if (isVideo) {
        if (suspended || away >= P.hiddenSuspendMs) return build('visible'); // stale session / far behind live
        if (retryTimer || state === 'offline') return;  // a reconnect is already pending, or no network
        lastMoveAt = now;
        if ((state === 'playing' || state === 'stalled') && wasPlaying) act.resume(); // a mobile browser may have paused it
        return;
      }
      if (state === 'offline') return;
      if (refreshDue) return reload('token-refresh');
      if (away >= P.iframeStaleMs) reload('long-hidden');
    },
    offline() { L('offline', {}); retryTimer = clear(retryTimer); offlineAt = clock.now(); setStatus('offline'); },
    online() {
      if (state !== 'offline') return;
      const now = clock.now(), away = offlineAt == null ? Infinity : now - offlineAt; offlineAt = null;
      L('online', { offlineMs: Number.isFinite(away) ? away : undefined });
      if (isVideo) {
        if (!needsRebuild && everPlayed && now - lastMoveAt < P.stallMs) { setStatus('playing'); return; } // kept playing: leave it
        failures = Math.min(failures, 1);
        return build('online');
      }
      if (away < P.blipMs) { setStatus(loadedAt != null ? 'loaded' : 'connecting'); return; }
      if (!visible()) { refreshDue = true; setStatus(loadedAt != null ? 'loaded' : 'connecting'); return; }
      reload('online');
    },
    retry() { L('user-retry', {}); failures = Math.min(failures, 1); isVideo ? build('user') : reload('user'); },
  };

  return {
    begin() {
      const now = clock.now(); lastTick = now; schedTick();
      if (!online()) {
        // opened while offline: the player is still built (navigator.onLine can be wrong); real playback, or
        // the network coming back, takes it from there
        builtAt = now; lastMoveAt = now; offlineAt = now; setStatus('offline'); act.start();
        if (isVideo) { const s = act.sample(); lastT = Number.isFinite(s?.t) ? s.t : null; lastSampleAt = now; }
        return;
      }
      build(null);
    },
    event(type, d) { if (!dead && handlers[type]) handlers[type](d); },
    destroy() { dead = true; tickTimer = clear(tickTimer); retryTimer = clear(retryTimer); hiddenTimer = clear(hiddenTimer); },
    get state() { return state; },
  };
}
