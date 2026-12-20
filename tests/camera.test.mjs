// Camera reliability: the supervisor that decides when a live camera is rebuilt, recovered, jumped back
// to live, reloaded or reported as unavailable. Pure logic with a fake clock — no browser, no network.
// The browser side (js/ui/camera.js) feeds it player events and carries out its actions; that wiring is
// exercised against real hls.js and a fault-injecting HLS server outside `npm test` (see docs/CAMERAS.md).
import test from 'node:test'; import assert from 'node:assert/strict';
import { createCamSupervisor, retryDelay, hlsConfig, POLICY } from '../js/ui/camsupervisor.js';

function fakeClock(start = 1_000_000) {
  let now = start, id = 0; const timers = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => { timers.set(++id, { at: now + ms, fn }); return id; },
    clearTimeout: i => timers.delete(i),
    // advance time, firing due timers in order (timers may schedule more timers)
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [i, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [i, t];
        if (!next) break;
        timers.delete(next[0]); now = Math.max(now, next[1].at); next[1].fn(); // overdue after a sleep: fires late
      }
      now = end;
    },
    // the device sleeps: time jumps forward without any timer running in between
    sleep(ms) { now += ms; },
    pending: () => timers.size,
  };
}
function harness(kind = 'hls', extra = {}) {
  const clock = fakeClock(), calls = [], logs = [];
  let sample = { t: 0, paused: false };
  const act = {
    start: () => calls.push('start'), stop: () => calls.push('stop'), recoverMedia: () => calls.push('recoverMedia'),
    jumpToLive: () => calls.push('jumpToLive'), resume: () => calls.push('resume'), reload: () => calls.push('reload'),
    status: (s, text) => calls.push(`status:${s}${text ? ':' + text : ''}`), sample: () => sample,
  };
  const sup = createCamSupervisor({ kind, name: 'Test cam', clock, act, log: (ev, d) => logs.push({ ev, ...d }), visible: () => true, online: () => true, ...extra });
  const play = (secs, step = 1000) => { for (let k = 0; k < secs * 1000 / step; k++) { sample = { ...sample, t: sample.t + step / 1000 }; clock.advance(step); } };
  return { clock, calls, logs, sup, play, setSample: s => { sample = { ...sample, ...s }; }, count: c => calls.filter(x => x === c).length, last: p => calls.filter(x => x.startsWith(p)).at(-1) };
}

test('retry delays back off and are capped', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9, 50].map(retryDelay), [1000, 2000, 4000, 8000, 15000, 15000, 15000, 15000]);
});

test('hls.js config: live back buffer is bounded (no unbounded memory growth)', () => {
  const c = hlsConfig();
  assert.ok(Number.isFinite(c.backBufferLength) && c.backBufferLength <= 60, 'backBufferLength must be finite and small');
});

test('hls.js config: a server that stops answering fails in seconds, not two minutes', () => {
  const p = hlsConfig().fragLoadPolicy.default;
  assert.ok(p.maxTimeToFirstByteMs <= 10000, 'no first byte → give up quickly');
});

test('hls.js config: a slow but working download of DelDOT\'s longest (29 s) segment is not cut off', () => {
  const p = hlsConfig().fragLoadPolicy.default;
  assert.ok(p.maxLoadTimeMs >= 1.5 * 29000, 'a segment arriving in about real time must not time out');
});

test('start: builds the player and shows "connecting" until the picture moves', () => {
  const h = harness();
  h.sup.begin();
  assert.deepEqual(h.calls.slice(0, 2), ['status:connecting', 'start']);
  h.play(3);
  assert.equal(h.last('status:'), 'status:playing');
});

test('the video\'s own progress events clear "connecting" at once, without waiting for the watchdog', () => {
  const h = harness(); h.sup.begin();
  h.setSample({ t: 0.4 }); h.sup.event('progress');
  assert.equal(h.last('status:'), 'status:playing');
});

test('a fatal network error rebuilds the player automatically (no permanent failure screen)', () => {
  const h = harness(); h.sup.begin(); h.play(5);
  h.sup.event('fatal', { type: 'networkError', details: 'manifestLoadError' });
  assert.equal(h.last('status:'), 'status:reconnecting');
  h.clock.advance(retryDelay(0));
  assert.equal(h.count('start'), 2, 'player rebuilt after the first back-off');
});

test('repeated failures show the unavailable panel but keep retrying, and recover when the feed returns', () => {
  const h = harness(); h.sup.begin();
  for (let k = 0; k < 6; k++) { h.sup.event('fatal', { type: 'networkError', details: 'levelLoadError' }); h.clock.advance(retryDelay(k)); }
  assert.ok(h.calls.includes('status:unavailable'), 'viewer is told the camera is unavailable');
  assert.equal(h.count('start'), 7, 'still retrying after the panel is shown');
  h.play(15);
  assert.equal(h.last('status:'), 'status:playing');
  // a later failure starts the back-off from the beginning again
  const before = h.count('start');
  h.sup.event('fatal', { type: 'networkError', details: 'fragLoadError' });
  h.clock.advance(retryDelay(0));
  assert.equal(h.count('start'), before + 1);
});

test('a fatal media error is recovered in place, then rebuilt if it keeps happening', () => {
  const h = harness(); h.sup.begin(); h.play(5);
  h.sup.event('fatal', { type: 'mediaError', details: 'bufferAppendError' });
  assert.equal(h.count('recoverMedia'), 1);
  h.sup.event('fatal', { type: 'mediaError', details: 'bufferAppendError' });
  assert.equal(h.count('recoverMedia'), 2);
  h.sup.event('fatal', { type: 'mediaError', details: 'bufferAppendError' });
  assert.equal(h.count('recoverMedia'), 2, 'not a third time in a row');
  h.clock.advance(retryDelay(0));
  assert.equal(h.count('start'), 2, 'rebuilt instead');
});

test('the picture never starts: the player is rebuilt after the start timeout', () => {
  const h = harness(); h.sup.begin();
  h.clock.advance(POLICY.startTimeoutMs + retryDelay(0) + 2000);
  assert.ok(h.count('start') >= 2);
  assert.ok(h.logs.some(l => l.ev === 'start-timeout'));
});

test('a frozen picture (no error, time not moving) first jumps to live, then rebuilds', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.advance(POLICY.stallMs + 2000);
  assert.equal(h.count('jumpToLive'), 1);
  assert.equal(h.last('status:'), 'status:reconnecting');
  h.clock.advance(POLICY.stallMs + retryDelay(0) + 2000);
  assert.equal(h.count('start'), 2);
  assert.ok(h.logs.some(l => l.ev === 'stall'));
});

test('a frozen picture that resumes after the jump to live is not rebuilt', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.advance(POLICY.stallMs + 2000);
  h.play(30);
  assert.equal(h.count('start'), 1);
  assert.equal(h.last('status:'), 'status:playing');
});

test('a viewer pausing the video is not a stall', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.setSample({ paused: true });
  h.clock.advance(5 * 60e3);
  assert.equal(h.count('jumpToLive'), 0); assert.equal(h.count('start'), 1);
});

test('hidden page: the stream is suspended after a grace period and rebuilt at live on return', () => {
  let vis = true;
  const h = harness('hls', { visible: () => vis }); h.sup.begin(); h.play(10);
  vis = false; h.sup.event('hidden');
  h.clock.advance(POLICY.hiddenSuspendMs + 1000);
  assert.equal(h.count('stop'), 1, 'no downloads in the background');
  h.clock.advance(60 * 60e3);
  assert.equal(h.count('start'), 1, 'nothing rebuilt while hidden');
  vis = true; h.sup.event('visible');
  assert.equal(h.count('start'), 2, 'rebuilt as soon as the page is visible');
});

test('a short hide just resumes the same player', () => {
  let vis = true;
  const h = harness('hls', { visible: () => vis }); h.sup.begin(); h.play(10);
  vis = false; h.sup.event('hidden'); h.clock.advance(5000);
  vis = true; h.sup.event('visible');
  assert.equal(h.count('stop'), 0); assert.equal(h.count('start'), 1); assert.equal(h.count('resume'), 1);
});

test('sleep / wake: a jump in the clock rebuilds the player at live', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.sleep(20 * 60e3);
  h.clock.advance(POLICY.tickMs);
  assert.ok(h.logs.some(l => l.ev === 'wake'));
  assert.equal(h.count('start'), 2);
});

test('offline: retries wait for the network, then reconnect at once when it returns', () => {
  let on = true;
  const h = harness('hls', { online: () => on }); h.sup.begin(); h.play(5);
  on = false; h.sup.event('offline');
  h.sup.event('fatal', { type: 'networkError', details: 'fragLoadError' });
  assert.equal(h.last('status:'), 'status:offline');
  h.clock.advance(10 * 60e3);
  assert.equal(h.count('start'), 1, 'no pointless retries while offline');
  on = true; h.sup.event('online');
  assert.equal(h.count('start'), 2);
});

test('"Try again" rebuilds immediately', () => {
  const h = harness(); h.sup.begin();
  for (let k = 0; k < 4; k++) { h.sup.event('fatal', { type: 'networkError' }); h.clock.advance(retryDelay(k)); }
  const n = h.count('start');
  h.sup.event('fatal', { type: 'networkError' });
  h.sup.event('retry');
  assert.equal(h.count('start'), n + 1);
});

test('destroy stops every timer and ignores later events', () => {
  const h = harness(); h.sup.begin(); h.play(3);
  h.sup.event('fatal', { type: 'networkError' });
  h.sup.destroy();
  assert.equal(h.clock.pending(), 0, 'no timers left behind');
  const n = h.calls.length;
  h.sup.event('fatal', { type: 'networkError' }); h.sup.event('online'); h.clock.advance(60e3);
  assert.equal(h.calls.length, n);
});

test('every failure is logged with the camera name and the error detail', () => {
  const h = harness(); h.sup.begin();
  h.sup.event('fatal', { type: 'networkError', details: 'manifestLoadError', code: 503 });
  const l = h.logs.find(x => x.ev === 'fatal');
  assert.equal(l.cam, 'Test cam'); assert.equal(l.details, 'manifestLoadError'); assert.equal(l.code, 503);
});

test('autoplay blocked (e.g. iPhone Low Power Mode): no rebuild loop; normal watching once the viewer taps play', () => {
  const h = harness(); h.sup.begin();
  h.sup.event('blocked');
  h.clock.advance(5 * 60e3);
  assert.equal(h.count('start'), 1, 'not rebuilt every start timeout');
  assert.equal(h.last('status:'), 'status:blocked');
  h.play(4);
  assert.equal(h.last('status:'), 'status:playing');
  h.clock.advance(POLICY.stallMs + 2000);
  assert.equal(h.count('jumpToLive'), 1, 'the stall watchdog works again');
});

test('a failure while the page is hidden does not reconnect in the background; it rebuilds on return', () => {
  let vis = true;
  const h = harness('hls', { visible: () => vis }); h.sup.begin(); h.play(10);
  vis = false; h.sup.event('hidden');
  h.sup.event('fatal', { type: 'networkError', details: 'fragLoadError' });
  h.clock.advance(10 * 60e3);
  assert.equal(h.count('start'), 1, 'no retries while hidden');
  vis = true; h.sup.event('visible');
  assert.equal(h.count('start'), 2);
});

test('page restored from the back/forward cache (pageshow) rebuilds at live', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.sup.event('wake');
  assert.equal(h.count('start'), 2);
});

// ---------- sequences found in review (each reproduced against the module first) ----------
test('our own jump to live is not playback: a picture that stays frozen after the jump is rebuilt', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.advance(POLICY.stallMs + 2000);
  assert.equal(h.count('jumpToLive'), 1);
  h.setSample({ t: 10 + 25 }); h.sup.event('progress'); // the seek fires timeupdate; time jumped 25 s at once
  h.clock.advance(POLICY.stallMs + retryDelay(0) + 3000);
  assert.equal(h.count('start'), 2, 'rebuilt, not jumped again');
  assert.equal(h.count('jumpToLive'), 1);
});

test('back after a long sleep while hidden, even if visibilitychange arrives before any timer runs: rebuilt at live', () => {
  let vis = true;
  const h = harness('hls', { visible: () => vis }); h.sup.begin(); h.play(10);
  vis = false; h.sup.event('hidden');
  h.clock.sleep(60 * 60e3);              // no timer ran: the device was asleep
  vis = true; h.sup.event('visible');    // delivered first on wake
  assert.equal(h.count('start'), 2);
});

test('a brief network blip (offline → online) does not tear down a camera that kept playing', () => {
  let on = true;
  const h = harness('hls', { online: () => on }); h.sup.begin(); h.play(10);
  on = false; h.sup.event('offline'); h.play(1);
  on = true; h.sup.event('online');
  assert.equal(h.count('start'), 1, 'no rebuild, no black screen');
  assert.equal(h.last('status:'), 'status:playing');
});

test('hls.js gave up while offline but the buffer kept playing: back online, it is rebuilt at once', () => {
  let on = true;
  const h = harness('hls', { online: () => on }); h.sup.begin(); h.play(10);
  on = false; h.sup.event('offline'); h.play(7);
  h.sup.event('fatal', { type: 'networkError', details: 'fragLoadError' }); // the instance is dead now
  h.play(8);                                                               // buffer still playing out
  on = true; h.sup.event('online');
  assert.equal(h.count('start'), 2, 'a dead player is rebuilt even though its picture was still moving');
});

test('iframe: a brief blip does not reload the player; a real outage does', () => {
  let on = true;
  const h = harness('iframe', { online: () => on }); h.sup.begin(); h.sup.event('loaded');
  on = false; h.sup.event('offline'); h.clock.advance(1000); on = true; h.sup.event('online');
  assert.equal(h.count('reload'), 0);
  assert.equal(h.last('status:'), 'status:loaded');
  on = false; h.sup.event('offline'); h.clock.advance(30e3); on = true; h.sup.event('online');
  assert.equal(h.count('reload'), 1);
});

test('hidden, then offline, then online while still hidden: still no background downloading', () => {
  let vis = true, on = true;
  const h = harness('hls', { visible: () => vis, online: () => on }); h.sup.begin(); h.play(10);
  vis = false; h.sup.event('hidden');
  on = false; h.sup.event('offline'); h.clock.advance(20e3);
  on = true; h.sup.event('online');
  h.clock.advance(60 * 60e3);
  assert.equal(h.count('start'), 1, 'nothing built while hidden');
  assert.ok(h.count('stop') >= 1, 'stream stopped');
  vis = true; h.sup.event('visible');
  assert.equal(h.count('start'), 2);
});

test('the watchdog keeps running during the hidden grace period', () => {
  let vis = true;
  const h = harness('hls', { visible: () => vis }); h.sup.begin(); h.play(10);
  vis = false; h.sup.event('hidden');
  h.clock.advance(POLICY.stallMs + 3000); // frozen inside the 30 s grace period
  assert.ok(POLICY.stallMs + 3000 < POLICY.hiddenSuspendMs);
  assert.equal(h.count('jumpToLive'), 1, 'the freeze is still noticed');
  h.sup.event('fatal', { type: 'networkError' }); // hidden: suspended, not retried
  assert.equal(h.count('stop'), 1); assert.equal(h.count('start'), 1);
});

test('a quick tab switch right after a recovery does not rebuild the working stream', () => {
  let vis = true;
  const h = harness('hls', { visible: () => vis }); h.sup.begin(); h.play(5);
  h.sup.event('fatal', { type: 'networkError' }); h.clock.advance(retryDelay(0)); h.play(4); // recovered, < healthyMs
  vis = false; h.sup.event('hidden'); h.clock.advance(2000); vis = true; h.sup.event('visible');
  assert.equal(h.count('start'), 2);
  assert.equal(h.last('status:'), 'status:playing');
});

test('quick tab switches during a back-off do not escalate to "unavailable" without trying', () => {
  let vis = true;
  const h = harness('hls', { visible: () => vis }); h.sup.begin(); h.play(5);
  h.sup.event('fatal', { type: 'networkError' });
  for (let k = 0; k < 3; k++) { vis = false; h.sup.event('hidden'); h.clock.advance(100); vis = true; h.sup.event('visible'); }
  assert.notEqual(h.last('status:'), 'status:unavailable');
  h.clock.advance(retryDelay(0));
  assert.equal(h.count('start'), 2, 'the pending retry still happens');
});

test('opened while the browser thinks it is offline, the picture playing clears the offline message', () => {
  let on = false;
  const h = harness('hls', { online: () => on }); h.sup.begin();
  on = true; h.play(6); // navigator.onLine was wrong, or the online event never came
  assert.equal(h.last('status:'), 'status:playing');
});

test('a viewer\'s pause is kept when they come back to the tab', () => {
  let vis = true;
  const h = harness('hls', { visible: () => vis }); h.sup.begin(); h.play(10);
  h.setSample({ paused: true }); h.clock.advance(4000);
  vis = false; h.sup.event('hidden'); h.clock.advance(5000); vis = true; h.sup.event('visible');
  assert.equal(h.count('resume'), 0);
});

// ---------- Angelcam / YouTube iframes: no picture events are visible to the page ----------
test('Angelcam: the player is reloaded before its 2-hour stream token expires', () => {
  const h = harness('iframe', { maxAgeMs: POLICY.angelcamMaxAgeMs }); h.sup.begin(); h.sup.event('loaded');
  assert.ok(POLICY.angelcamMaxAgeMs < 2 * 3600e3 - 5 * 60e3, 'well before the 2 h token lifetime');
  h.clock.advance(POLICY.angelcamMaxAgeMs + 1000);
  assert.equal(h.count('reload'), 1);
});

test('Angelcam: a token refresh due while hidden waits for the page to be visible', () => {
  let vis = true;
  const h = harness('iframe', { maxAgeMs: POLICY.angelcamMaxAgeMs, visible: () => vis }); h.sup.begin(); h.sup.event('loaded');
  vis = false; h.sup.event('hidden');
  h.clock.advance(POLICY.angelcamMaxAgeMs + 60e3);
  assert.equal(h.count('reload'), 0);
  vis = true; h.sup.event('visible');
  assert.equal(h.count('reload'), 1);
});

test('iframe: back online after a network drop reloads the player', () => {
  let on = true;
  const h = harness('iframe', { online: () => on }); h.sup.begin(); h.sup.event('loaded');
  on = false; h.sup.event('offline'); assert.equal(h.last('status:'), 'status:offline'); h.clock.advance(30e3);
  on = true; h.sup.event('online');
  assert.equal(h.count('reload'), 1);
});

test('iframe: returning after a long time away (or a sleep) reloads the player; a short glance does not', () => {
  let vis = true;
  const h = harness('iframe', { visible: () => vis }); h.sup.begin(); h.sup.event('loaded');
  vis = false; h.sup.event('hidden'); h.clock.advance(30e3); vis = true; h.sup.event('visible');
  assert.equal(h.count('reload'), 0);
  vis = false; h.sup.event('hidden'); h.clock.advance(POLICY.iframeStaleMs + 1000); vis = true; h.sup.event('visible');
  assert.equal(h.count('reload'), 1);
  h.clock.sleep(30 * 60e3); h.clock.advance(POLICY.tickMs);
  assert.equal(h.count('reload'), 2);
});

test('iframe: a player that never finishes loading is reloaded', () => {
  const h = harness('iframe'); h.sup.begin();
  h.clock.advance(POLICY.iframeLoadTimeoutMs + 1000);
  assert.equal(h.count('reload'), 1);
});

// ---------- a frozen picture is never shown as live ----------
test('a picture that stops moving says so within seconds, long before any recovery action', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.advance(2000);
  assert.equal(h.last('status:'), 'status:playing', 'a moment without a new frame is not reported');
  h.clock.advance(POLICY.stillMs);
  assert.equal(h.last('status:'), 'status:stalled');
  assert.equal(h.count('jumpToLive'), 0); assert.equal(h.count('start'), 1);
  assert.ok(h.logs.some(l => l.ev === 'still'));
});

test('the picture moving again clears the stalled status without a rebuild', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.advance(POLICY.stillMs + 2000);
  h.play(3);
  assert.equal(h.last('status:'), 'status:playing');
  assert.equal(h.count('start'), 1);
  assert.ok(h.logs.some(l => l.ev === 'resumed'));
});

test('a stall that lasts still jumps to live, then rebuilds, as before', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.advance(POLICY.stallMs + 2000);
  assert.equal(h.count('jumpToLive'), 1);
  assert.equal(h.last('status:'), 'status:reconnecting');
});

test('not "stalled": before the first picture, paused by the viewer, autoplay blocked, or offline', () => {
  const none = h => assert.ok(!h.calls.includes('status:stalled'), h.calls.join(' '));
  const a = harness(); a.sup.begin(); a.clock.advance(POLICY.stillMs + 4000); none(a);
  const b = harness(); b.sup.begin(); b.play(10); b.setSample({ paused: true }); b.clock.advance(60e3); none(b);
  const c = harness(); c.sup.begin(); c.sup.event('blocked'); c.clock.advance(60e3); none(c);
  let on = true; const d = harness('hls', { online: () => on }); d.sup.begin(); d.play(10);
  on = false; d.sup.event('offline'); d.clock.advance(60e3); none(d);
  assert.equal(d.last('status:'), 'status:offline');
});

test('stalled when the page is hidden: on return a browser-paused video is resumed', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.advance(POLICY.stillMs + 2000);
  h.sup.event('hidden'); h.clock.advance(5000); h.sup.event('visible');
  assert.equal(h.count('resume'), 1);
});

test('a media error recovered in place says "reconnecting", and "playing" again once the picture moves', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.sup.event('fatal', { type: 'mediaError', details: 'bufferAppendError' });
  assert.equal(h.count('recoverMedia'), 1);
  assert.equal(h.last('status:'), 'status:reconnecting');
  h.play(3);
  assert.equal(h.last('status:'), 'status:playing', 'the held picture of the recovery is released');
  assert.equal(h.count('start'), 1);
});

test('the viewer pausing a stalled picture clears "waiting for the camera"', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.clock.advance(POLICY.stillMs + 2000);
  assert.equal(h.last('status:'), 'status:stalled');
  h.setSample({ paused: true }); h.clock.advance(4000);
  assert.notEqual(h.last('status:'), 'status:stalled');
  h.clock.advance(5 * 60e3);
  assert.equal(h.count('jumpToLive'), 0); assert.equal(h.count('start'), 1);
});

test('a stall shorter than the recovery threshold does not restart the healthy-playback count', () => {
  const h = harness(); h.sup.begin(); h.play(4);
  h.clock.advance(POLICY.stillMs + 2000); h.play(POLICY.healthyMs / 1000 - 3);
  // failures reset after healthyMs of playing counted from the first start, across the short stall
  h.sup.event('fatal', { type: 'networkError' });
  assert.ok(h.logs.filter(l => l.ev === 'retry-scheduled').at(-1).delayMs === retryDelay(0));
});

test('a media error while offline or unavailable keeps that message', () => {
  let on = true; const a = harness('hls', { online: () => on }); a.sup.begin(); a.play(10);
  on = false; a.sup.event('offline');
  a.sup.event('fatal', { type: 'mediaError', details: 'bufferAppendError' });
  assert.equal(a.last('status:'), 'status:offline');
  const b = harness(); b.sup.begin(); b.play(5);
  for (let k = 0; k < POLICY.unavailableAfter; k++) { b.sup.event('fatal', { type: 'networkError' }); b.clock.advance(retryDelay(k)); }
  assert.equal(b.last('status:'), 'status:unavailable');
  b.sup.event('fatal', { type: 'mediaError', details: 'bufferAppendError' });
  assert.equal(b.last('status:'), 'status:unavailable');
});

test('after an in-place recovery the log says "recovered", not a startup time', () => {
  const h = harness(); h.sup.begin(); h.play(10);
  h.sup.event('fatal', { type: 'mediaError', details: 'bufferAppendError' });
  h.play(3);
  assert.equal(h.logs.filter(l => l.ev === 'playing').length, 1, 'one startup, logged once');
  assert.ok(h.logs.some(l => l.ev === 'recovered'));
});
