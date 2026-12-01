// Wave buoys Pirate View reads. Positions and depth verified on the NDBC station page (2026-11-28).
// NDBC 44084 = CDIP 263 "Bethany Beach" Datawell Waverider (directional), ~1 km off Bethany Beach.
export const BUOYS = {
  '44084': { name: 'Bethany Beach (NDBC 44084 / CDIP 263)', lat: 38.537, lon: -75.044, depthM: 10.6, directional: true },
};

/** Great-circle distance in km. */
export function distanceKm(a, b) {
  const R = 6371, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
