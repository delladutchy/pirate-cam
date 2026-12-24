// A sheet: details that open OVER the page instead of expanding in it (the Weather card's Forecast, Rain
// and Details, an alert's full text, the big map). Nothing on the page moves when one opens, and closing
// returns to the same place: the page keeps its scroll position, and if something above the section that
// opened it changed height meanwhile (new data, another beach chosen on the map) the page is scrolled by
// that amount, so the section is back where it was on screen.
//
// Phones: a panel up from the bottom; wider screens: a centred panel. Close with ✕, Escape, a tap
// outside the panel, or a drag down on its top bar. Built on <dialog> (showModal): focus moves into
// the sheet, the page behind is inert, and focus returns to what opened it (without scrolling to it).
// While a sheet is open the page itself cannot scroll (html.sh-lock), so a swipe in the sheet never
// moves the page underneath. A sheet can show another view in place (show(), with a Back button:
// setBack()) — e.g. Rain → Radar — without closing. Opening again while one is still sliding away
// finishes that close first, so a quick close-and-reopen never leaves the panel half way.
const X = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9M14.5 5.5l-9 9"/></svg>';
const BACK = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5"/></svg>';
const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
let seq = 0;

export function createSheet({ cls = '', label = '' } = {}) {
  const id = `sheet${++seq}`;
  const d = document.createElement('dialog');
  d.className = `sheet${cls ? ' ' + cls : ''}`;
  d.setAttribute('aria-labelledby', `${id}-t`);
  d.innerHTML = `<div class="sh-panel"><header class="sh-head"><span class="sh-grab" aria-hidden="true"></span>`
    + `<button type="button" class="sh-back" aria-label="Back" hidden>${BACK}</button><div class="sh-tt"><h2 class="sh-title" id="${id}-t" tabindex="-1">${label}</h2><p class="sh-sub"></p></div>`
    + `<button type="button" class="sh-x" aria-label="Close">${X}</button></header><div class="sh-body"></div></div>`;
  document.body.appendChild(d);
  const panel = d.querySelector('.sh-panel'), head = d.querySelector('.sh-head'), body = d.querySelector('.sh-body');
  const title = d.querySelector('.sh-title'), sub = d.querySelector('.sh-sub'), back = d.querySelector('.sh-back');
  const modal = typeof d.showModal === 'function';
  let isOpen = false, opener = null, anchor = null, anchorTop = 0, savedY = 0, refocus = null, timer = 0, onBack = null;
  const handlers = { open: [], close: [], closed: [] };
  const emit = k => handlers[k].forEach(f => { try { f(); } catch (e) { console.warn('sheet:', e); } });

  /** The title, and the line under it: plain text, or { html } (trusted markup, e.g. the beach and the time). */
  function setTitle(t, s = '') {
    if (title.textContent !== (t || '')) title.textContent = t || '';
    if (s && typeof s === 'object') { if (sub.innerHTML !== s.html) sub.innerHTML = s.html; }
    else if (sub.textContent !== (s || '') || sub.children.length) sub.textContent = s || '';
    sub.hidden = !s;
  }
  /** A Back button left of the title (fn), or none (null). */
  function setBack(fn, label = 'Back') { onBack = fn || null; back.hidden = !onBack; back.setAttribute('aria-label', label); }
  /** Another view in the open sheet: new title, the body from its top, focus on the title. */
  function show({ title: t, sub: s } = {}) {
    if (t !== undefined) { if (s === undefined) title.textContent = t; else setTitle(t, s); }   // no new sub: the line under the title stays
    body.scrollTop = 0;
    title.focus({ preventScroll: true });
  }
  /** A close still sliding away: finish it now. */
  function settle() { if (timer) { clearTimeout(timer); finish(); } }

  function open(from = null, { title: t, sub: s, anchor: a = null, focus = null } = {}) {
    if (isOpen) { if (t !== undefined) setTitle(t, s); return; }
    settle();
    if (t !== undefined) setTitle(t, s);
    isOpen = true;
    opener = from; refocus = focus;
    anchor = a || from?.closest?.('section.panel') || from || null;
    anchorTop = anchor?.getBoundingClientRect?.().top ?? 0;
    savedY = window.scrollY;
    document.documentElement.classList.add('sh-lock');
    panel.style.transform = '';
    if (modal) d.showModal(); else d.setAttribute('open', '');
    d.scrollTop = 0; body.scrollTop = 0;
    title.focus({ preventScroll: true });
    emit('open');
    if (reduced()) d.classList.add('in');
    else requestAnimationFrame(() => requestAnimationFrame(() => { if (isOpen) d.classList.add('in'); }));   // (closed again within a frame: stay closed)
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    d.classList.remove('in');
    panel.style.transform = '';
    emit('close');
    if (reduced()) finish(); else timer = setTimeout(finish, 240);
  }
  function finish() {
    timer = 0;
    {   // the close itself (also run at once when the sheet is opened again while still sliding away)
      if (modal && d.open) d.close(); else d.removeAttribute('open');
      if (!document.querySelector('dialog.sheet[open]')) document.documentElement.classList.remove('sh-lock');
      // back to the same place: the opening section where it was on screen (or the same scroll offset)
      const top = anchor?.isConnected ? anchor.getBoundingClientRect().top : null;
      if (top != null && Math.abs(top - anchorTop) > 1) window.scrollTo(0, window.scrollY + top - anchorTop);
      else if (top == null && Math.abs(window.scrollY - savedY) > 1) window.scrollTo(0, savedY);
      const to = (refocus && refocus()) || (opener?.isConnected ? opener : null);
      to?.focus?.({ preventScroll: true });
      opener = anchor = refocus = null;
      setBack(null);
      emit('closed');
    }
  }

  d.addEventListener('cancel', e => { e.preventDefault(); close(); });          // Escape
  d.addEventListener('click', e => { if (e.target === d) close(); });          // the dimmed page around the panel
  d.querySelector('.sh-x').addEventListener('click', close);
  back.addEventListener('click', () => onBack?.());

  // drag the top bar down to close (it follows the finger; let go past ~90 px, or flick, to close)
  let drag = null;
  head.addEventListener('pointerdown', e => {
    if (e.button || e.target.closest('button, a') || window.matchMedia?.('(min-width: 700px)').matches) return; // phones: the panel comes from the bottom
    drag = { y: e.clientY, t: performance.now(), dy: 0, id: e.pointerId };
    head.setPointerCapture?.(e.pointerId);
    panel.classList.add('dragging');
  });
  head.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.dy = Math.max(0, e.clientY - drag.y);
    panel.style.transform = drag.dy ? `translateY(${drag.dy}px)` : '';
  });
  const endDrag = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const { dy, t } = drag, v = dy / Math.max(1, performance.now() - t);
    drag = null; panel.classList.remove('dragging');
    if (dy > 90 || (dy > 24 && v > 0.6)) close(); else panel.style.transform = '';
  };
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);

  return {
    el: d, body, panel,
    open, close, setTitle, setBack, show, settle,
    get isOpen() { return isOpen; },
    on(k, f) { handlers[k]?.push(f); return this; },
  };
}
