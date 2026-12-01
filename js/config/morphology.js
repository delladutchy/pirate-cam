// What is (and is not) known about each beach's shape. Audited 2026-11-28 (see the project doc
// "pirate-view-coastal-data-and-measurement-2026-11-28"). Nothing here is used to change a score
// unless `usableForScoring` is true — and today nothing qualifies:
//  - DNREC beach profiles (twice yearly, dune to ~30 ft depth; lines DB at Dewey, BB-1..5 at Bethany,
//    DSSP-N/S at Indian River Inlet): newest published survey Winter 2025 (2025-02-24), before the
//    2026-11-26 storm; published as report figures, digital data "available upon request".
//  - NOAA/USACE topobathy lidar: 2017 USACE NCMP (Aug 2017, 1 m), 2022–23 NOAA NGS Bethany→Chincoteague
//    (Nov 2022–Feb 2023; Bethany at its northern edge; surf-zone coverage not stated) — both before the
//    2023 nourishments (Dewey/Rehoboth May 2023, Bethany/South Bethany July 2023).
//  - USGS 2023 Delaware lidar (spring 2023, 0.5 m DEM): topographic only (no bars), pre-nourishment.
// Sandbars move within days in storms; a multi-year-old bar position would be fabricated precision.
export const MORPHOLOGY = {
  dewey: { survey: { source: 'DNREC profile DB', date: '2025-02-24', digital: false }, nourished: '2023-05', usableForScoring: false },
  bethany: { survey: { source: 'DNREC profiles BB-1..BB-5', date: '2025-02-24', digital: false }, nourished: '2023-07', usableForScoring: false },
  southside: { survey: { source: 'DNREC profiles DSSP-S1/S2', date: '2025-02-24', digital: false }, nourished: null, usableForScoring: false },
  northside: { survey: { source: 'DNREC profiles DSSP-N6/N7', date: '2025-02-24', digital: false }, nourished: '2024-fall (emergency, inlet sand)', usableForScoring: false },
  // Conquest Road access (~2.5 mi north of the inlet): nearest line DSSP-N3 by the 2025 report's
  // Figure 10A (N4 next) — read off the figure; DNREC asked to confirm with monument coordinates.
  conquest: { survey: { source: 'DNREC profile DSSP-N3 (N4 next; to be confirmed)', date: '2025-02-24', digital: false }, nourished: null, usableForScoring: false },
};

/** A survey is a dated observation, never "the beach now": age, and whether an erosive storm has
 *  happened since (then it describes the pre-storm beach). lastStormT: ms of the newest storm peak. */
export function surveyStatus(spotId, now = Date.now(), lastStormT = null) {
  const m = MORPHOLOGY[spotId]?.survey; if (!m?.date) return null;
  const t = Date.parse(m.date + 'T12:00:00Z'), ageDays = Math.round((now - t) / 86400e3);
  return { source: m.source, date: m.date, ageDays, predatesLastStorm: Number.isFinite(lastStormT) ? lastStormT > t : null, kind: 'dated-observation' };
}
// Sediment: no grain-size survey for these beaches in hand. Dean equilibrium-profile A is therefore
// given as a RANGE for typical Delaware ocean-beach sand (D50 0.25–0.5 mm → A ≈ 0.10–0.16 m^(1/3),
// Dean 1991 / Moore 1982 relation) — an assumption, labelled wherever it is used.
export const DEAN_A_RANGE = [0.10, 0.16];
