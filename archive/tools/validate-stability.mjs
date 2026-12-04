// Validation of the session-window layer against what happened next, from the archive alone.
//   node archive/tools/validate-stability.mjs <archive dir> [--json]
//
// For every archived hour H with stability classes (engines ≥ 2026-12-01):
//   • issued: the class each sport got for "now" at H (row 0), and the score it started from;
//   • realized: the app's own NOWCAST at H+1 … H+horizon (row 0 of each later bundle: observed wind,
//     the buoy-corrected wave model, the tide) classified with the same thresholds.
//   A nowcast is not a measurement of the surf — it is the best record of conditions the archive has.
//   Until camera / session observations exist, this checks whether the forecast trajectory anticipated
//   the later nowcasts, not whether riders found it so.
// Also reported:
//   • water level: the issued residual at lead L (original rule `anomalyFt`, two-gauge `anomalyV2Ft`)
//     vs the two-gauge residual measured at H+L;
//   • pressure: after a "falling quickly" note, how often the nowcast wind changed within the horizon.
import { listBundles, readBundle } from './bundles.mjs';
import { STABILITY_CALIBRATION as C } from '../../js/config/calibration.js';
import { isMain } from './is-main.mjs';

const H = 3600e3, FT = 3.28084;
const SPORTS = [['skim', 'stabSkim'], ['body', 'stabBody'], ['surf', 'stabSurf']];

/** Realized class from a start score and the later nowcast scores [{lead (h), v}] (same thresholds as engine/stability.js). */
export function realizedClass(a, later, cfg = C) {
  const k = later.filter(q => Number.isFinite(q.v) && q.lead > 0 && q.lead <= cfg.horizonH);
  if (!Number.isFinite(a) || k.length < Math.ceil(cfg.horizonH * 0.5)) return null;
  const lo = Math.min(...k.map(q => q.v)), hi = Math.max(...k.map(q => q.v));
  if (Math.max(a, hi) < cfg.minRelevant) return 'stable';
  const fast = k.filter(q => q.lead <= cfg.fastH).map(q => q.v);
  if (fast.length && a - Math.min(...fast) >= cfg.fastPts) return 'closing-fast';
  const down = k.find(q => q.v <= a - cfg.changePts), up = k.find(q => q.v >= a + cfg.changePts);
  if (down && (!up || down.lead <= up.lead)) return 'closing';
  if (up) return 'improving';
  return 'stable';
}
const family = c => (c === 'closing-fast' ? 'closing' : c);

/** Collect per-hour "now" rows per spot from the bundles. */
export function nowRows(dir) {
  const out = new Map();   // spot → [{ t (ms), cols, row, inputs }]
  for (const p of listBundles(dir)) {
    const { tables } = readBundle(p);
    for (const f of tables.forecasts || []) {
      const h = JSON.parse(f.hours), i = name => h.columns.indexOf(name);
      if (!h.rows.length) continue;
      const rows = h.rows.map(r => ({ t: Date.parse(r[i('t')]), get: n => (i(n) >= 0 ? r[i(n)] : undefined) }));
      (out.get(f.spot_id) || out.set(f.spot_id, []).get(f.spot_id)).push({ t: rows[0].t, issued: Date.parse(f.issued_at), rows, inputs: f.inputs || {} });
    }
  }
  for (const a of out.values()) a.sort((x, y) => x.t - y.t);
  return out;
}

export function validate(dir, cfg = C) {
  const byspot = nowRows(dir);
  const confusion = {}, wl = { v1: [], v2: [] }, pressure = { notes: 0, followedByChange: 0, quiet: 0, quietChange: 0 };
  for (const [spot, hours] of byspot) for (const h of hours) {
    const later = hours.filter(x => x.t > h.t && x.t - h.t <= cfg.horizonH * H + 20 * 60e3);
    const r0 = h.rows[0];
    for (const [k, col] of SPORTS) {
      const issued = r0.get(col);
      if (!issued || issued === 'uncertain' || issued === 'shifting') continue;
      if (r0.get('skimmable') === false) continue;
      const real = realizedClass(r0.get(k), later.map(x => ({ lead: (x.t - h.t) / H, v: x.rows[0].get(k) })), cfg);
      if (!real) continue;
      const key = `${family(issued)}→${family(real)}`;
      (confusion[k] ||= {})[key] = (confusion[k][key] || 0) + 1;
    }
    // water level: the issued series at lead L vs the two-gauge "now" measured at H+L
    for (const x of later) {
      const m = x.inputs?.waterLevel; if (!m || m.status !== 'live' || !Number.isFinite(m.nowM)) continue;
      const row = h.rows.find(q => Math.abs(q.t - x.t) <= 8 * 60e3); if (!row) continue;
      const lead = Math.round((x.t - h.t) / H), truth = m.nowM * FT;
      if (Number.isFinite(row.get('anomalyFt'))) wl.v1.push({ lead, err: Math.abs(row.get('anomalyFt') - truth) });
      if (Number.isFinite(row.get('anomalyV2Ft'))) wl.v2.push({ lead, err: Math.abs(row.get('anomalyV2Ft') - truth) });
    }
    // pressure: did the nowcast wind change (relation flip, ≥ 70° shift, or ≥ 8 mph) within the horizon?
    const p = h.inputs?.stabilityNow?.pressure;
    if (p?.status === 'ok') {
      const w0 = { mph: r0.get('windMph'), dir: r0.get('windFrom') };
      const changed = later.some(x => { const m = x.rows[0].get('windMph'), d = x.rows[0].get('windFrom'); return Number.isFinite(m) && Number.isFinite(w0.mph) && (Math.abs(m - w0.mph) >= 8 || (Number.isFinite(d) && Number.isFinite(w0.dir) && Math.min(m, w0.mph) >= 6 && Math.abs(((d - w0.dir) % 360 + 540) % 360 - 180) >= 70)); });
      if (p.trend === 'falling-rapidly') { pressure.notes++; if (changed) pressure.followedByChange++; }
      else { pressure.quiet++; if (changed) pressure.quietChange++; }
    }
  }
  const mae = a => (a.length ? Math.round(a.reduce((s, x) => s + x.err, 0) / a.length * 1000) / 1000 : null);
  const summary = {};
  for (const [k, c] of Object.entries(confusion)) {
    const n = Object.values(c).reduce((a, b) => a + b, 0), get = (i, r) => c[`${i}→${r}`] || 0;
    const issuedClosing = get('closing', 'closing') + get('closing', 'improving') + get('closing', 'stable');
    const realClosing = get('closing', 'closing') + get('improving', 'closing') + get('stable', 'closing');
    summary[k] = { n, confusion: c, closingPrecision: issuedClosing ? +(get('closing', 'closing') / issuedClosing).toFixed(2) : null, closingRecall: realClosing ? +(get('closing', 'closing') / realClosing).toFixed(2) : null,
      stableAgreement: (get('stable', 'stable') + get('stable', 'closing') + get('stable', 'improving')) ? +(get('stable', 'stable') / (get('stable', 'stable') + get('stable', 'closing') + get('stable', 'improving'))).toFixed(2) : null };
  }
  return { hours: [...byspot.values()].reduce((a, x) => a + x.length, 0), stability: summary,
    waterLevel: { pairs: wl.v2.length, maeFtOriginalRule: mae(wl.v1), maeFtTwoGauge: mae(wl.v2), note: 'truth = two-gauge residual measured later (same gauges), so the two-gauge rule has a home advantage at lead 0 only' },
    pressure: { ...pressure, rateAfterFall: pressure.notes ? +(pressure.followedByChange / pressure.notes).toFixed(2) : null, rateOtherwise: pressure.quiet ? +(pressure.quietChange / pressure.quiet).toFixed(2) : null } };
}

if (isMain(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: node archive/tools/validate-stability.mjs <archive dir>'); process.exit(1); }
  console.log(JSON.stringify(validate(dir), null, 1));
}
