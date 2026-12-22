// Passive launch probe for Pirate View (launch-server.mjs injects it before any app script; never deployed).
// Records, from navigation start: beach-row rebuilds, day-card rebuilds, camera milestones, visible
// element jumps (every frame), main-thread stalls (frame gaps), long tasks / layout shifts where the
// browser has them, and network timing. URL params: probe=<ms to record> (default 20000), run=<label>,
// switch=1 (after the launch window, click through beaches/angles and time each camera start),
// clear=1 (empty the app's stored copies first: a first visit), age=<h> (make them h hours old: a returning visitor).
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var DUR = +q.get('probe') || 20000;
  // lab switches, applied before the app reads its storage: clear=1 → a first visit; age=<h> → copies h hours old
  try {
    var ks = Object.keys(localStorage).filter(function (k) { return k.indexOf('pv:c:') === 0 || k.indexOf('pv:fb:') === 0; });
    if (q.get('clear')) ks.forEach(function (k) { localStorage.removeItem(k); });
    else if (+q.get('age')) ks.forEach(function (k) { try { var e = JSON.parse(localStorage.getItem(k)); e.at -= +q.get('age') * 3600e3; localStorage.setItem(k, JSON.stringify(e)); } catch (x) {} });
  } catch (e) {}
  var now = function () { return Math.round(performance.now()); };
  var P = window.__probe = {
    run: q.get('run') || '', ua: navigator.userAgent, url: location.pathname, origin: Math.round(performance.timeOrigin),
    standalone: !!navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches),
    ric: typeof window.requestIdleCallback === 'function', dpr: window.devicePixelRatio, vw: innerWidth, vh: innerHeight,
    lsKeys: (function () { try { return Object.keys(localStorage).filter(function (k) { return k.indexOf('pv:') === 0; }).length; } catch (e) { return -1; } })(),
    marks: [], spots: [], chips: [], cards: [], media: [], state: [], vis: [], resize: [], errors: [], gaps: [], lt: [], cls: [], moves: [], scored: [], res: [],
  };
  try { performance.setResourceTimingBufferSize(3000); } catch (e) {}
  var mark = function (k, d) { var o = { t: now(), k: k }; if (d) for (var x in d) o[x] = d[x]; P.marks.push(o); };
  addEventListener('error', function (e) { P.errors.push({ t: now(), m: String(e.message).slice(0, 200) }); });
  addEventListener('unhandledrejection', function (e) { P.errors.push({ t: now(), m: 'rejection ' + String(e.reason).slice(0, 200) }); });
  P.vis.push({ t: now(), s: document.visibilityState });
  document.addEventListener('visibilitychange', function () { P.vis.push({ t: now(), s: document.visibilityState }); });
  addEventListener('resize', function () { P.resize.push({ t: now(), w: innerWidth, h: innerHeight }); });
  addEventListener('pageshow', function (e) { mark('pageshow', { persisted: e.persisted }); });
  addEventListener('DOMContentLoaded', function () { mark('dcl'); });
  addEventListener('load', function () { mark('load'); });

  // ---- DOM: beach-row rebuilds, chip updates, day cards, camera elements, page state ----
  var tagOf = function (n) { return n.tagName.toLowerCase() + (typeof n.className === 'string' && n.className ? '.' + n.className.split(' ')[0] : ''); };
  var mo = new MutationObserver(function (recs) {
    var t = now();
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i], el = r.target;
      if (r.type === 'childList') {
        if (el.id === 'spots' && r.addedNodes.length) P.spots.push({ t: t, n: r.addedNodes.length, removed: r.removedNodes.length });
        else if (el.classList && el.classList.contains('spot') && el.parentNode && el.parentNode.id === 'spots') P.chips.push(t);
        else if (el.id === 'pcDays' && r.addedNodes.length) P.cards.push(t);
        else if (el.id === 'media') {
          for (var a = 0; a < r.addedNodes.length; a++) {
            var n = r.addedNodes[a]; if (n.nodeType !== 1) continue;
            P.media.push({ t: t, add: tagOf(n) });
            if (n.tagName === 'IFRAME') (function (f) { f.addEventListener('load', function () { P.media.push({ t: now(), ev: 'iframe-load', host: (function () { try { return new URL(f.src).host; } catch (e) { return ''; } })() }); }); })(n);
            if (n.tagName === 'VIDEO') (function (v) {
              ['loadedmetadata', 'playing', 'waiting', 'stalled', 'error'].forEach(function (ev) { v.addEventListener(ev, function () { P.media.push({ t: now(), ev: 'video-' + ev }); }); });
              var first = true; v.addEventListener('timeupdate', function () { if (first && v.currentTime > 0) { first = false; P.media.push({ t: now(), ev: 'video-firstframe' }); } });
            })(n);
          }
          for (var b = 0; b < r.removedNodes.length; b++) { var m = r.removedNodes[b]; if (m.nodeType === 1) P.media.push({ t: t, rm: tagOf(m) }); }
        }
      } else if (r.type === 'attributes') {
        if (el === document.body && r.attributeName === 'data-state') P.state.push({ t: t, s: el.getAttribute('data-state') });
        if (el.id === 'media' && r.attributeName === 'data-cam-state') P.media.push({ t: t, cam: el.getAttribute('data-cam-state') });
      }
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state', 'data-cam-state'] });

  // ---- performance observers (where supported) ----
  function obs(type, fn) { try { new PerformanceObserver(function (l) { l.getEntries().forEach(fn); }).observe({ type: type, buffered: true }); } catch (e) {} }
  obs('longtask', function (e) { P.lt.push({ t: Math.round(e.startTime), ms: Math.round(e.duration) }); });
  obs('layout-shift', function (e) {
    if (e.hadRecentInput) return;
    var src = (e.sources || []).map(function (s) { var n = s.node; return n && n.nodeType === 1 ? (n.id ? '#' + n.id : tagOf(n)) : (n ? '#text' : '?'); });
    P.cls.push({ t: Math.round(e.startTime), v: +e.value.toFixed(4), src: src.slice(0, 4) });
  });
  obs('paint', function (e) { mark(e.name, { at: Math.round(e.startTime) }); });
  obs('largest-contentful-paint', function (e) { mark('lcp', { at: Math.round(e.startTime), el: e.element ? tagOf(e.element) : '' }); });

  // ---- every frame: element positions (visible jumps), frame gaps, milestones ----
  var WATCH = ['header.top', '.spotbar', '.viewer', '#piratecastPanel', '#pcSel', '#score', '#pcDays', '#dayGraph', '.pc-tide', '#oceanPanel', '#metricsPanel'];
  var last = {}, lastF = 0, activeX = null, scoredN = -1, seen = {};
  function frame() {
    var t = now();
    if (lastF && t - lastF > 50) P.gaps.push({ t: lastF, ms: t - lastF });
    lastF = t;
    var sy = window.scrollY || 0, vh = innerHeight, moved = [];
    for (var i = 0; i < WATCH.length; i++) {
      var sel = WATCH[i], el = document.querySelector(sel);
      if (!el) continue;
      var r = el.getBoundingClientRect(), top = Math.round(r.top + sy), h = Math.round(r.height), p = last[sel];
      var visible = r.bottom > 0 && r.top < vh && h > 0;
      if (p && visible && (Math.abs(p.top - top) > 1 || Math.abs(p.h - h) > 1)) moved.push(sel + (Math.abs(p.top - top) > 1 ? ' y' + (top - p.top) : '') + (Math.abs(p.h - h) > 1 ? ' h' + (h - p.h) : ''));
      last[sel] = { top: top, h: h };
    }
    var act = document.querySelector('#spots .spot.active');
    if (act) { var x = Math.round(act.getBoundingClientRect().left); if (activeX != null && Math.abs(x - activeX) > 1) moved.push('active-chip x' + (x - activeX)); activeX = x; }
    if (moved.length) P.moves.push({ t: t, m: moved });
    var n = document.querySelectorAll('#spots .sv:not(.muted)').length;
    if (n !== scoredN) { scoredN = n; P.scored.push({ t: t, n: n }); }
    if (!seen.num && document.querySelector('#score .num')) { seen.num = 1; mark('score-shown'); }
    if (!seen.tide && document.querySelector('#tideGraph svg')) { seen.tide = 1; mark('tide-shown'); }
    if (!seen.graph && document.querySelector('#dayGraph svg')) { seen.graph = 1; mark('daygraph-shown'); }
    if (!seen.chips && document.querySelector('#spots .spot')) { seen.chips = 1; mark('chips-shown'); }
    if (t < DUR + 60000) requestAnimationFrame(frame);
  }
  requestAnimationFrame(function () { mark('first-raf'); });
  requestAnimationFrame(frame);
  // main-thread heartbeat (every browser, also before the first frame): a 25 ms timer that fires late means
  // the thread was busy; blocks of 100 ms or more are kept
  P.blocks = [];
  var hbLast = performance.now();
  (function hb() {
    var t = performance.now(), late = t - hbLast - 25;
    if (late >= 75) P.blocks.push({ t: Math.round(hbLast + 25), ms: Math.round(late) });
    hbLast = t;
    if (t < DUR + 60000) setTimeout(hb, 25);
  })();

  // ---- optional: camera switching driven from the page (works the same in every browser) ----
  var SWITCH = [['spot', 'southside'], ['cam', 'inlet-north'], ['spot', 'bethany'], ['cam', 'bethany-north'], ['spot', 'oc-downtown'], ['spot', 'northside'], ['spot', 'dewey']];
  P.sw = [];
  function camReady(since) { // the new camera is up: an iframe loaded, or a video advancing
    for (var i = P.media.length - 1; i >= 0; i--) { var e = P.media[i]; if (e.t < since) break; if (e.ev === 'iframe-load' || e.ev === 'video-firstframe') return e; }
    return null;
  }
  function doSwitch(i) {
    if (i >= SWITCH.length) { rapid(); return; }
    var s = SWITCH[i], sel = s[0] === 'spot' ? '#spots [data-spot="' + s[1] + '"]' : '#angles [data-cam="' + s[1] + '"]';
    var b = document.querySelector(sel); if (!b) { P.sw.push({ to: s[1], err: 'no button' }); return doSwitch(i + 1); }
    var t0 = now(), rb0 = P.spots.length, mv0 = P.moves.length;
    b.click();
    var poll = setInterval(function () {
      var e = camReady(t0), t = now();
      if (e || t - t0 > 25000) {
        clearInterval(poll);
        var m = document.getElementById('media');
        P.sw.push({ to: s[1], ms: e ? e.t - t0 : null, ev: e ? e.ev : 'timeout', players: m.querySelectorAll('iframe,video').length, rebuilds: P.spots.length - rb0, moves: P.moves.length - mv0, active: (document.querySelector('#spots .spot.active') || {}).dataset ? document.querySelector('#spots .spot.active').dataset.spot : '' });
        setTimeout(function () { doSwitch(i + 1); }, 1500);
      }
    }, 50);
  }
  function rapid() { // three taps inside 300 ms: only the last beach's camera may remain, and it must start
    var seq = ['bethany', 'southside', 'oc-midtown'], t0 = now();
    seq.forEach(function (id, k) { setTimeout(function () { var b = document.querySelector('#spots [data-spot="' + id + '"]'); if (b) b.click(); }, k * 150); });
    var poll = setInterval(function () {
      var t = now(), e = camReady(t0 + 300);
      if (e || t - t0 > 25000) {
        clearInterval(poll);
        var m = document.getElementById('media'), f = m.querySelector('iframe');
        P.sw.push({ to: 'rapid→oc-midtown', ms: e ? e.t - t0 : null, ev: e ? e.ev : 'timeout', players: m.querySelectorAll('iframe,video').length, src: f ? (function () { try { var u = new URL(f.src); return u.host + u.pathname; } catch (x) { return ''; } })() : (m.querySelector('video') ? 'video' : ''), active: document.querySelector('#spots .spot.active') ? document.querySelector('#spots .spot.active').dataset.spot : '' });
        finish();
      }
    }, 50);
  }

  // ---- report ----
  var sent = false;
  function finish() {
    if (sent) return; sent = true;
    P.res = performance.getEntriesByType('resource').map(function (e) {
      var u; try { u = new URL(e.name); } catch (x) { u = { host: '', pathname: e.name }; }
      return { h: u.host, p: u.pathname.slice(0, 80), i: e.initiatorType, s: Math.round(e.startTime), e: Math.round(e.responseEnd), b: e.transferSize || 0 };
    });
    try { P.camLog = (window.__pvCamLog || []).map(function (e) { return { ev: e.ev, cam: e.cam, ms: e.startupMs, reason: e.reason }; }); } catch (e) {}
    try { var nav = performance.getEntriesByType('navigation')[0]; if (nav) P.nav = { resp: Math.round(nav.responseEnd), dcl: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd) }; } catch (e) {}
    P.endT = now();
    window.__probeReport = P;
    try { fetch('/__lab/report', { method: 'POST', body: JSON.stringify(P), keepalive: false }); } catch (e) {}
  }
  setTimeout(function () { if (q.get('switch')) doSwitch(0); else finish(); }, DUR);
})();
