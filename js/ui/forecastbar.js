// The Score card's always-visible part, for the shared selected time:
//  · the answer — the score with its rating (colour-coded, a moon at night) and, for Skim, one
//    verdict word from the Go/Wait advice ("Go now", "Wait", "Better later"…);
//  · the best time — "Best today 7–10 AM · 9.1", a button that selects it;
//  · the conditions behind the score — wind (coloured by how it meets this beach), waves, water;
//  · the sport dropdown at the start of the beach row: Skim · Body · Surf with each rating at the selected time.
// Display only: everything comes from the app's selected sample. Missing values stay missing. Every
// line has a fixed height, so changing the time (or loading) changes text, never the layout.
import { compass, esc, short, MOON } from './format.js';
import { SPORTS } from '../engine/sports.js';
import { windowText } from './week.js';
import { setNumbers, cancelNumberTween } from './motion.js';

// while sources are still arriving (a partial first render) a missing value is "loading", never "No data"
const LOADING = '<span class="ps-load" role="status" aria-label="Loading forecast"></span>';
const title = w => (w || '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
const CHEV = '<svg class="sx-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 3l3 3-3 3"/></svg>';

/** One word (or two) for the Go/Wait advice; the full sentence stays in Score details. Answers the
 *  rating already gives (no data, not rated; POOR now) get no word. A picked time whose day is poor
 *  says so for the whole day (recommendFor only calls a picked time 'poor' when its day's best is). */
const VERDICT = { go: 'Go now', prime: 'Prime window', best: 'Best available', wait: 'Wait', later: 'Better later', weaken: 'Past the best', dark: 'Night' };
export const verdictWord = (rec, { isNow = true } = {}) => (rec && (VERDICT[rec.kind] || (rec.kind === 'poor' && !isNow ? 'Poor all day' : ''))) || '';

const ET = 'America/New_York';
const etDay = d => d.toLocaleDateString('en-US', { timeZone: ET });
/** "today" · "tomorrow" · "Tue" */
export function dayWord(t, now) {
  if (etDay(t) === etDay(now)) return 'today';
  if (etDay(t) === etDay(new Date(+now + 864e5))) return 'tomorrow';
  return t.toLocaleDateString('en-US', { timeZone: ET, weekday: 'short' });
}
/** "7–10 AM", "11 AM–2 PM": a best window to whole hours (start down, end up). */
export const windowWords = (a, b) => windowText(a, b).replace(/a$|a(?=–)/g, ' AM').replace(/p$|p(?=–)/g, ' PM');

const hourUp = d => short(new Date(Math.ceil(+d / 3600e3) * 3600e3)).replace(/a$/, ' AM').replace(/p$/, ' PM');
/** What the best-time button says for window w, seen from time `at` (the selected time, or now). */
export function bestText(w, at, now) {
  if (!w || !w.start || !w.end) return '';
  if (+at >= +w.start && +at < +w.end && +at - +now < 60e3) return `now until ${hourUp(w.end)}`;
  return `${dayWord(w.bestT || w.start, now)} ${windowWords(w.start, w.end)}`;
}

function build(el) {
  el.innerHTML = `<div class="sx-main"><span class="sx-score"></span><span class="sx-verdict"></span></div>`
    + `<button type="button" class="sx-best" disabled><span class="sx-k"></span><span class="sx-bw"></span><b class="sx-bs"></b>${CHEV}</button>`;
}

/** cond: built conditions (or null while loading / on error); s: the selected sample (with .night);
 *  rec: recommendFor() or null; best: { w, text, better } or null (better: a poor day points to the
 *  next better one); isNow: the selected time is now; error: conditions failed. */
export function renderSel(el, cond, s, { rec = null, best = null, isNow = true, error = false } = {}) {
  if (!el.querySelector('.sx-main')) build(el);
  const sc = el.querySelector('.sx-score'), vd = el.querySelector('.sx-verdict'), bb = el.querySelector('.sx-best');
  const loading = !cond ? !error : !!cond._pending?.length;
  let html;
  if (!cond) html = error ? '<span class="ps-na">Conditions temporarily unavailable</span>' : LOADING;
  else if (cond.score.reason === 'not-configured') html = '<span class="ps-na">Not rated yet</span>';
  else if (s.score == null) html = loading ? LOADING : `<span class="ps-na">${s.missing?.includes('waves') ? 'No wave forecast' : 'No data'}</span>`;
  else html = null;
  const tone = s?.score != null ? s.tone : 'none';
  el.className = `pc-sel sx-sel tone-${tone}${s?.night ? ' night' : ''}${s?.confidence === 'low' ? ' low' : ''}`;
  if (html != null) {
    cancelNumberTween();
    if (sc.innerHTML !== html) sc.innerHTML = html;
  } else {
    if (!sc.querySelector('.sx-num')) sc.innerHTML = '<b class="sx-num" role="img" aria-label="Score"></b><span class="sx-lbl"></span><span class="sx-moon" hidden>' + MOON + '</span>';
    setNumbers([{ el: sc.querySelector('.sx-num'), format: v => v.toFixed(1) }], s.score);
    sc.querySelector('.sx-num').setAttribute('aria-label', `Score ${s.score.toFixed(1)}, ${s.label}`);
    const l = sc.querySelector('.sx-lbl'), lt = title(s.label); if (l.textContent !== lt) l.textContent = lt;
  }
  const word = cond && s?.score != null ? verdictWord(rec, { isNow }) : '';
  const moon = sc.querySelector('.sx-moon'); if (moon) moon.hidden = !s.night || rec?.kind === 'dark'; // "Night" already says it
  vd.textContent = word;
  vd.className = `sx-verdict v-${word ? rec.kind : 'none'}`;
  vd.title = word && rec.sub ? rec.sub : '';
  // the best time: a button that selects it (its slot stays, empty, when there is none)
  const b = best && best.w && best.text ? best : null;
  bb.disabled = !b;
  bb.classList.toggle('sx-none', !b);
  bb.classList.toggle('sx-wait', !cond && !error);
  bb.dataset.t = b ? +(b.w.bestT || b.w.start) : '';
  bb.querySelector('.sx-k').textContent = b?.better ? 'Better' : 'Best';
  bb.querySelector('.sx-bw').textContent = b ? b.text : '';
  const bs = bb.querySelector('.sx-bs');
  bs.textContent = b && Number.isFinite(b.w.bestScore) ? b.w.bestScore.toFixed(1) : '';
  bs.className = `sx-bs tone-${b?.w.tone || 'none'}`;
  bb.setAttribute('aria-label', b ? `${b.better ? 'Next better time' : 'Best'} ${b.text}${Number.isFinite(b.w.bestScore) ? `, ${b.w.bestScore.toFixed(1)}` : ''} — show it` : 'No best time');
}

const ARROW = deg => `<svg class="sx-ar" viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${Math.round(deg)}deg)"><path d="M12 2.5l6 10h-4v9h-4v-9H6z"/></svg>`;
const REL = { offshore: 'offshore', 'cross-shore': 'cross-shore', onshore: 'onshore', calm: 'calm' };
/** Wind · Waves · Water at the selected time (water: the latest reading — there is no water
 *  forecast). A green dot marks a live station reading; a Now value that is a forecast fallback says
 *  "fcst" (a forecast is never shown as a reading). */
export function renderFacts(el, cond, s, { isNow = true, relation = null, error = false } = {}) {
  const cell = (k, v, cls = '', aria = '') => `<div class="sx-f${cls}"${aria ? ` aria-label="${esc(aria)}"` : ''}><span class="sx-fk">${k}</span><span class="sx-fv">${v}</span></div>`;
  let html;
  if (!cond) {
    const v = error ? '–' : '<span class="ps-load sx-load"></span>';
    html = cell('Wind', v) + cell('Waves', v) + cell('Water', v);
  } else {
    const wait = !!cond._pending?.length, none = wait ? '<span class="ps-load sx-load"></span>' : '–';
    const w = s.wind, v = s.waves, c = cond.current || {};
    const live = isNow && c.wind?.source === 'obs', fc = isNow && !live && w && Number.isFinite(w.mph);
    const wk = `${live ? '<i class="sx-live" aria-hidden="true"></i>' : ''}Wind${fc ? '<em class="sx-fc">fcst</em>' : ''}`;
    const hasDir = w && Number.isFinite(w.fromDeg) && w.mph >= 1;
    const wind = w && Number.isFinite(w.mph) ? (w.mph < 1 ? 'Calm' : `${hasDir ? ARROW(w.fromDeg + 180) + compass(w.fromDeg) + ' ' : ''}${Math.round(w.mph)}<small>mph</small>`) : none;
    const waves = v && Number.isFinite(v.ft) ? `${v.ft.toFixed(1)}<small>ft</small>${v.periodS ? ` ${Math.round(v.periodS)}<small>s</small>` : ''}` : none;
    const wt = c.water && Number.isFinite(c.water.f) ? c.water : null;
    const water = wt ? `${Math.round(wt.f)}°` : none;
    const words = {
      wind: w && Number.isFinite(w.mph) ? `Wind ${w.mph < 1 ? 'calm' : `${hasDir ? compass(w.fromDeg) + ' ' : ''}${Math.round(w.mph)} mph`}${relation && relation !== 'calm' ? ', ' + REL[relation] : ''}${live ? ', live reading' : fc ? ', forecast' : ''}` : 'Wind not available',
      waves: v && Number.isFinite(v.ft) ? `Waves ${v.ft.toFixed(1)} feet${v.periodS ? ` at ${Math.round(v.periodS)} seconds` : ''}` : 'Waves not available',
      water: wt ? `Water ${Math.round(wt.f)} degrees, latest reading` : 'Water temperature not available',
    };
    html = cell(wk, wind, ` sx-wind rel-${relation || 'none'}`, words.wind) + cell('Waves', waves, '', words.waves) + cell('Water', water, '', words.water);
  }
  if (el.innerHTML !== html) el.innerHTML = html;
}

/** The sport control: a compact dropdown at the start of the beach row. The button names the sport
 *  shown (Skim by default); the menu lists Skim · Body · Surf, each with its rating at the selected time
 *  (s: the selected raw sample with .sports, or null while loading), the best one right now marked.
 *  Choosing one changes which existing score the page shows. */
export function renderSportMenu(btn, menu, s, sport) {
  const r = s?.sports || null, cur = SPORTS.find(x => x.key === sport) || SPORTS[0];
  const name = btn.querySelector('.sport-name');
  if (name.textContent !== cur.name) name.textContent = cur.name;
  btn.setAttribute('aria-label', `Rating shown: ${cur.long}. Change sport`);
  menu.innerHTML = SPORTS.map(x => {
    const q = r?.[x.key], best = r?.best?.sport === x.key, on = x.key === sport;
    return `<button type="button" role="menuitemradio" data-sport="${x.key}" aria-checked="${on}" aria-label="${x.long}${q ? ' ' + q.score.toFixed(1) : ''}${best ? ', best right now' : ''}">`
      + `<span class="sm-n">${x.long}</span>${best ? '<i class="sm-best">Best now</i>' : ''}${q ? `<b class="tone-${q.tone}">${q.score.toFixed(1)}</b>` : '<b class="sm-na">–</b>'}</button>`;
  }).join('');
}
