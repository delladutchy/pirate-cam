// Ocean Metrics, one level deeper: the larger views that open IN the Ocean Metrics sheet (with Back), from
//   • the swell inset  → Swell direction: a large compass over the satellite picture of the beach, every swell's
//                        arrow numbered and sized by height, the coast with its Sea and Land sides, the 8 compass
//                        points; a row per swell (tap one to pick it out);
//   • the wind inset   → Wind direction: the same compass, the wind's arrow coloured by how it meets this beach,
//                        the offshore · cross · onshore sectors around the ring; the next hours, one column each
//                        (tap one to see that hour everywhere);
//   • the water reading → Water temperature: the latest reading with when and where it was measured, and the
//                        last 3 days at the buoy as a chart a finger can run along.
// Pure HTML builders (no state, no network): js/ui/oceanmetrics.js owns the view and calls these.
import { BASE } from '../map/provider.js';
import { compass, esc, time } from './format.js';
import { windRelation } from '../engine/score.js';

const D2R = Math.PI / 180, HOUR = 3600e3, finite = Number.isFinite;
const pt = (c, r, deg) => [c + r * Math.sin(deg * D2R), c - r * Math.cos(deg * D2R)];   // from the centre (c, c)
const ptx = (x, y, r, deg) => [x + r * Math.sin(deg * D2R), y - r * Math.cos(deg * D2R)];   // from any point
const f1 = v => v.toFixed(1);
const NY = 'America/New_York';
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'short' });
const wdFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'short' }), dnFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, day: 'numeric' });
const dateFmt = { format: t => `${wdFmt.format(t)} ${dnFmt.format(t)}` };   // Wed 23
const hFmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric', hourCycle: 'h23' });
const hourNum = t => +hFmt.format(new Date(t)) % 24;
const shortHour = t => { const h = hourNum(t); return h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`; };
const WORDS = { N: 'north', NNE: 'north-northeast', NE: 'northeast', ENE: 'east-northeast', E: 'east', ESE: 'east-southeast', SE: 'southeast', SSE: 'south-southeast', S: 'south', SSW: 'south-southwest', SW: 'southwest', WSW: 'west-southwest', W: 'west', WNW: 'west-northwest', NW: 'northwest', NNW: 'north-northwest' };
/** "the east-southeast (112°)" */
export const fromWords = deg => `the ${WORDS[compass(deg)] || compass(deg)} (${Math.round(((deg % 360) + 360) % 360)}°)`;
const ang = (a, b) => { const d = ((a - b) % 360 + 540) % 360 - 180; return d; };   // signed, −180…180

// ---- the satellite picture behind the compass (the map's own imagery, the beach at the centre) ----
export const ZOOM_Z = 13;
export function satTiles(spot, size, z = ZOOM_Z) {
  if (!finite(spot?.lat) || !finite(spot?.lon)) return '';
  const n = 2 ** z, y = Math.log(Math.tan(Math.PI / 4 + spot.lat * D2R / 2));
  const fx = (spot.lon + 180) / 360 * n, fy = (1 - y / Math.PI) / 2 * n;
  const ox = fx * 256 - size / 2, oy = fy * 256 - size / 2;
  let h = '';
  for (let x = Math.floor(ox / 256); x <= Math.floor((ox + size) / 256); x++) for (let yy = Math.floor(oy / 256); yy <= Math.floor((oy + size) / 256); yy++)
    h += `<img src="${BASE.url.replace('{z}', z).replace('{x}', x).replace('{y}', yy)}" alt="" decoding="async" draggable="false" onerror="this.remove()" style="left:${Math.round(x * 256 - ox)}px;top:${Math.round(yy * 256 - oy)}px">`;
  return h;
}

/** The compass every direction view shares: ring, a tick every 22.5°, the 8 points named outside the ring,
 *  and the coast through the beach (dashed, across the shore normal) with its Sea and Land sides. */
function dial(S, facing, { sides = true } = {}) {
  const c = S / 2, R = S * 0.4;
  let g = `<circle class="zd-ring" cx="${c}" cy="${c}" r="${f1(R)}"/>`;
  for (let i = 0; i < 16; i++) {
    const d = i * 22.5, main = i % 2 === 0, [x1, y1] = pt(c, R - (main ? 9 : 5), d), [x2, y2] = pt(c, R, d);
    g += `<line class="zd-tk${main ? ' m' : ''}" x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}"/>`;
  }
  for (let i = 0; i < 16; i += 2) {
    const d = i * 22.5, name = compass(d), card = i % 4 === 0, [x, y] = pt(c, R + 16, d), w = name.length * 7 + 10;
    g += `<g class="zd-pt${card ? ' card' : ''}"><rect x="${f1(x - w / 2)}" y="${f1(y - 9)}" width="${w}" height="18" rx="9"/><text x="${f1(x)}" y="${f1(y + 4)}">${name}</text></g>`;
  }
  if (finite(facing)) {
    const [ax, ay] = pt(c, R * 0.94, facing + 90), [bx, by] = pt(c, R * 0.94, facing - 90);
    g += `<line class="zd-coast" x1="${f1(ax)}" y1="${f1(ay)}" x2="${f1(bx)}" y2="${f1(by)}"/>`;
    if (sides) {   // just inside the ring, either side of the coast line's end (clear of the arrows, which come from the sea)
      const [sx, sy] = pt(c, R * 0.84, facing + 62), [lx, ly] = pt(c, R * 0.84, facing + 118);
      g += `<text class="zd-side sea" x="${f1(sx)}" y="${f1(sy + 4)}">Sea</text><text class="zd-side" x="${f1(lx)}" y="${f1(ly + 4)}">Land</text>`;
    }
  }
  return g;
}
/** The compass picture's frame: the satellite layer (built once per beach and size) and a slot for the overlay. */
export const zoomFrame = (S, spot) => `<div class="zd" style="width:${S}px;height:${S}px"><div class="zd-sat">${satTiles(spot, S)}</div><div class="zd-ov"></div></div>`;
const overlay = (S, inner, label) => `<svg class="zd-svg" viewBox="0 0 ${S} ${S}" role="img" aria-label="${esc(label)}">${inner}<circle class="zd-spot" cx="${S / 2}" cy="${S / 2}" r="5"/></svg>`;

/** How a swell meets the beach, in words: "straight in", "angled in from the south", "along the beach". */
export function aimWords(fromDeg, facing) {
  if (!finite(fromDeg) || !finite(facing)) return '';
  const d = ang(fromDeg, facing), a = Math.abs(d);
  // facing is the direction the beach looks out to; a swell from further clockwise comes from the right
  // as seen from the beach — on an east-facing coast, from the south
  const P8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], side = P8[Math.round((((facing + (d > 0 ? 90 : -90)) % 360) + 360) % 360 / 45) % 8];   // along the coast, to 8 points
  return a < 15 ? 'straight in' : a < 45 ? `slightly angled, from the ${WORDS[side] || side}` : a < 90 ? `angled in from the ${WORDS[side] || side}` : a <= 120 ? 'glancing along the beach' : 'heading away from the beach';
}

// ---------------- Swell direction ----------------
/** comps: the selected time's wave systems ({ hsM, tpS, fromDeg, color, kind }); colorOf: their colours;
 *  sel: the picked one (index) or null; src: where they come from, in words. */
export function swellZoomHTML({ spot, comps, facing, colorOf, sel = null, size = 320, src = '', when = '' }) {
  const S = size, c = S / 2, R = S * 0.4, FT = 3.28084;
  if (!comps.length) return { head: '<p class="om-take">No swell directions for this time.</p>', svg: overlay(S, dial(S, facing), 'No swell directions for this time'), after: '' };
  const hmax = Math.max(...comps.map(k => k.hsM || 0), 0.01);
  let arrows = '';
  comps.slice(0, 5).map((k, i) => [k, i]).reverse().forEach(([k, i]) => {
    if (!finite(k.fromDeg)) return;
    const q = Math.sqrt((k.hsM || 0) / hmax), w = 4 + 3.5 * q, rt = 34 + (R - 52) * q;   // the tail (its number) further out for a bigger swell
    const [sx, sy] = pt(c, rt, k.fromDeg), [ex, ey] = pt(c, 13, k.fromDeg);
    const [hx1, hy1] = ptx(ex, ey, 11 + w, k.fromDeg - 26), [hx2, hy2] = ptx(ex, ey, 11 + w, k.fromDeg + 26);
    const [nx, ny] = [sx, sy];
    arrows += `<g class="zd-sw${sel != null && sel !== i ? ' dim' : ''}" style="color:${colorOf(k.color)}"><line x1="${f1(sx)}" y1="${f1(sy)}" x2="${f1(ex)}" y2="${f1(ey)}" stroke-width="${f1(w)}"/>`
      + `<path d="M${f1(ex)} ${f1(ey)}L${f1(hx1)} ${f1(hy1)}L${f1(hx2)} ${f1(hy2)}Z"/><circle class="zd-n" cx="${f1(nx)}" cy="${f1(ny)}" r="10"/><text class="zd-nt" x="${f1(nx)}" y="${f1(ny + 4)}">${i + 1}</text></g>`;
  });
  const label = `Swell directions at ${spot?.fullName || 'the beach'}${when ? `, ${when}` : ''}: ` + comps.slice(0, 5).map((k, i) => `${i + 1}, ${(k.hsM * FT).toFixed(1)} feet at ${Math.round(k.tpS)} seconds from ${fromWords(k.fromDeg)}`).join('; ');
  const rows = comps.slice(0, 5).map((k, i) => `<button type="button" class="zd-row${sel === i ? ' on' : ''}${sel != null && sel !== i ? ' dim' : ''}" data-zsel="${i}" aria-pressed="${sel === i}" style="--c:${colorOf(k.color)}">`
    + `<span class="zd-no">${i + 1}</span><span class="zd-rt"><b>${(k.hsM * FT).toFixed(1)}<i>ft</i> ${Math.round(k.tpS)}<i>s</i></b><span>from ${fromWords(k.fromDeg)}${k.kind === 'wind sea' ? ' · local wind sea' : ''}</span></span>`
    + `<span class="zd-aim">${esc(aimWords(k.fromDeg, facing))}</span></button>`).join('');
  return {
    head: '', svg: overlay(S, dial(S, facing) + arrows, label),
    after: `<p class="zd-how">Each arrow starts where its swell comes from and points the way it travels; longer is bigger. Tap a swell to pick it out.</p>`
      + `<div class="zd-rows">${rows}</div><p class="sd-src">${esc(src)}${src ? ' · ' : ''}Imagery: Sentinel-2 cloudless by EOX.</p>`,
  };
}

// ---------------- Wind direction ----------------
const REL = { offshore: 'Offshore', 'cross-shore': 'Cross-shore', onshore: 'Onshore', calm: 'Calm' };
const REL_SAYS = { offshore: 'blowing from the land out to sea, which smooths the waves', 'cross-shore': 'blowing along the beach', onshore: 'blowing from the sea onto the beach, which roughens the surface' };
const arc = (c, r, d0, d1) => { const [x0, y0] = pt(c, r, d0), [x1, y1] = pt(c, r, d1); return `M${f1(x0)} ${f1(y0)}A${f1(r)} ${f1(r)} 0 ${((d1 - d0 + 360) % 360) > 180 ? 1 : 0} 1 ${f1(x1)} ${f1(y1)}`; };
/** wind: the selected time's { mph, gustMph, fromDeg }; hours: the next hours [{ t, mph, gust, from }];
 *  selT: the selected time (ms). */
export function windZoomHTML({ spot, wind, facing, hours = [], selT = null, size = 320, src = '', when = '' }) {
  const S = size, c = S / 2, R = S * 0.4;
  const ok = wind && finite(wind.mph), calm = ok && wind.mph < 1, rel = ok ? windRelation(facing, wind) : null;
  let g = '';
  if (finite(facing)) {   // the three sectors around the ring: from where the wind is offshore, cross-shore, onshore
    const off = facing + 180;
    g += `<path class="zd-sec off" d="${arc(c, R - 4, off - 45, off + 45)}"/><path class="zd-sec on" d="${arc(c, R - 4, facing - 45, facing + 45)}"/>`
      + `<path class="zd-sec cr" d="${arc(c, R - 4, facing + 45, off - 45)}"/><path class="zd-sec cr" d="${arc(c, R - 4, off + 45, facing + 315)}"/>`;
    const [ox, oy] = pt(c, R - 28, off), [nx, ny] = pt(c, R - 28, facing);
    g += `<text class="zd-sl off" x="${f1(ox)}" y="${f1(oy + 4)}">offshore</text><text class="zd-sl on" x="${f1(nx)}" y="${f1(ny + 4)}">onshore</text>`;
  }
  if (ok && !calm && finite(wind.fromDeg)) {
    const d = wind.fromDeg, [sx, sy] = pt(c, R - 10, d), [ex, ey] = pt(c, R - 34, d + 180);
    const [hx1, hy1] = ptx(ex, ey, 18, d + 180 - 152), [hx2, hy2] = ptx(ex, ey, 18, d + 180 + 152);
    const [tx, ty] = pt(c, R * 0.42, d);
    g += `<g class="zd-wa rel-${rel || 'none'}"><line x1="${f1(sx)}" y1="${f1(sy)}" x2="${f1(ex)}" y2="${f1(ey)}" stroke-width="7"/><path d="M${f1(ex)} ${f1(ey)}L${f1(hx1)} ${f1(hy1)}L${f1(hx2)} ${f1(hy2)}Z"/></g>`
      + `<g class="zd-spd"><rect x="${f1(tx - 30)}" y="${f1(ty - 11)}" width="60" height="22" rx="11"/><text x="${f1(tx)}" y="${f1(ty + 4.5)}">${Math.round(wind.mph)} mph</text></g>`;
  }
  const label = !ok ? 'No wind for this time' : calm ? 'Calm' : `Wind from ${fromWords(wind.fromDeg)} at ${Math.round(wind.mph)} miles per hour${rel && REL[rel] ? `, ${REL[rel].toLowerCase()} at this beach` : ''}`;
  const head = !ok ? '<p class="om-take">No wind reading or forecast for this time.</p>'
    : calm ? '<p class="om-take"><b>Calm.</b></p>'
      : `<p class="om-take"><b>${Math.round(wind.mph)} mph${finite(wind.gustMph) && wind.gustMph > wind.mph + 0.5 ? `, gusts ${Math.round(wind.gustMph)}` : ''}</b> from ${fromWords(wind.fromDeg)}${rel && REL_SAYS[rel] ? ` — <b class="rel-${rel}">${REL[rel].toLowerCase()}</b>: ${REL_SAYS[rel]}` : ''}.</p>`;
  const cols = hours.map(p => {
    const r2 = windRelation(facing, { mph: p.mph, fromDeg: p.from }), on = selT != null && Math.abs(+p.t - selT) < 30 * 60e3;
    return `<button type="button" class="zd-hr rel-${r2 || 'none'}${on ? ' on' : ''}" data-zt="${+p.t}" aria-pressed="${on}" aria-label="${esc(`${time(p.t)}: ${p.mph < 1 ? 'calm' : `${Math.round(p.mph)} miles per hour from ${compass(p.from)}`}${r2 && REL[r2] && r2 !== 'calm' ? `, ${REL[r2].toLowerCase()}` : ''}`)}">`
      + `<span class="zd-hh">${hourNum(p.t) === 0 ? dayFmt.format(p.t) : shortHour(p.t)}</span>${p.mph >= 1 && finite(p.from) ? `<svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${Math.round(p.from + 180)}deg)"><path d="M12 2.5l6 10h-4v9h-4v-9H6z"/></svg>` : '<i class="zd-calm"></i>'}<b>${Math.round(p.mph)}</b></button>`;
  }).join('');
  return {
    head, svg: overlay(S, dial(S, facing, { sides: false }) + g, label),
    after: `<p class="zd-how">The arrow points the way the wind blows. Around the ring: where wind comes from to be <b class="rel-offshore">offshore</b>, <b class="rel-cross-shore">cross-shore</b> or <b class="rel-onshore">onshore</b> at this beach.</p>`
      + (cols ? `<h3 class="sd-h zd-hh2">Next hours<span>tap one to see that time</span></h3><div class="zd-hrs" role="group" aria-label="Wind by the hour">${cols}</div>` : '')
      + `<p class="sd-src">${esc(src)}${src ? ' · ' : ''}Imagery: Sentinel-2 cloudless by EOX.</p>`,
  };
}

// ---------------- Water temperature ----------------
/** rows: the buoy's last 3 days [[ms, °C]]; now: the latest reading { f, t, where }; W: the chart's width. */
export function waterZoomHTML({ rows = [], now = null, W = 320, src = '', word = '' }) {
  const P = (rows || []).filter(r => finite(r?.[0]) && finite(r?.[1])).map(([t, c]) => [t, c * 9 / 5 + 32]);
  const ago = now?.t ? Math.max(0, Math.round((Date.now() - +new Date(now.t)) / 60e3)) : null;
  const agoW = ago == null ? '' : ago < 2 ? 'just now' : ago < 60 ? `${ago} min ago` : `${Math.floor(ago / 60)} h ${ago % 60 ? `${ago % 60} min ` : ''}ago`;
  let h = now && finite(now.f)
    ? `<div class="zw-now"><b>${Math.round(now.f)}<small>°F</small></b><span>${word ? `<strong>${esc(word)}</strong>` : ''}${now.t ? `Measured ${esc(time(new Date(now.t)))}${agoW ? ` · ${agoW}` : ''}` : 'Latest reading'}${now.where ? `<br>${esc(now.where)}` : ''}</span></div>`
    : '<p class="om-take">No recent water temperature reading.</p>';
  if (P.length < 4) return h + '<p class="zd-how">No temperature history from the buoy right now.</p>' + (src ? `<p class="sd-src">${esc(src)}</p>` : '');
  const vs = P.map(p => p[1]), lo = Math.min(...vs), hi = Math.max(...vs), iLo = vs.indexOf(lo), iHi = vs.indexOf(hi);
  const day = P.filter(p => p[0] >= P.at(-1)[0] - 24 * HOUR).map(p => p[1]);
  h += `<div class="zw-stats"><div><span>Last 24 h</span><b>${f1(Math.min(...day))}–${f1(Math.max(...day))}°</b></div><div><span>3-day low</span><b>${f1(lo)}°</b><small>${esc(dateFmt.format(P[iLo][0]))} ${esc(shortHour(P[iLo][0]))}</small></div><div><span>3-day high</span><b>${f1(hi)}°</b><small>${esc(dateFmt.format(P[iHi][0]))} ${esc(shortHour(P[iHi][0]))}</small></div></div>`;
  h += `<p class="zw-read" aria-live="polite"></p><div class="zw-chart" data-zw>${waterChart(P, Math.max(260, W))}</div>`;
  h += '<p class="zd-how">Run a finger along the chart to read any hour. Water is measured, not forecast.</p>';
  return h + (src ? `<p class="sd-src">${esc(src)}</p>` : '');
}
/** The 3-day water chart: day boundaries with the day's name, a line, the latest reading as a dot. */
export function waterChart(P, W, H = 190) {
  const L = 34, Rp = 10, top = 14, bot = H - 22, a = P[0][0], b = P.at(-1)[0];
  const vs = P.map(p => p[1]), lo = Math.floor(Math.min(...vs) - 0.5), hi = Math.ceil(Math.max(...vs) + 0.5);
  const X = t => L + (t - a) / Math.max(1, b - a) * (W - L - Rp), Y = v => bot - (v - lo) / Math.max(1, hi - lo) * (bot - top);
  const d = P.map((p, i) => `${i ? 'L' : 'M'}${f1(X(p[0]))} ${f1(Y(p[1]))}`).join('');
  let s = `<svg viewBox="0 0 ${W} ${H}" class="omx-svg zw-svg" preserveAspectRatio="none" data-a="${a}" data-b="${b}" data-l="${L}" data-r="${Rp}" data-w="${W}" data-lo="${lo}" data-hi="${hi}" data-top="${top}" data-bot="${bot}" role="img" aria-label="Water temperature at the buoy over the last 3 days: ${Math.round(vs[0])} to ${Math.round(vs.at(-1))} degrees, low ${Math.round(Math.min(...vs))}, high ${Math.round(Math.max(...vs))}">`;
  for (const v of [lo, Math.round((lo + hi) / 2), hi]) s += `<line class="grid" x1="${L}" x2="${W - Rp}" y1="${f1(Y(v))}" y2="${f1(Y(v))}"/><text class="ty" x="${L - 5}" y="${f1(Y(v) + 3.5)}">${v}°</text>`;
  s += dayMarks(a, b, X, top, bot, H, L, W - Rp);
  s += `<path class="wt-ar" d="${d}L${f1(X(b))} ${bot}L${f1(X(a))} ${bot}Z"/><path class="wt-ln" d="${d}"/><circle class="wt-now" cx="${f1(X(b))}" cy="${f1(Y(P.at(-1)[1]))}" r="4"/>`;
  return s + `<line class="mk zw-mk" x1="0" x2="0" y1="${top - 4}" y2="${bot}" style="opacity:0"/><circle class="mkd zw-dot" r="4.5" style="visibility:hidden"/></svg>`;
}
/** Day boundaries for a chart spanning days: a line at each midnight, the new day's name and date just after
 *  it on the axis (and the first day's at the left edge when there is room). */
export function dayMarks(a, b, X, top, bot, H, x0, x1) {
  let s = '', first = null;
  for (let t = Math.ceil(a / HOUR) * HOUR; t <= b; t += HOUR) {
    if (hourNum(t) !== 0 || t <= a) continue;
    const x = X(t); if (x < x0 || x > x1) continue;
    if (first == null) first = x;
    s += `<line class="dayl d" x1="${f1(x)}" x2="${f1(x)}" y1="${top - 6}" y2="${H - 4}"/>`;
    if (x1 - x > 34) s += `<text class="tx ds" x="${f1(x + 4)}" y="${H - 5}">${esc(dateFmt.format(new Date(t)))}</text>`;
  }
  if (first == null || first - x0 > 48) s += `<text class="tx ds" x="${f1(x0 + 2)}" y="${H - 5}">${esc(dateFmt.format(new Date(a)))}</text>`;
  return s;
}
/** Where a finger is on the water chart → the nearest reading { t, f } (or null). */
export function waterAt(svg, P, clientX) {
  const b = svg.getBoundingClientRect(), W = +svg.dataset.w, L = +svg.dataset.l, Rp = +svg.dataset.r, a = +svg.dataset.a, z = +svg.dataset.b;
  const x = (clientX - b.left) / b.width * W, t = a + (x - L) / (W - L - Rp) * (z - a);
  let best = null; for (const p of P) if (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
  return best ? { t: best[0], f: best[1], x: L + (best[0] - a) / Math.max(1, z - a) * (W - L - Rp) } : null;
}
