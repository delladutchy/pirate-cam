// Map gestures for the Ocean map (Leaflet). On the page the map is a still preview: every gesture is
// off, so a swipe over it scrolls the page and a tap opens the full map. Opened in its sheet it takes
// every gesture directly: one finger pans, two fingers pinch-zoom, double-tap zooms, and the mouse
// wheel / trackpad zooms (there is no page behind it to scroll). Only iPhone Safari's own page pinch
// is stopped, so a pinch on the map never zooms the page.

export const isCoarse = () => !!window.matchMedia?.('(pointer: coarse)').matches;

/** Leaflet options: no built-in controls; the app turns the gesture handlers on and off itself. */
export function mapOptions(extra = {}) {
  return { zoomControl: false, attributionControl: false, scrollWheelZoom: false, tap: false, dragging: false, touchZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, ...extra };
}

/** map: Leaflet map; el: its container. */
export function setupGestures(map, el) {
  // iPhone Safari: its pinch-zoom gesture events would zoom the PAGE under a map pinch
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) el.addEventListener(ev, e => e.preventDefault(), { passive: false });
}
