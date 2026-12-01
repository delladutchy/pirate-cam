// Hidden calibration panel (?calibrate): record what the beach actually looked like for the spot and
// time on screen. The record keeps the prediction that was showing (no hindsight); it is stored in
// this browser only and can be exported as JSON. Never shown without ?calibrate.
import { saveObservation, loadObservations, exportObservations, calibrationSummary, SAND_STATES } from '../engine/observations.js';
import { esc } from './format.js';
import { observationRecord } from '../engine/rescore.js';

export function mountCalibrate(host) {
  const el = document.createElement('section');
  el.className = 'calib'; el.setAttribute('aria-label', 'Calibration observation');
  const opt = (name, vals) => `<select name="${name}"><option value="">—</option>${vals.map(v => `<option>${v}</option>`).join('')}</select>`;
  el.innerHTML = `<p class="why-h">Calibration observation</p><p class="fine calib-ctx"></p>
    <form class="calib-f">
      <label>Shorebreak height (ft) <input name="shorebreakFt" type="number" min="0" max="15" step="0.5"></label>
      <label>Biggest breaking waves (ft) <input name="breakingFt" type="number" min="0" max="20" step="0.5"></label>
      <label>Where most waves break ${opt('breakingLocation', ['shorebreak', 'inner bar', 'outer bar', 'mixed'])}</label>
      <label>Outer-bar activity ${opt('outerBarActivity', ['none', 'some', 'heavy'])}</label>
      <label>Wave shape ${opt('waveShape', ['surging', 'dumping', 'plunging', 'spilling', 'closeout'])}</label>
      <label>Beach slope ${opt('slope', ['flat', 'moderate', 'steep'])}</label>
      <label>Skim rating (0–10) <input name="rating" type="number" min="0" max="10" step="0.5"></label>
      <label>Surf rating (0–10) <input name="ratingSurf" type="number" min="0" max="10" step="0.5"></label>
      <label>Bodyboard rating (0–10) <input name="ratingBody" type="number" min="0" max="10" step="0.5"></label>
      <label>Shorebreak reachable ${opt('reachable', ['yes', 'no'])}</label>
      <label>Outer bar only ${opt('outerBarOnly', ['yes', 'no'])}</label>
      <label>Closeouts ${opt('closeouts', ['yes', 'no'])}</label>
      <label>Runway ${opt('runway', ['good', 'short', 'flooded'])}</label>
      <label>Sand ${opt('sand_state', SAND_STATES.filter(s => s !== 'unknown'))}</label>
      <button type="submit">Save observation</button> <button type="button" class="calib-x">Export JSON</button>
    </form><p class="fine calib-msg" aria-live="polite"></p>`;
  host.after(el);
  let ctx = null;
  const msg = el.querySelector('.calib-msg');
  const summary = () => { const s = calibrationSummary(loadObservations()); return `Stored: ${s.calibration.n + s.validation.n} (calibration ${s.calibration.n}, validation ${s.validation.n}).`; };
  msg.textContent = summary();
  el.querySelector('.calib-f').addEventListener('submit', e => {
    e.preventDefault();
    if (!ctx) return;
    const f = new FormData(e.target), yn = k => (f.get(k) === 'yes' ? true : f.get(k) === 'no' ? false : undefined), n = k => (f.get(k) === '' ? undefined : +f.get(k));
    const s = k => f.get(k) || undefined;
    const observed = Object.fromEntries(Object.entries({ shorebreakFt: n('shorebreakFt'), breakingFt: n('breakingFt'), breakingLocation: s('breakingLocation')?.replace(' ', '-'), outerBarActivity: s('outerBarActivity'), waveShape: s('waveShape'), slope: s('slope'), rating: n('rating'), ratingSurf: n('ratingSurf'), ratingBody: n('ratingBody'), reachable: yn('reachable'), outerBarOnly: yn('outerBarOnly'), closeouts: yn('closeouts'), runway: s('runway'), sand_state: s('sand_state') }).filter(([, v]) => v !== undefined));
    const o = observationRecord({ cond: ctx.cond, s: ctx.s, observed });
    try { saveObservation(o); msg.textContent = `Saved — applies on the next refresh. ${summary()}`; e.target.reset(); }
    catch (err) { msg.textContent = err.message; }
  });
  el.querySelector('.calib-x').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([exportObservations()], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `pirate-view-observations-${new Date().toISOString().slice(0, 10)}.json` });
    a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return {
    update(cond, s) {
      ctx = { cond, spotId: cond.spot.id, s };
      el.querySelector('.calib-ctx').innerHTML = `${esc(cond.spot.fullName)} · prediction now showing: Skim ${s.score != null ? s.score.toFixed(1) : '–'}${s.waves?.ft != null ? ` · surf ${s.waves.ft.toFixed(1)} ft` : ''}. Record what you see at the beach now.`;
    },
  };
}
