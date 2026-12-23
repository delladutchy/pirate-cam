// GET /api/nexthour?spot=dewey → Apple Weather's next-hour precipitation forecast (WeatherKit REST API,
// data set forecastNextHour) for a Pirate View beach: Apple's own periods ("clear", then "rain" from
// 7:42 PM…) and the chance and intensity for each minute of the next hour. This is Pirate View's only
// minute-by-minute source; nothing is derived from NWS hourly chances or radar.
//
// It runs only when the WeatherKit credentials are in the project's environment:
//   WEATHERKIT_TEAM_ID      Apple Developer Team ID (10 characters)
//   WEATHERKIT_SERVICE_ID   the Services ID registered for WeatherKit, e.g. com.example.weatherkit-client
//   WEATHERKIT_KEY_ID       the Key ID of the WeatherKit key (10 characters)
//   WEATHERKIT_PRIVATE_KEY  the contents of that key's AuthKey_<KEY ID>.p8 file (PEM; \n-escaped or
//                           base64 also accepted)
// Without them it answers { configured: false } and the app keeps the NWS hourly rain outlook.
//
// The private key never leaves this function: it signs a one-hour ES256 developer token as Apple's
// "Request authentication for WeatherKit REST API" describes, reused until 10 min before it expires.
// Only the beaches below can be asked for, so the monthly call allowance can't be spent on other places.
// Cached at Vercel's edge for Apple's own validity (expireTime), kept between 1 and 5 min: about 12
// calls an hour per beach at most, well inside the 500,000 calls a month of the Developer Program.
// Self-contained on purpose (no imports but node:crypto): Vercel deploys this file as one function.
import { createPrivateKey, sign } from 'node:crypto';

/** Pirate View's beaches (js/config/spots.js; tests/nexthour.test.mjs keeps the two in step). */
export const SPOTS = {
  dewey: [38.6915, -75.0745], bethany: [38.5395, -75.0545], southside: [38.6050, -75.0605], northside: [38.6125, -75.0650],
  conquest: [38.6500, -75.0700], 'oc-downtown': [38.3441, -75.0811], 'oc-midtown': [38.3579, -75.0733],
};
export const WK = 'https://weatherkit.apple.com';
export const LEGAL = 'https://weatherkit.apple.com/legal-attribution.html';
// Apple's logo for dark backgrounds, as GET /attribution/en lists it (refreshed from there once a day)
const LOGO = { x1: '/assets/branding/en/Apple_Weather_wht_en_1X_090122.png', x2: '/assets/branding/en/Apple_Weather_wht_en_2X_090122.png', x3: '/assets/branding/en/Apple_Weather_wht_en_3X_090122.png' };
const MIN = 60e3;

export function configFrom(env = {}) {
  const v = k => String(env[k] || '').trim();
  const teamId = v('WEATHERKIT_TEAM_ID'), serviceId = v('WEATHERKIT_SERVICE_ID'), keyId = v('WEATHERKIT_KEY_ID'), pem = v('WEATHERKIT_PRIVATE_KEY');
  return teamId && serviceId && keyId && pem ? { teamId, serviceId, keyId, pem } : null;
}

/** The .p8 key as pasted into an environment variable → a P-256 private KeyObject (throws if it isn't one). */
export function readKey(raw) {
  let s = String(raw || '').trim().replace(/^['"]|['"]$/g, '').replace(/\\n/g, '\n');
  if (!s.includes('-----BEGIN')) {
    const d = Buffer.from(s.replace(/\s+/g, ''), 'base64').toString('utf8');
    s = d.includes('-----BEGIN') ? d : `-----BEGIN PRIVATE KEY-----\n${(s.replace(/\s+/g, '').match(/.{1,64}/g) || []).join('\n')}\n-----END PRIVATE KEY-----\n`;
  }
  const key = createPrivateKey(s);
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('not a P-256 key');
  return key;
}

const b64u = x => Buffer.from(x).toString('base64url');
/** A WeatherKit developer token: header { alg, kid, id: TEAM.SERVICE }, claims { iss, iat, exp, sub } only. */
export function developerToken({ teamId, serviceId, keyId }, key, nowS = Math.floor(Date.now() / 1000), ttlS = 3600) {
  const data = `${b64u(JSON.stringify({ alg: 'ES256', kid: keyId, id: `${teamId}.${serviceId}` }))}.${b64u(JSON.stringify({ iss: teamId, iat: nowS, exp: nowS + ttlS, sub: serviceId }))}`;
  return { token: `${data}.${b64u(sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }))}`, exp: nowS + ttlS };
}

export const weatherUrl = ([lat, lon]) => `${WK}/api/v1/weather/en/${lat}/${lon}?dataSets=forecastNextHour&timezone=America/New_York&countryCode=US`;

const time = s => { const t = Date.parse(s); return Number.isFinite(t) ? t : null; };
const iso = t => (t == null ? null : new Date(t).toISOString());
const r2 = v => Math.round(v * 100) / 100;
const chance = v => (Number.isFinite(+v) && v !== null ? r2(Math.max(0, Math.min(1, +v > 1 ? +v / 100 : +v))) : null);
const mmh = v => (Number.isFinite(+v) && v !== null ? r2(Math.max(0, +v)) : null);

/** Apple's weather response → the compact next hour, or { unavailable: reason } when it has none. */
export function trimNextHour(w) {
  const f = w?.forecastNextHour, md = f?.metadata || {};
  if (!f) return { unavailable: 'not-offered' };          // no next-hour forecast for this place
  if (md.temporarilyUnavailable) return { unavailable: 'temporarily-unavailable' };
  const rows = (Array.isArray(f.minutes) ? f.minutes : []).map(m => [time(m?.startTime), chance(m?.precipitationChance), mmh(m?.precipitationIntensity)])
    .filter(m => m[0] != null).sort((a, b) => a[0] - b[0]);
  if (!rows.length) return { unavailable: 'no-minutes' };
  const start = rows[0][0];
  return {
    readTime: iso(time(md.readTime)), expireTime: iso(time(md.expireTime)), forecastStart: iso(time(f.forecastStart)), forecastEnd: iso(time(f.forecastEnd)),
    legal: /^https:\/\/[^/]*apple\.com\//.test(md.attributionURL || '') ? md.attributionURL : LEGAL,
    start: iso(start),
    minutes: rows.map(([t, c, i]) => [Math.round((t - start) / MIN), c, i]),       // [minutes after start, chance 0–1, mm/h]
    summary: (Array.isArray(f.summary) ? f.summary : []).map(p => ({ start: iso(time(p?.startTime)), end: iso(time(p?.endTime)), condition: String(p?.condition || '').toLowerCase(), chance: chance(p?.precipitationChance), intensity: mmh(p?.precipitationIntensity) }))
      .filter(p => p.start),
  };
}

async function get(fetchImpl, url, opts, ms) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  try { return await fetchImpl(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(timer); }
}
const fail = (reason, status) => Object.assign(new Error(reason), { reason, status });

export function createHandler({ env = process.env, fetchImpl = (...a) => fetch(...a), now = Date.now } = {}) {
  let key = null, tok = null, logo = { ...LOGO, at: 0 };
  const token = cfg => {
    const s = Math.floor(now() / 1000);
    if (!tok || tok.exp - s < 600) tok = developerToken(cfg, key ||= readKey(cfg.pem), s);
    return tok.token;
  };
  const refreshLogo = async () => {     // best effort: the last known logo stays if this fails
    if (now() - logo.at < 24 * 3600e3) return;
    logo.at = now();
    try {
      const r = await get(fetchImpl, `${WK}/attribution/en`, {}, 2500), a = r.ok ? await r.json() : null, ok = p => typeof p === 'string' && p.startsWith('/assets/');
      if (a && ok(a['logoDark@1x']) && ok(a['logoDark@2x'])) logo = { x1: a['logoDark@1x'], x2: a['logoDark@2x'], x3: ok(a['logoDark@3x']) ? a['logoDark@3x'] : a['logoDark@2x'], at: logo.at };
    } catch { /* keep the last one */ }
  };
  return async function handler(req, res) {
    const spot = String(req.query?.spot || ''), at = Object.hasOwn(SPOTS, spot) ? SPOTS[spot] : null;
    if (!at) return res.status(400).json({ error: 'unknown spot' });
    const cfg = configFrom(env);
    if (!cfg) { res.setHeader('Cache-Control', 'public, s-maxage=600'); return res.status(200).json({ configured: false, spot }); }
    const attribution = () => ({ provider: 'Apple Weather', logo: { x1: WK + logo.x1, x2: WK + logo.x2, x3: WK + logo.x3 } });
    try {
      let auth;
      try { auth = token(cfg); } catch { throw fail('key', 500); }
      const [r] = await Promise.all([get(fetchImpl, weatherUrl(at), { headers: { Authorization: `Bearer ${auth}` } }, 6000), refreshLogo()]);
      if (r.status === 401 || r.status === 403) { tok = null; throw fail('auth', 502); }
      if (!r.ok) throw fail(`upstream-${r.status}`, 502);
      const nh = trimNextHour(await r.json());
      if (nh.unavailable) {
        res.setHeader('Cache-Control', `public, s-maxage=${nh.unavailable === 'not-offered' ? 900 : 120}`);
        return res.status(200).json({ configured: true, available: false, spot, reason: nh.unavailable, ...attribution() });
      }
      const ttl = Math.max(60, Math.min(300, Math.round(((time(nh.expireTime) ?? 0) - now()) / 1000)));
      res.setHeader('Cache-Control', `public, s-maxage=${ttl}, stale-while-revalidate=60`);
      return res.status(200).json({ configured: true, available: true, spot, ...attribution(), ...nh });
    } catch (e) {
      const reason = e?.reason || (e?.name === 'AbortError' ? 'timeout' : 'upstream');
      console.error('nexthour:', reason, spot);          // never the key or the token
      res.setHeader('Cache-Control', 'public, s-maxage=30');
      return res.status(e?.status || 502).json({ configured: true, available: false, spot, reason });
    }
  };
}

export default createHandler();
