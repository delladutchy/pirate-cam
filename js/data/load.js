// Gathers every source for one spot in parallel. Each source settles to a value
// or null; `status` records which ones failed so the UI can say so quietly.
import { tideEvents, tideSeries, observedWind, observedTemp, buoy, buoyHistory, buoySpectra, waterAnomaly, airPressure, nwsForecast } from './noaa.js';
import { WATER_LEVEL_CALIBRATION, PRESSURE_CALIBRATION } from '../config/calibration.js';
import { BUOYS } from '../config/buoys.js';
import { ANOMALY_STATION } from '../config/datums.js';
import { loadObservations } from '../engine/observations.js';
import { nwpsForecast } from './nwps.js';
import { swellForecast } from './swell.js';

const settle = p => p.then(v => v ?? null, () => null);

/**
 * `early` (browser only): { afterMs, onPartial }. If some sources are still outstanding `afterMs` after the
 * start — typically live NOAA observations during an outage — onPartial(data) is called once with what has
 * arrived (the forecast grid must be in), the outstanding sources listed in `data.pending`. The returned
 * promise still resolves with the complete data exactly as without `early`, so the final result is unchanged.
 */
export async function loadSpotData(spot, early = null) {
  const s = spot.sources;
  // Optional `waveForecast`: waves from a separate NWS ocean gridpoint (used where the spot's
  // own beach cell has no wave forecast, e.g. Ocean City). Wind/temps stay from the spot's cell.
  // `nwps`: the NOAA NWPS nearshore wave forecast (one shared download for every spot) — the wave
  // input for spots that have an NWPS point. Spots without one (Ocean City) keep the NWS wave grid.
  const anomalyStation = ANOMALY_STATION[spot.id];
  // water level: every residual gauge (engine/waterlevel.js blends them by distance; shared, fetched once)
  const wlStations = anomalyStation ? Object.keys(WATER_LEVEL_CALIBRATION.stations) : [];
  const pStation = PRESSURE_CALIBRATION.stations[spot.id];
  const NAMES = ['tide', 'wind', 'air', 'coopsWater', 'buoyObs', 'grid', 'marine', 'nwps', 'tide6', 'swell', 'stormSeries', 'wlReadings', 'spectra', 'pressure'];
  const sources = [
    settle(tideEvents(s.tide)),
    settle(observedWind(s.obs)),
    settle(observedTemp(s.obs, 'air_temperature')),
    settle(observedTemp(s.obs, 'water_temperature')),
    settle(buoy(s.buoy)),
    settle(nwsForecast(spot.lat, spot.lon)),
    s.waveForecast ? settle(nwsForecast(s.waveForecast.lat, s.waveForecast.lon)) : null,
    s.nwps ? settle(nwpsForecast()) : null,
    settle(tideSeries(s.tide)), // display curve only; the score keeps using the hi/lo events
    s.nwps ? settle(swellForecast()) : null, // offshore swell fields: geometry only (directions, periods)
    s.buoy ? settle(buoyHistory(s.buoy, 14)) : null, // storm memory (engine/storm.js)
    wlStations.length ? Promise.all(wlStations.map(id => settle(waterAnomaly(id)))) : null, // observed − predicted water level
    s.buoy && BUOYS[s.buoy]?.directional && s.nwps ? settle(buoySpectra(s.buoy, 12)) : null, // measured wave systems + correction
    pStation ? settle(airPressure(pStation)) : null, // station pressure: supporting evidence (never scored)
  ];
  if (early?.onPartial) {
    const got = new Array(sources.length), done = new Array(sources.length).fill(false);
    const all = Promise.all(sources.map((p, i) => Promise.resolve(p).then(v => { got[i] = v; done[i] = true; return v; })));
    let fired = false, complete = false;
    const tryPartial = () => {
      if (fired || complete || !done[NAMES.indexOf('grid')] || !got[NAMES.indexOf('grid')]) return;
      fired = true;
      const pending = NAMES.filter((n, i) => !done[i]);
      const d = assemble(spot, got.map((v, i) => (done[i] ? v : null)), anomalyStation, wlStations, pStation);
      for (const n of pending) for (const k of STATUS_OF[n] || []) if (k in d.status) d.status[k] = null; // still loading: not "unavailable"
      try { early.onPartial({ ...d, pending }); } catch (e) { console.warn('partial render failed', e); }
    };
    const timer = setTimeout(() => { tryPartial(); if (!fired) sources[NAMES.indexOf('grid')]?.then?.(() => setTimeout(tryPartial, 0)); }, early.afterMs ?? 1200);
    const vals = await all; complete = true; clearTimeout(timer);
    return assemble(spot, vals, anomalyStation, wlStations, pStation);
  }
  return assemble(spot, await Promise.all(sources), anomalyStation, wlStations, pStation);
}

const STATUS_OF = { tide: ['tide'], wind: ['wind'], buoyObs: ['buoy'], grid: ['forecast'], nwps: ['nwps'], swell: ['swell'], stormSeries: ['storm'], spectra: ['spectra'], wlReadings: ['anomaly', 'waterLevel'], pressure: ['pressure'] };

function assemble(spot, vals, anomalyStation, wlStations, pStation) {
  const s = spot.sources;
  const [tide, wind, air, coopsWater, buoyObs, grid, marine, nwps, tide6, swell, stormSeries, wlReadings, spectra, pressure] = vals;
  const waterLevel = wlReadings ? Object.fromEntries(wlStations.map((id, i) => [id, wlReadings[i]])) : null;
  const anomaly = waterLevel && anomalyStation ? waterLevel[anomalyStation] ?? null : null;
  let observations = [];
  try { observations = loadObservations(); } catch {}
  const forecast = grid && marine ? withWaves(grid, marine) : grid;
  return {
    spotId: spot.id,
    loadedAt: new Date(),
    tideEvents: tide && tide.length ? tide : null,
    tideSeries: tide6,
    swell,
    obsWind: wind, obsAir: air, coopsWater, buoy: buoyObs, grid: forecast,
    nwps: nwps && nwps.has(spot.id) ? nwps : null,
    stormSeries: stormSeries && stormSeries.length ? stormSeries : null,
    waterAnomaly: anomaly, waterLevel, pressure: pressure || null, observations, spectra: spectra || null,
    status: { tide: !!(tide && tide.length), wind: !!wind, buoy: !!buoyObs, forecast: !!grid, nwps: s.nwps ? !!(nwps && nwps.has(spot.id)) : null, swell: s.nwps ? !!swell : null, storm: s.buoy ? !!(stormSeries && stormSeries.length) : null, spectra: s.buoy && BUOYS[s.buoy]?.directional && s.nwps ? !!spectra : null, anomaly: anomalyStation ? !!anomaly : null, waterLevel: waterLevel ? Object.values(waterLevel).filter(Boolean).length : null, pressure: pStation ? !!pressure : null },
  };
}

/** The spot's own forecast, with wave height taken from another gridpoint. */
export function withWaves(grid, marine) {
  return { updated: grid.updated, office: grid.office, rain: grid.rain, at(t) { return { ...grid.at(t), waveFt: marine.at(t).waveFt }; } };
}
