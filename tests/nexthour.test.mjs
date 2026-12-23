// Apple Weather next-hour precipitation: the server function signs WeatherKit developer tokens exactly as
// Apple documents (ES256; header alg/kid/id, claims iss/iat/exp/sub only), asks only for Pirate View's
// beaches, and stays off without credentials; the app words Apple's own periods in minutes and refuses
// stale or partial data. Nothing here calls Apple: fetch is a stand-in that checks what it is sent.
import test from 'node:test'; import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { SPOTS, configFrom, readKey, developerToken, trimNextHour, weatherUrl, createHandler, LEGAL } from '../api/nexthour.js';
import { usableNextHour, nextHourText, minuteBars, barShare, MAX_AGE } from '../js/engine/nexthour.js';
import { laterLine, rainSummary } from '../js/ui/wxdash.js';
import { spots } from '../js/config/spots.js';

const MIN = 60e3, H = 3600e3;
const NOW = Date.UTC(2026, 11, 22, 23, 30, 20);          // 6:30:20 PM in Delaware
const T0 = Math.floor(NOW / MIN) * MIN;                    // 6:30 PM
const iso = t => new Date(t).toISOString();
const clock = t => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(new Date(t));

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const ENV = { WEATHERKIT_TEAM_ID: 'TEAM123456', WEATHERKIT_SERVICE_ID: 'com.example.pirateview', WEATHERKIT_KEY_ID: 'KEY1234567', WEATHERKIT_PRIVATE_KEY: PEM };
const decode = tok => tok.split('.').slice(0, 2).map(p => JSON.parse(Buffer.from(p, 'base64url').toString()));
const verifies = tok => { const [h, c, s] = tok.split('.'); return verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')); };

/** An Apple-shaped weather answer: 90 minutes from t0 (mm per minute from `mm(i)`), and the given periods. */
function apple({ t0 = T0, mm = () => 0, chance = i => (mm(i) > 0 ? 0.8 : 0), summary, read = T0 - MIN, extra = {} } = {}) {
  const minutes = Array.from({ length: 90 }, (_, i) => ({ startTime: iso(t0 + i * MIN), precipitationChance: chance(i), precipitationIntensity: mm(i) }));
  return { forecastNextHour: { name: 'NextHourForecast', metadata: { attributionURL: 'https://developer.apple.com/weatherkit/data-source-attribution/', expireTime: iso(read + 5 * MIN), latitude: 38.69, longitude: -75.07, readTime: iso(read), reportedTime: iso(read), units: 'm', version: 1, ...extra },
    summary: summary || [{ startTime: iso(t0), condition: 'clear', precipitationChance: 0, precipitationIntensity: 0 }], forecastStart: iso(t0), forecastEnd: iso(t0 + 90 * MIN), minutes } };
}
const served = w => ({ configured: true, available: true, ...trimNextHour(w) });
const words = (w, now = NOW, o = {}) => { const r = nextHourText(usableNextHour(served(w), now), now, { clock, ...o }); return { ...r, head: r.head.replace(/\u00a0/g, ' ') }; };

function mockRes() {
  return { headers: {}, statusCode: 0, body: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

test('the function knows exactly the app\'s beaches, at the same coordinates', () => {
  assert.deepEqual(Object.keys(SPOTS).sort(), spots.map(s => s.id).sort());
  for (const s of spots) assert.deepEqual(SPOTS[s.id], [s.lat, s.lon], s.id);
  assert.equal(weatherUrl(SPOTS.dewey), 'https://weatherkit.apple.com/api/v1/weather/en/38.6915/-75.0745?dataSets=forecastNextHour&timezone=America/New_York&countryCode=US');
});

test('developer token: ES256, header alg/kid/id and claims iss/iat/exp/sub only, verifiable with the key', () => {
  const nowS = 1_800_000_000, { token, exp } = developerToken(configFrom(ENV), readKey(PEM), nowS);
  const [h, c] = decode(token);
  assert.deepEqual(h, { alg: 'ES256', kid: 'KEY1234567', id: 'TEAM123456.com.example.pirateview' });
  assert.deepEqual(c, { iss: 'TEAM123456', iat: nowS, exp: nowS + 3600, sub: 'com.example.pirateview' });
  assert.equal(exp, nowS + 3600);
  assert.equal(Buffer.from(token.split('.')[2], 'base64url').length, 64);   // raw r‖s, as JWS requires (not DER)
  assert.ok(verifies(token));
});

test('the .p8 key is read however it was pasted, and only a P-256 key is accepted', () => {
  const body = PEM.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  for (const pasted of [PEM, PEM.replace(/\n/g, '\\n'), `"${PEM.trim()}"`, Buffer.from(PEM).toString('base64'), body])
    assert.equal(readKey(pasted).asymmetricKeyDetails.namedCurve, 'prime256v1');
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => readKey(rsa), /P-256/);
  assert.equal(configFrom({ ...ENV, WEATHERKIT_KEY_ID: ' ' }), null);
});

test('without credentials the function answers "not configured" and never calls Apple', async () => {
  let calls = 0;
  const h = createHandler({ env: {}, fetchImpl: async () => { calls++; throw new Error('no'); } });
  const res = mockRes(); await h({ query: { spot: 'dewey' } }, res);
  assert.equal(res.statusCode, 200); assert.deepEqual(res.body, { configured: false, spot: 'dewey' });
  const bad = mockRes(); await h({ query: { spot: 'paris' } }, bad);
  assert.equal(bad.statusCode, 400);
  const proto = mockRes(); await h({ query: { spot: 'constructor' } }, proto);
  assert.equal(proto.statusCode, 400);
  assert.equal(calls, 0);
});

test('configured: asks Apple for the beach with a valid token, trims the answer, caches by Apple\'s expiry', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push(url);
    if (url.endsWith('/attribution/en')) return new Response(JSON.stringify({ 'logoDark@1x': '/assets/branding/en/new1.png', 'logoDark@2x': '/assets/branding/en/new2.png', 'logoDark@3x': '/assets/branding/en/new3.png' }));
    const tok = opts.headers.Authorization.replace(/^Bearer /, '');
    assert.ok(verifies(tok)); assert.equal(decode(tok)[1].sub, 'com.example.pirateview');
    return new Response(JSON.stringify(apple({ mm: i => (i >= 12 ? 1.2 : 0), summary: [{ startTime: iso(T0), endTime: iso(T0 + 12 * MIN), condition: 'clear', precipitationChance: 0, precipitationIntensity: 0 }, { startTime: iso(T0 + 12 * MIN), condition: 'rain', precipitationChance: 0.8, precipitationIntensity: 1.2 }] })));
  };
  const h = createHandler({ env: ENV, fetchImpl, now: () => NOW });
  const res = mockRes(); await h({ query: { spot: 'oc-midtown' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(seen[0], weatherUrl(SPOTS['oc-midtown']));
  const b = res.body;
  assert.equal(b.configured, true); assert.equal(b.available, true); assert.equal(b.provider, 'Apple Weather');
  assert.equal(b.logo.x2, 'https://weatherkit.apple.com/assets/branding/en/new2.png');
  assert.equal(b.legal, 'https://developer.apple.com/weatherkit/data-source-attribution/');
  assert.equal(b.minutes.length, 90); assert.deepEqual(b.minutes[12], [12, 0.8, 1.2]);
  assert.deepEqual(b.summary[1], { start: iso(T0 + 12 * MIN), end: null, condition: 'rain', chance: 0.8, intensity: 1.2 });
  assert.match(res.headers['cache-control'], /s-maxage=(\d+)/);
  const ttl = +/s-maxage=(\d+)/.exec(res.headers['cache-control'])[1];
  assert.ok(ttl >= 60 && ttl <= 300, `ttl ${ttl}`);
  assert.ok(!JSON.stringify(b).includes(PEM.slice(30, 60)));
  // the token is reused for the next request (one signature an hour, not one per call)
  const res2 = mockRes(); await h({ query: { spot: 'dewey' } }, res2);
  assert.equal(seen.filter(u => u.endsWith('/attribution/en')).length, 1);
});

test('Apple errors and places without a minute forecast are answered honestly', async () => {
  const run = async (respond, env = ENV) => { const res = mockRes(); await createHandler({ env, fetchImpl: async u => (u.endsWith('/attribution/en') ? new Response('{}') : respond()), now: () => NOW })({ query: { spot: 'dewey' } }, res); return res; };
  const auth = await run(() => new Response('', { status: 401 }));
  assert.equal(auth.statusCode, 502); assert.deepEqual([auth.body.configured, auth.body.available, auth.body.reason], [true, false, 'auth']);
  const none = await run(() => new Response(JSON.stringify({})));
  assert.equal(none.statusCode, 200); assert.equal(none.body.reason, 'not-offered');
  const temp = await run(() => new Response(JSON.stringify(apple({ extra: { temporarilyUnavailable: true } }))));
  assert.equal(temp.body.reason, 'temporarily-unavailable');
  const key = await run(() => new Response('{}'), { ...ENV, WEATHERKIT_PRIVATE_KEY: 'not a key' });
  assert.equal(key.statusCode, 500); assert.equal(key.body.reason, 'key');
  assert.equal(trimNextHour(apple({ extra: { attributionURL: 'https://evil.example/x' } })).legal, LEGAL);
});

test('next hour in words: dry, starting, possible, stopping (and again), continuing heavier', () => {
  const dry = words(apple());
  assert.deepEqual([dry.kind, dry.head], ['dry', 'No rain for the next hour']);

  const at = (k, c, mm, end) => ({ startTime: iso(T0 + k * MIN), ...(end != null ? { endTime: iso(T0 + end * MIN) } : {}), condition: c, precipitationChance: c === 'clear' ? 0 : 0.8, precipitationIntensity: mm });
  const starting = words(apple({ mm: i => (i >= 12 && i < 40 ? 1.1 : 0), summary: [at(0, 'clear', 0, 12), at(12, 'rain', 1.1, 40), at(40, 'clear', 0)] }));
  assert.equal(starting.head, 'Rain starting in 12 min');          // 6:42 PM from 6:30:20 → 11.7 → 12
  assert.equal(starting.sub, `Until about ${clock(T0 + 40 * MIN)} · light`);

  const possible = words(apple({ mm: i => (i >= 20 ? 0.4 : 0), summary: [at(0, 'clear', 0, 20), { ...at(20, 'rain', 0.4), precipitationChance: 0.3 }] }));
  assert.equal(possible.head, 'Rain possible in 20 min');

  const stopping = words(apple({ mm: i => (i < 8 ? 3.4 : i >= 35 ? 0.6 : 0), summary: [at(0, 'rain', 3.4, 8), at(8, 'clear', 0, 35), at(35, 'rain', 0.6)] }));
  assert.equal(stopping.head, 'Rain stopping in 8 min');
  assert.equal(stopping.sub, `Again about ${clock(T0 + 35 * MIN)} · moderate`);

  const steady = words(apple({ mm: i => (i < 25 ? 1 : 9), summary: [at(0, 'rain', 9)] }));
  assert.equal(steady.head, 'Rain for the next hour');
  assert.equal(steady.sub, `Heavy about ${clock(T0 + 25 * MIN)} · light now`);
  for (const r of [starting, stopping, steady]) assert.ok(r.sub.length <= 31, r.sub);

  const snow = words(apple({ mm: i => (i >= 5 ? 0.5 : 0), summary: [at(0, 'clear', 0, 5), at(5, 'snow', 0.5)] }));
  assert.equal(snow.head, 'Snow starting in 5 min');
  const cold = words(apple({ mm: i => (i >= 5 ? 0.5 : 0), summary: [at(0, 'clear', 0, 5), at(5, 'precipitation', 0.5)] }), NOW, { tempF: 31 });
  assert.equal(cold.head, 'Precipitation starting in 5 min');
  assert.equal(words(apple(), NOW, { tempF: 30 }).head, 'No rain or snow for the next hour');
});

test('next hour is shown only when fresh and covering the hour; minutes count from now', () => {
  const w = apple({ mm: i => (i >= 12 ? 1 : 0), summary: [{ startTime: iso(T0), endTime: iso(T0 + 12 * MIN), condition: 'clear' }, { startTime: iso(T0 + 12 * MIN), condition: 'rain', precipitationChance: 0.9, precipitationIntensity: 1 }] });
  assert.equal(usableNextHour(served(w), T0 - MIN + MAX_AGE + 1), null);                   // Apple's read time too old
  assert.equal(usableNextHour(served(apple({ t0: NOW + 5 * MIN })), NOW), null);          // starts in the future
  assert.equal(usableNextHour(served(apple({ t0: NOW - 70 * MIN, read: NOW - 2 * MIN })), NOW), null); // ends too soon
  assert.equal(usableNextHour({ configured: true, available: false, reason: 'not-offered' }, NOW), null);
  assert.equal(usableNextHour({ configured: false }, NOW), null);
  assert.equal(words(w, NOW + 5 * MIN).head, 'Rain starting in 7 min');                   // the same copy, 5 min later
  assert.equal(words(w, T0 + 12 * MIN + 10e3).head, 'Rain for the next hour');           // and once it has begun

  const bars = minuteBars(usableNextHour(served(w), NOW), NOW);
  assert.equal(bars.length, 60); assert.equal(bars[0].t, T0); assert.equal(bars[11].mm, 0); assert.equal(bars[12].mm, 1);
  assert.equal(barShare(0), 0); assert.ok(barShare(0.2) > 0 && barShare(2.4) < 0.34);
  assert.ok(barShare(5) > 0.33 && barShare(5) < 0.66); assert.ok(barShare(10) > 0.66 && barShare(40) === 1);
});

test('under a next-hour answer, the NWS line says the day without contradicting it', () => {
  const start = Math.floor(NOW / H) * H, rowsOf = pops => pops.map((pop, i) => ({ t: new Date(start + i * H), pop }));
  assert.equal(laterLine(rainSummary(rowsOf(Array(24).fill(3)), NOW)), 'Next 24 h: rain unlikely');
  const low = Array(24).fill(5); low[4] = 30;
  assert.equal(laterLine(rainSummary(rowsOf(low), NOW)), 'Next 24 h: low chance · highest around 10 PM');
  const later = Array(24).fill(10); later[3] = 50;
  assert.equal(laterLine(rainSummary(rowsOf(later), NOW)), 'Next 24 h: rain possible from around 9 PM');
  const nowish = Array(24).fill(70);
  assert.equal(laterLine(rainSummary(rowsOf(nowish), NOW)), 'Next 24 h: rain likely at times');
  assert.equal(laterLine(rainSummary([], NOW)), 'NWS hourly chances not available');
});
