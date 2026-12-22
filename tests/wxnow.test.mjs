// The Weather section's model (engine/wxnow.js): observed vs forecast kept apart, old and missing
// readings marked, station reports parsed with their quality flags, alerts ordered.
import test from 'node:test'; import assert from 'node:assert/strict';
import { weatherNow, parseStationObs, parseAlerts, nearestStation, windChillF, sunTimes, rainTotal, OLD_MIN } from '../js/engine/wxnow.js';

const MIN = 60e3, H = 3600e3;
const NOW = new Date(Date.UTC(2026, 11, 22, 3, 20)); // 10:20 PM Mon, Delaware
const grid = { tempF: 46, feelsF: 41, windMph: 9, windFromDeg: 300, gustMph: 15, pop: 4, thunder: 0, sky: 10, wx: '' };
function cond(over = {}) {
  return {
    now: NOW, spot: { id: 'dewey', lat: 38.6862, lon: -75.0717, sources: { obsName: 'Lewes' } },
    current: {
      air: { f: 49.1, source: 'obs', where: 'Lewes', t: new Date(+NOW - 8 * MIN) },
      wind: { mph: 7.8, fromDeg: 269, gustMph: 10.3, source: 'obs', t: new Date(+NOW - 8 * MIN) },
      water: { f: 47.7, source: 'obs', where: 'Bethany Beach buoy', t: new Date(+NOW - 40 * MIN) },
      ...over.current,
    },
    pressure: { status: 'ok', hPa: 1019.1, t: new Date(+NOW - 8 * MIN), trend: 'steady', station: 'Lewes' },
    timeline: [{ t: NOW, pop: 4, sky: 10, wx: '', daylight: false }, { t: new Date(+NOW + 5 * H), pop: 35 }, { t: new Date(+NOW + 30 * H), pop: 90 }],
    gridAt: () => grid,
    daylight: [{ sunrise: new Date(Date.UTC(2026, 11, 21, 12, 16)), sunset: new Date(Date.UTC(2026, 11, 21, 21, 39)) },
      { sunrise: new Date(Date.UTC(2026, 11, 22, 12, 17)), sunset: new Date(Date.UTC(2026, 11, 22, 21, 39)) }],
    ...over,
  };
}
const stationJson = (over = {}) => ({ properties: {
  stationId: 'KGED', timestamp: new Date(+NOW - 25 * MIN).toISOString(), textDescription: 'Clear',
  temperature: { unitCode: 'wmoUnit:degC', value: 3, qualityControl: 'V' }, dewpoint: { unitCode: 'wmoUnit:degC', value: 1, qualityControl: 'V' },
  windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 16.09344, qualityControl: 'V' }, windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270, qualityControl: 'V' },
  windGust: { unitCode: 'wmoUnit:km_h-1', value: null, qualityControl: 'Z' }, visibility: { unitCode: 'wmoUnit:m', value: 16093.44, qualityControl: 'C' }, ...over } });

test('station report: units converted, rejected (X) and missing values dropped', () => {
  const o = parseStationObs(stationJson({ dewpoint: { unitCode: 'wmoUnit:degC', value: 1, qualityControl: 'X' } }));
  assert.equal(o.id, 'KGED'); assert.equal(o.text, 'Clear');
  assert.ok(Math.abs(o.tempF - 37.4) < 1e-9); assert.equal(o.dewF, null, 'X = rejected by NWS quality control');
  assert.ok(Math.abs(o.windMph - 10) < 1e-9); assert.equal(o.gustMph, null); assert.ok(Math.abs(o.visMi - 10) < 1e-9);
  assert.equal(parseStationObs({ properties: { timestamp: null } }), null);
  assert.equal(parseStationObs(stationJson({ textDescription: '' })).text, null);
});

test('now: shore readings are Observed with station and time; the airport is named with its distance', () => {
  const info = nearestStation(38.6862, -75.0717);
  assert.equal(info.id, 'KGED'); assert.equal(info.dir, 'W'); assert.ok(info.km > 20 && info.km < 30);
  const W = weatherNow(cond(), { station: parseStationObs(stationJson()), stationInfo: info });
  assert.equal(W.temp.kind, 'obs'); assert.equal(W.temp.v, 49.1, 'the beach temperature is the shore station\'s, never the inland airport\'s');
  assert.match(W.temp.where, /Lewes/); assert.equal(W.temp.ageMin, 8); assert.equal(W.temp.old, false);
  assert.equal(W.wind.kind, 'obs'); assert.equal(W.wind.gustMph, 10.3);
  assert.equal(W.sky.kind, 'obs'); assert.equal(W.sky.text, 'Clear'); assert.match(W.sky.where, /KGED.*km W/);
  assert.ok(Math.abs(W.dew.v - 33.8) < 1e-9); assert.equal(W.dew.kind, 'obs');
  assert.equal(W.rain.kind, 'fcst'); assert.equal(W.rain.v, 4); assert.equal(W.rain.next.v, 35, 'highest chance within 24 h (not the 90% at +30 h)');
  assert.equal(W.pressure.kind, 'obs'); assert.equal(W.pressure.trend, 'steady');
  assert.equal(W.water.kind, 'obs'); assert.equal(W.water.old, false, `buoy water is old only past ${OLD_MIN.water} min`);
  assert.equal(W.feels.kind, 'calc'); assert.ok(W.feels.v < 49.1);
});

test('now: without live readings the values are Forecast — never labelled as a station reading', () => {
  const c = cond({ current: { air: { f: 46, source: 'fcst', where: 'NWS forecast' }, wind: { mph: 9, fromDeg: 300, gustMph: 15, source: 'fcst' }, water: null } });
  c.pressure = null;
  const W = weatherNow(c, {});
  assert.equal(W.temp.kind, 'fcst'); assert.equal(W.temp.v, 46); assert.equal(W.temp.where, 'NWS forecast');
  assert.equal(W.wind.kind, 'fcst'); assert.equal(W.sky.kind, 'fcst'); assert.equal(W.sky.text, 'Mostly clear', 'night wording for the forecast sky');
  assert.equal(W.feels.kind, 'fcst'); assert.equal(W.feels.v, 41);
  assert.equal(W.water, null); assert.equal(W.pressure, null); assert.equal(W.dew, null); assert.equal(W.vis, null);
});

test('now: old readings are marked; an airport report over 3 h old is not used', () => {
  const c = cond({ current: { air: { f: 49, source: 'obs', where: 'Lewes', t: new Date(+NOW - 45 * MIN) } } });
  c.pressure = { status: 'stale', hPa: 1018, t: new Date(+NOW - 3 * H), trend: null, station: 'Lewes' };
  const W = weatherNow(c, { station: parseStationObs(stationJson({ timestamp: new Date(+NOW - 4 * H).toISOString() })), stationInfo: nearestStation(38.6862, -75.0717) });
  assert.equal(W.temp.old, true); assert.equal(W.temp.ageMin, 45);
  assert.equal(W.pressure.old, true);
  assert.equal(W.sky.kind, 'fcst', 'stale airport sky → the forecast, labelled as forecast');
  assert.equal(W.dew, null); assert.equal(W.stationStale, true);
  const W2 = weatherNow(c, { station: parseStationObs(stationJson({ timestamp: new Date(+NOW - 2 * H).toISOString() })), stationInfo: nearestStation(38.6862, -75.0717) });
  assert.equal(W2.sky.kind, 'obs'); assert.equal(W2.sky.old, true, 'past 90 min: shown as old');
});

test('alerts: actual ones only, most severe first, with their times', () => {
  const f = (event, severity, extra = {}) => ({ properties: { id: event, event, severity, status: 'Actual', messageType: 'Alert', onset: '2026-12-22T05:00:00-05:00', ends: '2026-12-22T18:00:00-05:00', senderName: 'NWS Mount Holly NJ', ...extra } });
  const list = parseAlerts({ features: [f('Small Craft Advisory', 'Minor'), f('Gale Warning', 'Moderate'), f('Test Message', 'Minor', { status: 'Test' }), f('Wind Advisory', 'Moderate', { messageType: 'Cancel' })] });
  assert.deepEqual(list.map(a => a.event), ['Gale Warning', 'Small Craft Advisory']);
  assert.equal(+list[0].ends, Date.parse('2026-12-22T23:00:00Z'));
  assert.deepEqual(parseAlerts({ features: [] }), []); assert.equal(parseAlerts({}), null);
});

test('wind chill (NWS formula) only at 50 °F or below with wind over 3 mph; sun times roll to tomorrow after sunset', () => {
  assert.ok(Math.abs(windChillF(30, 15) - 19.0) < 0.1);
  assert.equal(windChillF(55, 15), null); assert.equal(windChillF(30, 2), null);
  const day = [{ sunrise: new Date(Date.UTC(2026, 11, 22, 12, 17)), sunset: new Date(Date.UTC(2026, 11, 22, 21, 39)) }, { sunrise: new Date(Date.UTC(2026, 11, 23, 12, 17)), sunset: new Date(Date.UTC(2026, 11, 23, 21, 40)) }];
  assert.equal(sunTimes(day, new Date(Date.UTC(2026, 11, 22, 15))).tomorrow, false);
  const after = sunTimes(day, new Date(Date.UTC(2026, 11, 22, 23)));
  assert.equal(after.tomorrow, true); assert.equal(+after.rise, Date.UTC(2026, 11, 23, 12, 17));
  assert.equal(rainTotal([{ s: 0, e: 6 * H, v: 0.6 }], 3 * H, 9 * H), 0.3); assert.equal(rainTotal(null, 0, 1), null);
});
