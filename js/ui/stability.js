// Session-window stability, as words: one quiet line in PirateCast under the sport ratings, and an
// "Outlook" row (every sport) in Details. Display only (engine/stability.js decides; scores never change).
import { stabilityText } from '../engine/stability.js';
import { time } from './format.js';
import { SPORTS } from '../engine/sports.js';

const at = d => time(d).replace(':00', '');          // 11 AM · 11:30 AM
const SHOWN = new Set(['closing', 'closing-fast', 'improving', 'uncertain']);   // the PirateCast line skips stable / shifting
const SHORT = { stable: 'steady', improving: 'improving', closing: 'closing', 'closing-fast': 'closing fast', shifting: 'wind shifting', uncertain: 'uncertain' };

/** The stability computed for the selected sample: its own (now, on-the-hour steps), else the step
 *  at or just before it within 45 min. */
export function stabilityFor(cond, s) {
  if (!s || s.skimmable === false) return null;
  if (s.stability !== undefined) return s.stability;
  const tl = cond.timeline || [];
  let best = null;
  for (const x of tl) { if (x.t > s.t) break; if (x.stability && s.t - x.t <= 45 * 60e3) best = x.stability; }
  return best;
}

/** One line for PirateCast: the best sport's outlook (no sport name — "Best for …" sits right above);
 *  with no standout sport, the sport whose window is opening, named. null = nothing worth a line. */
export function stabilityLine(cond, s) {
  const st = stabilityFor(cond, s);
  if (!st || !st.sports) return null;
  const best = s.sports?.best?.sport;
  if (best) {
    const r = st.sports[best];
    return r && SHOWN.has(r.class) ? { cls: r.class, text: stabilityText(r, at) } : null;
  }
  // nothing good now: say so only if a window is opening (to at least Fair)
  const opening = SPORTS.map(x => ({ x, r: st.sports[x.key] })).filter(({ r }) => r?.class === 'improving' && r.from + r.change >= 4)
    .sort((a, b) => b.r.change - a.r.change)[0];
  return opening ? { cls: 'improving', text: `${opening.x.long}: ${lower(stabilityText(opening.r, at))}` } : null;
}
const lower = t => t.charAt(0).toLowerCase() + t.slice(1);
const title = l => (l ? l.charAt(0) + l.slice(1).toLowerCase() : '');

/** Details row: every sport in a few words, plus the pressure note when there is one. */
export function outlookRow(cond, s) {
  const st = stabilityFor(cond, s);
  if (!st) return '';
  if (st.ending) return 'Session window ends within the hour';
  const parts = SPORTS.filter(x => st.sports?.[x.key]).map(x => {
    const r = st.sports[x.key];
    const when = r.at && r.class !== 'stable' && r.class !== 'uncertain' ? ` ~${at(r.at)}` : '';
    const why = r.class === 'uncertain' ? '' : r.driverWords?.length ? ` (${r.driverWords[0]})` : '';
    // steady says WHAT is steady (a steady Poor is not an invitation); poor throughout = no window
    const what = r.note === 'poor throughout' ? 'no window' : r.class === 'stable' ? `steady at ${title(r.label)}` : SHORT[r.class];
    return `${x.name}: ${what}${why}${when}${r.uncertainty && r.class !== 'uncertain' ? ' (timing uncertain)' : ''}`;
  });
  return [parts.join(' · '), st.pressure?.note || ''].filter(Boolean).join(' · ');
}
