import { feature } from './features.js';
// Rider preferences for Bodyboard and Surf (Skim has its own engine and calibration). Breaking height
// in feet (engine/surf.js surf height). These are DEFAULT, documented starting points for a typical
// rider at Delaware beach breaks — not universal truths and not locally validated. The structure lets
// a rider choose or later edit a preset; the app uses `default` until rider preferences are built.
//
// sizeKnots: preference q (0..1) by breaking height — smooth, peaked (no flat "ideal band" that rates
// thigh-high and head-high alike). periodS: band with full credit; wind.maxGoodMph: wind tolerance.
// Heights are the app's ESTIMATED breaking-wave face height (surfHeightK × Komar–Gaughan, ft) — a
// model of face height, not a measurement; it is labelled "est." wherever it is shown.
// Climatology check (NDBC 44084, 45 days to 2026-11-28, total-Hs basis): estimated surf height p50
// 2.2 ft, p90 4.4 ft, p98 6.4 ft — so a 4–6 ft peak sits on the good-but-attainable days for Delaware
// beach breaks; bigger days are rarer and close out more often (closeouts: engine/sports.js).
export const RIDER_PRESETS = {
  body: {
    // conventional prone riding at a beach break: punchy waist-to-head-high peaks
    default: { label: 'Bodyboard — beach break (default)', sizeKnots: [[0.8, 0], [1.5, 0.2], [2, 0.42], [3, 0.8], [4, 1], [5, 0.97], [6, 0.85], [7.5, 0.62], [10, 0.3], [13, 0.1]], periodS: { idealMin: 8, idealMax: 14 }, maxGoodMph: 14 },
    // steep, dumping shorebreak: rideable small, quickly dangerous when big
    shorebreak: { label: 'Bodyboard — steep shorebreak', sizeKnots: [[0.8, 0], [1.5, 0.35], [2, 0.62], [3, 0.95], [3.5, 1], [4.5, 0.85], [6, 0.55], [8, 0.2], [10, 0.05]], periodS: { idealMin: 8, idealMax: 15 }, maxGoodMph: 12 },
    // dropknee: needs a bit more face and a more open wave
    dropknee: { label: 'Bodyboard — dropknee', sizeKnots: [[1, 0], [2, 0.3], [3, 0.7], [4, 0.95], [5, 1], [6.5, 0.85], [8, 0.6], [11, 0.25], [14, 0.08]], periodS: { idealMin: 9, idealMax: 15 }, maxGoodMph: 12 },
  },
  surf: {
    // recreational shortboard / funboard at Delaware beach breaks: best around 4–6 ft faces
    default: { label: 'Surf — recreational (default)', sizeKnots: [[1, 0], [1.5, 0.08], [2, 0.25], [3, 0.6], [4, 0.92], [5, 1], [6, 0.95], [7, 0.82], [8.5, 0.6], [11, 0.3], [14, 0.12]], periodS: { idealMin: 8, idealMax: 15 }, maxGoodMph: 12 },
    longboard: { label: 'Surf — longboard', sizeKnots: [[0.8, 0], [1.2, 0.3], [2, 0.72], [2.5, 0.9], [3, 1], [4, 1], [5, 0.8], [6.5, 0.5], [8, 0.25], [10, 0.08]], periodS: { idealMin: 8, idealMax: 16 }, maxGoodMph: 10 },
    advanced: { label: 'Surf — larger waves', sizeKnots: [[2, 0], [3, 0.25], [5, 0.7], [6, 0.9], [7, 1], [10, 1], [14, 0.85], [18, 0.6]], periodS: { idealMin: 9, idealMax: 18 }, maxGoodMph: 14 },
  },
};

// Earlier presets (sports engine 1.2.0), used when the surfPresetsV2 flag is off.
export const RIDER_PRESETS_V1 = {
  body: {
    default: { label: 'Bodyboard (default)', sizeKnots: [[0.8, 0], [1.5, 0.2], [2, 0.4], [3, 0.72], [4, 0.95], [5, 1], [6, 0.95], [7.5, 0.75], [10, 0.45], [13, 0.2]], periodS: { idealMin: 8, idealMax: 14 }, maxGoodMph: 14 },
    shorebreak: { label: 'Shorebreak / dropknee', sizeKnots: [[0.8, 0], [1.5, 0.3], [2.5, 0.7], [3.5, 1], [5, 1], [6.5, 0.75], [9, 0.35], [12, 0.1]], periodS: { idealMin: 8, idealMax: 15 }, maxGoodMph: 14 },
  },
  surf: {
    default: { label: 'Shortboard (default)', sizeKnots: [[1, 0], [1.5, 0.1], [2, 0.25], [3, 0.55], [4, 0.8], [5, 0.95], [6, 1], [8, 1], [10, 0.8], [14, 0.4]], periodS: { idealMin: 8, idealMax: 15 }, maxGoodMph: 12 },
    longboard: { label: 'Longboard', sizeKnots: [[0.8, 0], [1.2, 0.3], [2, 0.7], [3, 1], [4.5, 1], [6, 0.7], [8, 0.35], [10, 0.1]], periodS: { idealMin: 8, idealMax: 16 }, maxGoodMph: 10 },
    advanced: { label: 'Bigger-wave surfer', sizeKnots: [[1.5, 0], [3, 0.3], [5, 0.75], [7, 1], [12, 1], [16, 0.8], [20, 0.5]], periodS: { idealMin: 9, idealMax: 18 }, maxGoodMph: 14 },
  },
};

/** The preset for a sport ('body' | 'surf') and rider choice; unknown names fall back to default. */
export const riderPreset = (sport, name = 'default') => { const T = feature('surfPresetsV2') ? RIDER_PRESETS : RIDER_PRESETS_V1; return T[sport]?.[name] || T[sport]?.default || null; };
