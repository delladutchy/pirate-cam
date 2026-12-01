// Leakage-free hindcast of the near-term buoy correction (tests only; not loaded by the app).
//
// For every hourly issue time T the forecast is built exactly as the app would have built it at T:
//   model     the newest NWPS run whose GRIB was POSTED on NOMADS at or before T (not its cycle time)
//   buoy      spectra whose record time + availability latency ≤ T (NDBC realtime2 data_spec for the
//             hh:00 record carried Last-Modified ≈ hh:10 on 2026-11-29; latency is a parameter)
//   wind      for classifying those spectra: observed Lewes wind at or before the record time
//             (CO-OPS 8557380; the observation is older than T, so it was available)
// and verified against the buoy at T + lead (lead 1–24 h), classified with the wind observed then.
// Everything at or after T is touched only by the verification step, and `audit` records the newest
// timestamp each input used so a test can assert none was later than T.
import { readFileSync } from 'fs';
import { spectraFromFiles, partitionSpectrum } from '../../api/buoy.js';
import { wrapRun } from '../../js/data/nwps.js';
import { buildCorrection, applyCorrection } from '../../js/engine/correction.js';
import { seaState } from '../../js/engine/spectrum.js';

const HOUR = 3600e3, FT = 3.28084, KT_MPH = 1.15078;
const fx = new URL('../fixtures/', import.meta.url);

export function loadArchive() {
  const dir = new URL('ndbc/spectra-2026-11-25_29/', fx);
  const texts = Object.fromEntries(['data_spec', 'swdir', 'swdir2', 'swr1', 'swr2'].map(k => [k, readFileSync(new URL('44084.' + k, dir), 'utf8')]));
  const records = spectraFromFiles(texts, 400).map(s => ({ t: new Date(s.t).toISOString(), tm: s.t, ...partitionSpectrum(s.bands) })).sort((a, b) => a.tm - b.tm);
  const wind = JSON.parse(readFileSync(new URL('coops/8557380.wind.2026-11-24_29.json', fx), 'utf8')).data
    .map(([t, kt, d]) => ({ tm: Date.parse(t.replace(' ', 'T') + 'Z'), mph: kt * KT_MPH, fromDeg: d })).filter(w => Number.isFinite(w.mph) && Number.isFinite(w.fromDeg)).sort((a, b) => a.tm - b.tm);
  const R = JSON.parse(readFileSync(new URL('nwps/runs-2026112500-2026112818.json', fx), 'utf8'));
  const runs = Object.entries(R).filter(([k]) => /^\d{10}$/.test(k)).map(([run, v]) => ({ run, posted: Date.parse(v.posted), json: { run, runTime: v.refTime, maxFh: 30, points: { bethany: v.bethany } } })).sort((a, b) => a.posted - b.posted);
  return { records, wind, runs };
}

/** Observed wind at time t using only observations at or before `limit` (≤ 2 h old). */
const windObs = (wind, t, limit) => { let w = null; for (const x of wind) { if (x.tm > Math.min(t, limit)) break; w = x; } return w && t - w.tm <= 2 * HOUR ? { mph: w.mph, fromDeg: w.fromDeg, source: 'obs', tm: w.tm } : null; };

export function hindcast({ records, wind, runs }, { latencyMin = 20, facing = 100, node = { id: 'bethany', lat: 38.536, lon: -75.0423 }, from, to, stepMin = 60, offsetMin = 0, minLeadH = 1 } = {}) {
  const rows = [], audit = [];
  const first = from ?? runs[0].posted, last = to ?? records[records.length - 1].tm;
  for (let T = Math.ceil(first / HOUR) * HOUR + offsetMin * 60e3; T <= last; T += stepMin * 60e3) {
    const run = runs.filter(r => r.posted <= T).pop(); if (!run) continue;
    const avail = records.filter(r => r.tm + latencyMin * 60e3 <= T);
    const nw = wrapRun(run.json, { now: T });
    const windAt = d => windObs(wind, d.getTime(), d.getTime());   // classification wind: obs ≤ record time (< T)
    const c = buildCorrection({ records: avail, nwps: nw, nodes: [node], windAt, now: T, facing });
    const used = c.pairs || [];
    audit.push({ T, runPosted: run.posted, newestRecord: avail.length ? avail[avail.length - 1].tm : null, newestPair: used.length ? Math.max(...used.map(p => p.t.getTime())) : null, status: c.status });
    const lastAvail = avail[avail.length - 1];
    const persist = lastAvail ? seaState(lastAvail, windAt(new Date(lastAvail.tm)), facing) : null;
    const prevAvail = avail[avail.length - 2], prev = prevAvail && lastAvail.tm - prevAvail.tm <= 1.5 * HOUR ? seaState(prevAvail, windAt(new Date(prevAvail.tm)), facing) : null;
    const m0 = lastAvail ? nw.at(node.id, new Date(lastAvail.tm)) : null;          // model at the last measurement (posted run)
    for (const r of records) {
      const lead = (r.tm - T) / HOUR; if (!(lead >= minLeadH && lead <= 24)) continue;
      const m = nw.at(node.id, new Date(r.tm)); if (!m) continue;
      const f = c.status === 'ok' ? c.factorsFor(node, new Date(r.tm)) : { total: 1, swell: 1, weight: 0, swellWeight: 0 };
      const mc = applyCorrection(m, f);
      const truth = seaState(r, windObs(wind, r.tm, r.tm), facing);          // verification side only
      if (!truth) continue;
      const L = (a, b) => (a > 0 && b > 0 ? Math.log(a / b) : null);
      rows.push({ T, run: run.run, lead, storm: truth.totalHm0 >= 2,
        rawT: L(m.ft / FT, truth.totalHm0), corT: L(mc.ft / FT, truth.totalHm0), cbT: f.baselines ? L(m.ft * f.baselines.corrected.total / FT, truth.totalHm0) : null,
        cbS: f.baselines && truth.classified && m.swellFt != null ? L(Math.min(m.ft * f.baselines.corrected.total, m.swellFt * f.baselines.corrected.swell) / FT, truth.onshoreSwellHm0) : null, perT: persist ? L(persist.totalHm0, truth.totalHm0) : null,
        rawS: truth.classified && m.swellFt != null ? L(m.swellFt / FT, truth.onshoreSwellHm0) : null,
        corS: truth.classified && mc.swellFt != null ? L(mc.swellFt / FT, truth.onshoreSwellHm0) : null,
        perS: persist?.classified && truth.classified ? L(persist.onshoreSwellHm0, truth.onshoreSwellHm0) : null, w: f.weight, ws: f.swellWeight, facT: f.total, facS: f.swell, modelFt: m.ft,
        // raw ingredients for offline blends (all known at T): logs in metres
        L0: lastAvail ? (r.tm - lastAvail.tm) / HOUR : null,
        obs0T: persist?.totalHm0 ?? null, obs0S: persist?.classified ? persist.onshoreSwellHm0 : null,
        obs1T: prev?.totalHm0 ?? null, obs1S: prev?.classified ? prev.onshoreSwellHm0 : null,
        mod0T: m0 ? m0.ft / FT : null, mod0S: m0?.swellFt != null ? m0.swellFt / FT : null,
        modT: m.ft / FT, modS: m.swellFt != null ? m.swellFt / FT : null,
        truthT: truth.totalHm0, truthS: truth.classified ? truth.onshoreSwellHm0 : null, tm: r.tm });
    }
  }
  return { rows, audit };
}

/** Geometric mean absolute error (×factor) and bias per lead bin. */
export function summarize(rows, bins = [[0, 1], [1, 3], [3, 6], [6, 12], [12, 24]], filter = () => true) {
  const g = (s, k) => { const v = s.map(r => r[k]).filter(Number.isFinite); return v.length ? { n: v.length, mae: Math.exp(v.reduce((a, x) => a + Math.abs(x), 0) / v.length), bias: Math.exp(v.reduce((a, x) => a + x, 0) / v.length) } : null; };
  return bins.map(([lo, hi]) => { const s = rows.filter(r => r.lead >= lo && r.lead < hi + (hi === 24 ? 1e-9 : 0) && filter(r)); if (!s.length) return { lead: `${lo}–${hi} h` }; return { lead: `${lo}–${hi} h`, ...Object.fromEntries(['rawT', 'cbT', 'corT', 'perT', 'rawS', 'cbS', 'corS', 'perS'].map(k => [k, g(s, k)])) }; });
}
