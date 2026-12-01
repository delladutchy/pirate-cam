// Leakage-safe calibration helper: every parameter choice is made with data that existed before the
// period it is tested on (rolling origin). Training rows must have BOTH issue time and verification
// (target) time before the origin; the guard throws otherwise, so a future refit cannot leak by mistake.
export function assertNoLeak(train, origin) {
  for (const r of train) if (!(r.T < origin) || !(r.tm < origin)) throw new Error(`leak: training row issued ${new Date(r.T).toISOString()} verified ${new Date(r.tm).toISOString()} ≥ origin ${new Date(origin).toISOString()}`);
}

/** rows: hindcast rows ({ T, tm, lead, ... }); grid: candidate settings; predict(cand) → (row) → forecast;
 *  err(row, forecast) → |log error|; origins: ms (start of each test day). → { picks, test rows with forecasts } */
export function rollingOrigin(rows, { grid, predict, err, origins, dayMs = 86400e3 }) {
  const picks = [], out = [];
  for (const o of origins) {
    const train = rows.filter(r => r.tm < o && r.T < o);
    assertNoLeak(train, o);
    if (!train.length) continue;
    const score = c => { const f = predict(c), e = train.map(r => err(r, f(r))).filter(Number.isFinite); return e.reduce((a, x) => a + x, 0) / e.length; };
    const best = grid.map(c => ({ c, v: score(c) })).sort((a, b) => a.v - b.v)[0].c;
    picks.push({ origin: new Date(o).toISOString(), best, trainRows: train.length });
    const f = predict(best);
    for (const r of rows.filter(r => r.T >= o && r.T < o + dayMs)) out.push({ ...r, forecast: f(r) });
  }
  return { picks, out };
}
