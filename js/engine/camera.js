// Camera observation INTERFACE (no image analysis is implemented). A future analyzer of the public
// skim-cam frames may produce a CameraFrameReading; this module turns it into an observation the
// calibration loop (engine/observations.js) accepts — or rejects it.
//
// Integrity rules (spec §camera):
//  - image-space ratios only (0..1 of the frame), never physical distances, heights or sand firmness;
//  - categorical flags only, with the analyzer's own confidence; reliability is capped well below a
//    person's report;
//  - nothing here fetches, probes or reloads a camera, and nothing reads private / hidden streams —
//    an analyzer may only use frames the public page already shows to the user.
//
// CameraFrameReading = {
//   spotId, cameraId, t (ISO frame time),
//   breakLineY?:     0..1  (fraction of frame height where the main break line sits; 1 = bottom)
//   waterlineY?:     0..1  (fraction of frame height of the swash / waterline)
//   outerBreakOnly?: boolean (breaking seen only beyond the analyzer's outer-bar region)
//   closeouts?:      boolean (long straight-in lines with no shoulder)
//   runwayVisible?:  boolean (wet sand between waterline and dry beach visible)
//   confidence:      0..1  (the analyzer's own)
// }
export const CAMERA_MAX_RELIABILITY = 0.5;
const FORBIDDEN = ['breakingFt', 'heightFt', 'distanceM', 'distanceFt', 'sand_state', 'firmness', 'slope'];
const ratio = x => x == null || (Number.isFinite(x) && x >= 0 && x <= 1);

export function validateCameraReading(r) {
  const err = [];
  if (!r || typeof r.spotId !== 'string' || typeof r.cameraId !== 'string') err.push('spotId/cameraId');
  if (!r || !Number.isFinite(Date.parse(r.t))) err.push('t');
  if (r && !ratio(r.breakLineY)) err.push('breakLineY must be a 0..1 image ratio');
  if (r && !ratio(r.waterlineY)) err.push('waterlineY must be a 0..1 image ratio');
  if (!r || !(Number.isFinite(r.confidence) && r.confidence >= 0 && r.confidence <= 1)) err.push('confidence');
  for (const k of FORBIDDEN) if (r && k in r) err.push(`${k}: cameras report image-space ratios only`);
  return err;
}

/** → observation (source 'camera') or throws. `predicted` is the forecast showing at frame time. */
export function cameraObservation(r, predicted = {}) {
  const err = validateCameraReading(r);
  if (err.length) throw new Error('invalid camera reading: ' + err.join(', '));
  const observed = {};
  if (Number.isFinite(r.breakLineY) && Number.isFinite(r.waterlineY)) {
    // gap between break line and waterline as a share of the frame — proximity class only
    const gap = Math.abs(r.waterlineY - r.breakLineY);
    observed.shorebreakProximity = gap < 0.12 ? 'close' : gap < 0.3 ? 'mid' : 'far';
  }
  if (r.outerBreakOnly === true) observed.outerBarOnly = true;
  if (r.closeouts === true) observed.closeouts = true;
  return {
    id: `cam:${r.cameraId}:${r.t}`, spotId: r.spotId, t: new Date(r.t).toISOString(), source: 'camera',
    reliability: Math.min(CAMERA_MAX_RELIABILITY, r.confidence), observed, predicted,
  };
}
