// Weather detail (engine/wxdetail.js): only what the forecast timeline holds, hour by hour and day by day.
import test from 'node:test'; import assert from 'node:assert/strict';
import { hourlyWeather, dailyWeather, nextRainOutlook } from '../js/engine/wxdetail.js';
import { likelyWeather } from '../js/engine/weather.js';

const H = 3600e3, Q = 15 * 60e3;
// 2026-12-22 is a Tuesday; 12:00 UTC = 7 AM Delaware time
const T0 = Date.UTC(2026, 11, 22, 12, 40);

test('rain outlook keeps first possible hour distinct from the peak, and withholds missing forecasts', () => {
  const t = n => new Date(T0 + n * H);
  const rows = [{ t: t(1), pop: null }, { t: t(2), pop: 35 }, { t: t(3), pop: 45 }, { t: t(5), pop: 90 }];
  const outlook = nextRainOutlook(rows);
  assert.equal(+outlook.first.t, +t(3));
  assert.equal(+outlook.peak.t, +t(5));
  assert.deepEqual(nextRainOutlook([{ t: t(1), pop: null }]), { first: null, peak: null });
  assert.equal(nextRainOutlook([{ t: t(1), pop: 25 }]).first, null);
});
function timeline({ hours = 48, at = () => ({}) } = {}) {
  const now = { t: new Date(T0), airF: 41, pop: 5, sky: 20, wx: '', daylight: true, wind: { mph: 7.6, fromDeg: 20, gustMph: 14 } };
  const out = [now];
  for (let ms = Math.ceil(T0 / Q) * Q; ms < T0 + hours * H; ms += Q) {
    const hr = (ms - Date.UTC(2026, 11, 22, 5)) / H; // hours since Delaware midnight
    const lt = ((hr % 24) + 24) % 24;
    out.push({ t: new Date(ms), airF: 40 + lt / 2, pop: lt === 15 ? 60 : 10, thunder: lt === 15 ? 20 : 0, sky: 50, wx: '', daylight: lt >= 7 && lt < 17,
      wind: { mph: 5 + lt / 4, fromDeg: 180, gustMph: 9 + lt / 4 }, ...at(ms, lt) });
  }
  return out;
}

test('hourly: Now first, then whole hours only, inside the asked span', () => {
  const tl = timeline();
  const rows = hourlyWeather(tl, Math.floor(T0 / H) * H, Date.UTC(2026, 11, 23, 5));
  assert.equal(rows[0].now, true);
  assert.equal(+rows[0].t, T0);
  assert.ok(rows.slice(1).every(r => !r.now && +r.t % H === 0));
  assert.equal(+rows[1].t, Date.UTC(2026, 11, 22, 13)); // 8 AM
  assert.equal(+rows.at(-1).t, Date.UTC(2026, 11, 23, 4)); // 11 PM, the day's last hour
  assert.equal(rows.length, 1 + 16);
  assert.deepEqual([rows[0].tempF, rows[0].windMph, rows[0].gustMph, rows[0].windFromDeg], [41, 7.6, 14, 20]);
});

test('hourly: missing values stay missing; hours with nothing at all are left out', () => {
  const tl = timeline({ at: (ms, lt) => (lt === 9 ? { airF: null, pop: null, sky: null, wx: '', wind: null } : lt === 10 ? { airF: undefined, wind: { mph: NaN } } : {}) });
  const rows = hourlyWeather(tl, Date.UTC(2026, 11, 22, 13), Date.UTC(2026, 11, 22, 17));
  assert.deepEqual(rows.map(r => new Date(r.t).getUTCHours()), [13, 15, 16]); // 9 AM had nothing
  const ten = rows[1];
  assert.equal(ten.tempF, null); assert.equal(ten.windMph, null); assert.equal(ten.gustMph, null);
  assert.equal(ten.pop, 10);
});

test('hourly: night wording says clear, not sunny', () => {
  const tl = timeline({ at: (ms, lt) => ({ sky: 0 }) });
  const rows = hourlyWeather(tl, Date.UTC(2026, 11, 22, 22), Date.UTC(2026, 11, 23, 0)); // 5–6 PM: night
  assert.ok(rows.every(r => r.night && r.cond === 'Clear'));
});

test('daily: one row per Delaware day; today is what is left of it (forecast hours only)', () => {
  const days = dailyWeather(timeline({ hours: 60 }));
  assert.deepEqual(days.map(d => d.key), ['12/22/2026', '12/23/2026', '12/24/2026']);
  const [today, wed] = days;
  assert.equal(today.today, true); assert.equal(wed.today, false);
  assert.equal(today.hours, 16, 'the live Now reading is not mixed into the forecast summary'); assert.equal(wed.hours, 24);
  assert.equal(wed.hiF, 40 + 23 / 2); assert.equal(wed.loF, 40);
  assert.equal(wed.pop.v, 60); assert.equal(new Date(wed.pop.t).getUTCHours(), 20); // 3 PM
  assert.equal(wed.thunder, 20);
  assert.equal(wed.windMin, 5); assert.equal(wed.windMax, 5 + 23 / 4); assert.equal(wed.windFromDeg, 180);
  assert.equal(wed.gust.v, 9 + 23 / 4);
});

test('daily weather: the most significant likely type in daylight, else the daylight sky', () => {
  const tl = timeline({ hours: 60, at: (ms, lt) => {
    const d = new Date(ms).toLocaleDateString('en-US', { timeZone: 'America/New_York' });
    if (d === '12/23/2026') return { wx: lt === 10 ? 'rain:likely' : lt === 12 ? 'fog:areas' : lt === 2 ? 'thunderstorms:likely' : '' }; // the 2 AM storm is at night
    if (d === '12/24/2026') return { wx: lt === 11 ? 'rain_showers:chance' : '', sky: 95 };
    return {};
  } });
  const [, wed, thu] = dailyWeather(tl);
  assert.equal(wed.cond, 'Rain');
  assert.equal(thu.cond, 'Cloudy'); // a chance of showers doesn't name the day
});

test('likelyWeather ranks precipitation over obstructions and ignores chances', () => {
  assert.equal(likelyWeather(['fog:areas', 'rain:likely', '']), 'Rain');
  assert.equal(likelyWeather(['rain_showers:chance', 'drizzle:slight_chance']), null);
  assert.equal(likelyWeather(['thunderstorms:likely', 'snow:likely']), 'T-storms');
  assert.equal(likelyWeather([]), null);
});

test('night sky wording keeps its symbol (NWS: Clear, Mostly clear, Partly cloudy)', async () => {
  const { wxCategory } = await import('../js/ui/wxicons.js');
  const { nightWords } = await import('../js/engine/weather.js');
  assert.deepEqual(['Sunny', 'Mostly sunny', 'Partly sunny', 'Cloudy'].map(nightWords), ['Clear', 'Mostly clear', 'Partly cloudy', 'Cloudy']);
  assert.equal(wxCategory('Clear'), 'clear'); assert.equal(wxCategory('Sunny'), 'clear');
  assert.equal(wxCategory('Mostly clear'), 'partly'); assert.equal(wxCategory('Partly cloudy'), 'partly');
  assert.equal(wxCategory('Mostly cloudy'), 'cloudy');
});

test('daily: a day with only night hours left is worded and drawn as night', () => {
  const tl = timeline({ hours: 30, at: () => ({ sky: 5 }) });
  tl[0] = { ...tl[0], t: new Date(Date.UTC(2026, 11, 22, 23, 10)), daylight: false, sky: 5 }; // 6:10 PM
  const rest = tl.filter((s, i) => i === 0 || +s.t > Date.UTC(2026, 11, 22, 23, 10));
  const [today] = dailyWeather(rest);
  assert.equal(today.today, true); assert.equal(today.night, true); assert.equal(today.cond, 'Clear');
});

test('daily: rain total from the NWS 6-hour amounts, counted by overlap with each day', () => {
  // 6-hour blocks of 0.12 in from 7 PM Tue (00 UTC Wed) → 1 AM Wed straddles Delaware midnight
  const s = Date.UTC(2026, 11, 23, 0), rain = [{ s, e: s + 6 * H, v: 0.12 }, { s: s + 6 * H, e: s + 12 * H, v: 0.3 }];
  const [tue, wed, thu] = dailyWeather(timeline({ hours: 60 }), { rain });
  assert.ok(Math.abs(tue.rainIn - 0.12 * 5 / 6) < 1e-9, '7 PM → midnight: 5 of the block\'s 6 hours');
  assert.ok(Math.abs(wed.rainIn - (0.12 / 6 + 0.3)) < 1e-9);
  assert.equal(thu.rainIn, null, 'no block overlaps Thursday: missing, not zero');
  assert.equal(dailyWeather(timeline({ hours: 30 }))[0].rainIn, null, 'without amounts: null');
});

test('hourly: the NWS "feels like" comes from the grid; forecastOnly leaves the live Now reading out', () => {
  const tl = timeline({ hours: 4 });
  const rows = hourlyWeather(tl, T0, T0 + 3 * H, { gridAt: t => ({ feelsF: 30 + new Date(t).getUTCHours() }), forecastOnly: true });
  assert.ok(rows.length >= 2 && rows.every(r => !r.now));
  assert.equal(rows[0].feelsF, 30 + new Date(rows[0].t).getUTCHours());
  assert.equal(hourlyWeather(tl, T0, T0 + H)[0].feelsF, null, 'no grid: null');
});
