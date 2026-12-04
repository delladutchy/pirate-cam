// Evaluation reports from the archive — 7, 14, 30, 60 and 90 days (or any window).
//   node archive/tools/evaluate.mjs <archive dir> [--out reports/] [--days 7,14,30,60,90] [--end 2027-01-01T00]
// Writes eval-<N>d.md and eval-<N>d.json per window (a window longer than the data is reported as such).
//
// Three kinds of evidence, kept apart on purpose:
//  A. ENVIRONMENTAL forecast accuracy — issued forecasts vs NOAA measurements archived later:
//     waves (NWPS / hybrid at each beach's node vs buoy 44084 — offshore, so a location bias is expected;
//     skill is judged against persistence of the buoy), wave period, wind (vs the beach's CO-OPS station),
//     water-level residual (both rules vs the measured observed − predicted residual).
//  B. SESSION-WINDOW checks — (1) do the named causes happen? a wind-driven "closing" is checked against the
//     observed wind, a wave-driven one against the buoy; tide causes are deterministic and only counted;
//     (2) observed deteriorations that were not flagged; (3) consistency with the app's own later nowcasts.
//     (3) is NOT ground truth: it compares the app with itself.
//  C. SKIMBOARDING QUALITY — only rider-logged sessions / calibration observations in v1/journal are
//     independent of the app. Reported when present; nothing here treats a rating as truth.
// Reports never change production settings; they are evidence for a reviewed decision.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { listBundles, readBundle } from './bundles.mjs';
import { realizedClass } from './validate-stability.mjs';
import { spots as SPOTS } from '../../js/config/spots.js';
import { WATER_LEVEL_CALIBRATION as WL } from '../../js/config/calibration.js';
import { isMain } from './is-main.mjs';

const H = 3600e3, M_FT = 3.28084, KN_MPH = 1.15078;
const KEEP = ['skim', 'body', 'surf', 'skimmable', 'hsFt', 'modelFt', 'tp', 'windMph', 'windFrom', 'anomalyFt', 'anomalyV2Ft'];
const LEADS = [[0, 3], [3, 6], [6, 12], [12, 24], [24, 48], [48, 72], [72, 120], [120, 168]];
const leadBin = l => { for (const [a, b] of LEADS) if (l >= a && l < b) return `${a}-${b}h`; return null; };
const ang = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const r3 = x => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const FACING = Object.fromEntries(SPOTS.map(s => [s.id, s.profile?.shoreFacingDeg ?? null]));
const OBS_STATION = Object.fromEntries(SPOTS.map(s => [s.id, s.sources?.obs ?? null]));
const relation = (facing, mph, from) => (!Number.isFinite(mph) ? null : mph < 3 ? 'calm' : facing == null || !Number.isFinite(from) ? null : ang(from, facing + 180) <= 45 ? 'offshore' : ang(from, facing + 180) >= 135 ? 'onshore' : 'cross-shore');
const onshoreComp = (facing, mph, from) => mph * Math.cos(ang(from, facing) * Math.PI / 180);   // + toward the beach

/** Error accumulator: n, MAE, bias, RMSE (and skill vs a baseline when given). */
class Acc {
  constructor() { this.n = 0; this.abs = 0; this.sum = 0; this.sq = 0; this.base = 0; this.nb = 0; }
  add(err, baseErr) { if (!Number.isFinite(err)) return; this.n++; this.abs += Math.abs(err); this.sum += err; this.sq += err * err; if (Number.isFinite(baseErr)) { this.base += Math.abs(baseErr); this.nb++; } }
  get out() { if (!this.n) return null; const mae = this.abs / this.n; return { n: this.n, mae: r3(mae), bias: r3(this.sum / this.n), rmse: r3(Math.sqrt(this.sq / this.n)), ...(this.nb ? { persistenceMae: r3(this.base / this.nb), skill: r3(1 - mae / (this.base / this.nb)) } : {}) }; }
}
const acc = (o, ...keys) => { let x = o; for (const k of keys.slice(0, -1)) x = x[k] ||= {}; return x[keys.at(-1)] ||= new Acc(); };
const flatten = o => (o instanceof Acc ? o.out : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, flatten(v)])) : o);

/** Load the archive once: forecasts, observation series, prediction series (from recorded inputs), journal. */
export function loadArchive(dir) {
  const fc = [], buoy = new Map(), wind = {}, wl = {}, pred = {}, bodies = new Map();
  const files = listBundles(dir);
  for (const p of files) {
    const { header, tables } = readBundle(p);
    for (const r of tables.buoy_bulk || []) { const v = parseFloat(r.row?.WVHT), d = parseFloat(r.row?.DPD); if (Number.isFinite(v)) buoy.set(Date.parse(r.t), { hsM: v, dpd: Number.isFinite(d) ? d : null }); }
    for (const r of tables.coops_obs || []) {
      const t = Date.parse(r.t), v = r.value || {};
      if (r.product === 'wind') { const s = parseFloat(v.s), d = parseFloat(v.d); if (Number.isFinite(s)) (wind[r.station] ||= new Map()).set(t, { mph: s * KN_MPH, from: Number.isFinite(d) ? d : null }); }
      if (r.product === 'water_level') { const x = parseFloat(v.v); if (Number.isFinite(x)) (wl[r.station] ||= new Map()).set(t, x); }
    }
    for (const r of tables.inputs || []) {
      if (r.body != null) bodies.set(r.sha256, r.body);
      const m = /product=predictions&datum=MLLW&range=\d+&station=(\d+)/.exec(r.url); if (!m) continue;
      const body = r.body ?? bodies.get(r.sha256); if (!body) continue;
      try { for (const q of JSON.parse(body).predictions || []) (pred[m[1]] ||= new Map()).set(Date.parse(q.t.replace(' ', 'T') + ':00Z'), parseFloat(q.v)); } catch {}
    }
    for (const f of tables.forecasts || []) {
      const h = JSON.parse(f.hours), ix = Object.fromEntries(h.columns.map((c, i) => [c, i]));
      // keep only the columns the evaluation reads (90 days ≈ 1.8 M rows: full rows would not fit comfortably)
      const keep = KEEP.filter(c => c in ix);
      const inp = f.inputs || {};
      fc.push({ spot: f.spot_id, issued: Date.parse(header.collectedAt || f.issued_at),
        inputs: { waterLevel: inp.waterLevel ? { stations: inp.waterLevel.stations } : null, stabilityNow: inp.stabilityNow ? { sports: inp.stabilityNow.sports, pressure: inp.stabilityNow.pressure } : null },
        rows: h.rows.map(r => { const o = { t: Date.parse(r[ix.t]) }; for (const c of keep) o[c] = r[ix[c]]; return { t: o.t, g: c => o[c] }; }) });
    }
  }
  const journal = [], jroot = join(dir, 'v1', 'journal');
  const walk = d => { if (!existsSync(d)) return; for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.json')) { try { journal.push(JSON.parse(readFileSync(p, 'utf8'))); } catch {} } } };
  walk(jroot);
  return { fc, buoy, wind, wl, pred, journal, hours: files.length };
}

/** Nearest value in a time-keyed Map within tol (binary search on a cached sorted key list). */
const keyCache = new WeakMap();
function near(map, t, tolMs) {
  if (!map || !Number.isFinite(t)) return null;
  let ks = keyCache.get(map); if (!ks || ks.length !== map.size) { ks = [...map.keys()].sort((a, b) => a - b); keyCache.set(map, ks); }
  let lo = 0, hi = ks.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ks[mid] < t) lo = mid + 1; else hi = mid; }
  let best = null, d = Infinity;
  for (const i of [lo - 1, lo]) if (i >= 0 && i < ks.length && Math.abs(ks[i] - t) < d) { d = Math.abs(ks[i] - t); best = ks[i]; }
  return best != null && d <= tolMs ? map.get(best) : null;
}
const buoyAt = (A, t) => near(A.buoy, t, 40 * 6e4);
const residualAt = (A, st, t) => { const o = near(A.wl[st], t, 6 * 6e4), p = near(A.pred[st], t, 6 * 6e4); return o != null && p != null ? (o - p) : null; };   // ft

/** Observed regimes at time t (several may apply). */
export function regimesAt(A, t, station = '8557380') {
  const out = [], w = near(A.wind[station], t, 12 * 6e4), b = buoyAt(A, t), r = residualAt(A, '8557380', t);
  if (w && b && w.mph < 8 && b.hsM < 0.6) out.push('calm');
  if (w && Number.isFinite(w.from) && (w.from <= 90 || w.from >= 350) && w.mph >= 15) out.push('northeast-wind');
  const w3a = near(A.wind[station], t - 3 * H, 12 * 6e4), w3b = near(A.wind[station], t + 3 * H, 12 * 6e4);
  if (w3a && w3b && Number.isFinite(w3a.from) && Number.isFinite(w3b.from) && w3a.mph >= 8 && w3b.mph >= 8 && ang(w3a.from, w3b.from) >= 90) out.push('frontal-passage');
  if (b && b.hsM >= 2) out.push('storm-waves');
  if (r != null && r / M_FT >= 0.3) out.push('surge');
  if (r != null && r / M_FT <= WL.offsetM - 0.15) out.push('setdown');
  return out.length ? out : ['other'];
}

export function evaluate(A, { from = -Infinity, to = Infinity, horizonH = 6 } = {}) {
  const env = {}, stab = { causes: {}, unflagged: {}, consistency: {} }, notes = [];
  const fcs = A.fc.filter(f => f.issued >= from && f.issued < to);
  const issuedHours = new Set(fcs.map(f => f.issued)).size;
  for (const f of fcs) {
    const st = OBS_STATION[f.spot] || '8557380', facing = FACING[f.spot];
    const b0 = buoyAt(A, f.issued), w0obs = near(A.wind[st], f.issued, 12 * 6e4);
    for (const row of f.rows) {
      const lead = (row.t - f.issued) / H, bin = leadBin(lead); if (!bin) continue;
      const regimes = regimesAt(A, row.t, st);
      // waves: forecast vs buoy (persistence = buoy at issue time)
      const b = buoyAt(A, row.t);
      if (b) {
        const obsFt = b.hsM * M_FT;
        for (const [name, col] of [['used (hybrid)', 'hsFt'], ['raw model', 'modelFt']]) {
          const v = row.g(col); if (!Number.isFinite(v)) continue;
          const e = v - obsFt, base = b0 ? b0.hsM * M_FT - obsFt : null;
          acc(env, 'waveHeightFt', name, 'byLead', bin).add(e, base);
          acc(env, 'waveHeightFt', name, 'byBeach', f.spot).add(e, base);
          for (const g of regimes) acc(env, 'waveHeightFt', name, 'byRegime', g).add(e, base);
        }
        const tp = row.g('tp'); if (Number.isFinite(tp) && Number.isFinite(b.dpd)) acc(env, 'wavePeriodS', 'byLead', bin).add(tp - b.dpd, b0?.dpd != null ? b0.dpd - b.dpd : null);
      }
      // wind: forecast (leads ≥ 1 h: lead 0 is itself the observation) vs the beach's CO-OPS station
      const w = near(A.wind[st], row.t, 12 * 6e4), fm = row.g('windMph'), fd = row.g('windFrom');
      if (w && lead >= 1 && Number.isFinite(fm)) {
        const base = w0obs ? w0obs.mph - w.mph : null;
        acc(env, 'windSpeedMph', 'byLead', bin).add(fm - w.mph, base);
        acc(env, 'windSpeedMph', 'byBeach', f.spot).add(fm - w.mph, base);
        for (const g of regimes) acc(env, 'windSpeedMph', 'byRegime', g).add(fm - w.mph, base);
        if (Number.isFinite(fd) && Number.isFinite(w.from) && w.mph >= 5 && fm >= 5) { acc(env, 'windDirDeg', 'byLead', bin).add(ang(fd, w.from)); for (const g of regimes) acc(env, 'windDirDeg', 'byRegime', g).add(ang(fd, w.from)); }
        const rf = relation(facing, fm, fd), ro = relation(facing, w.mph, w.from);
        if (rf && ro) acc(env, 'windRelationAgreement', 'byLead', bin).add(rf === ro ? 0 : 1);
      }
      // water level: both rules vs the measured residual, blended with the issue-time gauge weights
      const gauges = (f.inputs?.waterLevel?.stations || []).filter(s => s.used && s.w > 0);
      const truth = gauges.length ? gauges.reduce((a, s) => { const r = residualAt(A, s.id, row.t); return a == null || r == null ? null : a + s.w * r; }, 0) : (() => { const r = residualAt(A, '8557380', row.t); return r; })();
      if (truth != null && lead > 0) {
        const v1 = row.g('anomalyFt'), v2 = row.g('anomalyV2Ft');
        if (Number.isFinite(v1)) { acc(env, 'waterResidualFt', 'production rule', 'byLead', bin).add(v1 - truth); for (const g of regimes) acc(env, 'waterResidualFt', 'production rule', 'byRegime', g).add(v1 - truth); }
        if (Number.isFinite(v2)) { acc(env, 'waterResidualFt', 'two-gauge (shadow)', 'byLead', bin).add(v2 - truth); for (const g of regimes) acc(env, 'waterResidualFt', 'two-gauge (shadow)', 'byRegime', g).add(v2 - truth); }
      }
    }
    // session windows (issued at "now")
    const sn = f.inputs?.stabilityNow; if (!sn?.sports) continue;
    const r0 = f.rows[0];
    if (r0?.g('skimmable') === false) continue;
    const wAt = t => near(A.wind[st], t, 12 * 6e4);
    const wStart = wAt(f.issued);
    for (const [k, r] of Object.entries(sn.sports)) {
      // (1) named causes vs what was observed
      if (['closing', 'closing-fast', 'improving'].includes(r.class) && r.drivers?.length) {
        const cause = r.drivers[0].key, at = Date.parse(r.at ?? NaN), dir = r.class === 'improving' ? 1 : -1;
        let verdict = 'unverifiable';
        if (cause === 'tide') verdict = 'deterministic';
        else if (cause === 'wind' && wStart && Number.isFinite(at)) {
          const w1 = [0, 1, -1, 2].map(d => wAt(at + d * H)).find(Boolean);
          if (w1 && Number.isFinite(w1.from) && Number.isFinite(wStart.from) && facing != null) {
            const dOn = onshoreComp(facing, w1.mph, w1.from) - onshoreComp(facing, wStart.mph, wStart.from), dv = w1.mph - wStart.mph;
            // worse for a session: more onshore component or much more wind; better: the reverse
            const happened = dir < 0 ? (dOn >= 4 || dv >= 6) : (dOn <= -4 || dv <= -6);
            verdict = happened ? 'observed' : 'not observed';
          }
        } else if (cause === 'waves' && Number.isFinite(at)) {
          const bs = buoyAt(A, f.issued), be = buoyAt(A, at + H);
          if (bs && be) { const rel = (be.hsM - bs.hsM) / Math.max(0.2, bs.hsM); verdict = Math.abs(rel) >= 0.15 && Math.sign(rel) !== 0 ? 'observed-change' : 'not observed'; }
        }
        const key = `${r.class === 'closing-fast' ? 'closing' : r.class}:${cause}:${verdict}`;
        (stab.causes[k] ||= {})[key] = (stab.causes[k][key] || 0) + 1;
      }
      // (2) observed deterioration not flagged: onshore turn ≥ 8 mph or + ≥ 8 mph wind within the horizon
      if (['stable', 'improving'].includes(r.class) && wStart && facing != null && Number.isFinite(wStart.from)) {
        let det = false;
        for (let h = 1; h <= horizonH; h++) { const w = wAt(f.issued + h * H); if (!w || !Number.isFinite(w.from)) continue; if ((relation(facing, w.mph, w.from) === 'onshore' && w.mph >= 8 && relation(facing, wStart.mph, wStart.from) !== 'onshore') || w.mph - wStart.mph >= 8) { det = true; break; } }
        const o = stab.unflagged[k] ||= { checked: 0, observedWindDeterioration: 0 }; o.checked++; if (det) o.observedWindDeterioration++;
      }
      // (3) consistency with the app's own later nowcasts (NOT ground truth)
      const later = A.fc.filter(x => x.spot === f.spot && x.issued > f.issued && x.issued - f.issued <= horizonH * H + 20 * 6e4).map(x => ({ lead: (x.issued - f.issued) / H, v: x.rows[0]?.g(k) }));
      const real = realizedClass(r0?.g(k), later);
      if (real && !['uncertain', 'shifting'].includes(r.class)) { const key = `${r.class === 'closing-fast' ? 'closing' : r.class}→${real === 'closing-fast' ? 'closing' : real}`; (stab.consistency[k] ||= {})[key] = (stab.consistency[k][key] || 0) + 1; }
    }
  }
  // C. rider-reported quality (independent of the app)
  const sessions = A.journal.filter(j => j.kind === 'session' && Date.parse(j.record?.start) >= from && Date.parse(j.record?.start) < to);
  const quality = { sessions: sessions.length, observations: A.journal.filter(j => j.kind === 'observation').length };
  if (sessions.length >= 10) {
    const pairs = [];
    for (const s of sessions) { const t = Date.parse(s.record.start); const f = A.fc.filter(x => x.spot === s.record.spotId && x.issued <= t && t - x.issued <= 3 * H).at(-1); const row = f?.rows.find(q => Math.abs(q.t - t) <= 30 * 6e4); const v = row?.g(s.record.sport === 'skim' ? 'skim' : s.record.sport); if (Number.isFinite(v)) pairs.push(v - s.record.rating); }
    quality.ratingVsRider = { n: pairs.length, mae: r3(pairs.reduce((a, x) => a + Math.abs(x), 0) / pairs.length), bias: r3(pairs.reduce((a, x) => a + x, 0) / pairs.length) };
  } else notes.push(`Skimboarding quality: ${sessions.length} rider-logged sessions in the window — at least 10 are needed before ratings can be compared with anything independent of the app.`);
  if (!Object.keys(stab.causes).length) notes.push('No session-window classes with causes in this window (older engines or no daylight hours).');
  return { issuedHours, forecasts: fcs.length, environment: flatten(env), sessionWindows: stab, skimQuality: quality, notes };
}

/** Markdown rendering (compact; the JSON has everything). */
export function toMarkdown(title, R) {
  const L = [];
  const tbl = (head, rows) => { L.push('| ' + head.join(' | ') + ' |', '|' + head.map(() => '---').join('|') + '|', ...rows.map(r => '| ' + r.join(' | ') + ' |'), ''); };
  const fmt = o => (o ? [o.n, o.mae, o.bias, o.skill ?? '–'] : ['0', '–', '–', '–']);
  L.push(`# ${title}`, '', `Issued hours: ${R.issuedHours} · forecasts: ${R.forecasts}.`, '');
  L.push('**Environmental forecast accuracy** (vs NOAA measurements; skill = 1 − MAE / persistence MAE). Waves are compared with buoy 44084 offshore — a location bias is expected; watch skill and the change with lead time.', '');
  const E = R.environment;
  for (const [name, unit] of [['waveHeightFt', 'ft'], ['wavePeriodS', 's'], ['windSpeedMph', 'mph'], ['windDirDeg', '°'], ['waterResidualFt', 'ft']]) {
    const e = E[name]; if (!e) continue;
    const series = e.byLead ? { '': e } : e;
    for (const [sub, s] of Object.entries(series)) {
      L.push(`### ${name}${sub ? ' — ' + sub : ''} (${unit})`);
      tbl(['lead', 'n', 'MAE', 'bias', 'skill'], Object.entries(s.byLead || {}).map(([k, o]) => [k, ...fmt(o)]));
      if (s.byRegime) tbl(['regime', 'n', 'MAE', 'bias', 'skill'], Object.entries(s.byRegime).map(([k, o]) => [k, ...fmt(o)]));
      if (s.byBeach) tbl(['beach', 'n', 'MAE', 'bias', 'skill'], Object.entries(s.byBeach).map(([k, o]) => [k, ...fmt(o)]));
    }
  }
  if (E.windRelationAgreement) { L.push('### Wind relative to each beach (offshore / cross / onshore): share wrong'); tbl(['lead', 'n', 'share wrong'], Object.entries(E.windRelationAgreement.byLead).map(([k, o]) => [k, o.n, o.mae])); }
  L.push('## Session windows', '', 'Causes named for closing / improving windows, checked against observations (tide causes are deterministic):', '');
  for (const [k, c] of Object.entries(R.sessionWindows.causes)) tbl([`${k}: class:cause:verdict`, 'n'], Object.entries(c).map(([a, b]) => [a, b]));
  L.push('Observed wind deterioration (onshore turn ≥ 8 mph or +8 mph) within 6 h after a "stable"/"improving" class — candidate missed warnings (not every wind change matters to every sport):', '');
  tbl(['sport', 'checked', 'with observed deterioration'], Object.entries(R.sessionWindows.unflagged).map(([k, o]) => [k, o.checked, o.observedWindDeterioration]));
  L.push('Consistency with the app\'s own later nowcasts (NOT ground truth):', '');
  for (const [k, c] of Object.entries(R.sessionWindows.consistency)) tbl([`${k}: issued→later`, 'n'], Object.entries(c).map(([a, b]) => [a, b]));
  L.push('## Skimboarding quality (independent evidence only)', '', `Rider sessions: ${R.skimQuality.sessions}; calibration observations: ${R.skimQuality.observations}.`, '');
  if (R.skimQuality.ratingVsRider) L.push(`Rating − rider rating: n ${R.skimQuality.ratingVsRider.n}, MAE ${R.skimQuality.ratingVsRider.mae}, bias ${R.skimQuality.ratingVsRider.bias}.`, '');
  if (R.notes.length) L.push('## Notes', '', ...R.notes.map(n => `- ${n}`), '');
  L.push('_Evidence only: no production setting changes from this report without review and approval._');
  return L.join('\n');
}

export function reports(dir, { days = [7, 14, 30, 60, 90], end = null } = {}) {
  const A = loadArchive(dir);
  const last = end ?? Math.max(...A.fc.map(f => f.issued), 0) + H;
  const first = Math.min(...A.fc.map(f => f.issued));
  return days.map(d => {
    const from = last - d * 24 * H, covered = Math.max(0, (last - Math.max(from, first)) / (24 * H));
    const R = evaluate(A, { from, to: last });
    R.window = { days: d, from: new Date(from).toISOString(), to: new Date(last).toISOString(), coveredDays: Math.round(covered * 10) / 10, complete: covered >= d - 0.5 };
    if (!R.window.complete) R.notes.unshift(`Window not yet complete: the archive covers ${R.window.coveredDays} of ${d} days.`);
    return R;
  });
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2), dir = args[0];
  if (!dir) { console.error('usage: node archive/tools/evaluate.mjs <archive dir> [--out dir] [--days 7,14,30,60,90] [--end YYYY-MM-DDTHH]'); process.exit(1); }
  const opt = k => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : null; };
  const out = opt('--out') || join(dir, 'reports'), days = (opt('--days') || '7,14,30,60,90').split(',').map(Number), end = opt('--end') ? Date.parse(opt('--end') + ':00:00Z') : null;
  mkdirSync(out, { recursive: true });
  for (const R of reports(dir, { days, end })) {
    const name = `eval-${R.window.days}d`;
    writeFileSync(join(out, name + '.json'), JSON.stringify(R, null, 1));
    writeFileSync(join(out, name + '.md'), toMarkdown(`Pirate View evaluation — ${R.window.days} days to ${R.window.to.slice(0, 13)}Z${R.window.complete ? '' : ' (incomplete)'}`, R));
    console.log(`${name}: ${R.issuedHours} issued hours, covered ${R.window.coveredDays} d → ${join(out, name)}.md`);
  }
}
