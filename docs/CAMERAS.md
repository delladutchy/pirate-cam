# Live cameras: reliability

`js/ui/camera.js` builds the players; `js/ui/camsupervisor.js` (pure logic, unit-tested in
`tests/camera.test.mjs`) decides when a camera is rebuilt, recovered, sent back to live, reloaded or
reported as unavailable. `renderMedia(media, cam)` is still the only entry point, and nothing reloads a
camera when the forecast time changes.

## Root causes (measured December 2026)

| Problem | Cause | Evidence |
|---|---|---|
| "Live camera temporarily unavailable" stayed up after a DelDOT feed came back | every fatal hls.js error went straight to the failure panel; nothing ever retried | fault server: 30 s outage → panel stayed up for the whole minute after the feed returned |
| Inlet cams died for good after a while | DelDOT (Wowza) gives each viewer a session (`chunklist_w<id>.m3u8`); an old session's chunklist is refused (403) and hls.js only ever reloads the chunklist, never the master playlist | real feeds: earlier sessions' chunklists answered 403 in 7 of 67 samples per camera; fresh SCAM169 chunklists 404'd 3 of 67 times |
| Frozen picture with no message | no watchdog: nothing noticed a picture that stopped moving without an error (the source's live edge standing still, a hanging server, falling behind DelDOT's short live window of ~1–3 segments of 2.9–26 s) | fault server: frozen playlist → ~40 s frozen with no message; hanging server → frozen, then the panel for good. Real feeds: 0–1 segments in the playlist in ~20 % of samples; live edge still for up to ~40 s |
| Memory grew while a camera stayed open | `backBufferLength: Infinity` keeps every played second in the browser's media buffer | 15 min of playback: 918 s of video held and growing ~58 s a minute (≈ 57–90 MB at DelDOT's bitrates); now a steady 54 s |
| Risk: Angelcam stream stops on a page left open ~2 h | the embed's stream token is valid **2 h** (JWT `exp − iat = 7200 s`). While it is still valid, Angelcam's stream server answers with a 301 to the same playlist with a fresh 2 h token (seen from ~1 h on); once expired it answers **401** (checked 1 and 5 min after expiry). Angelcam's own page only reloads when its status endpoint says *not playable*. Whether Angelcam's player follows the renewal redirects was **not** verified, so the reload at 100 min is a safeguard | decoded tokens of all four Angelcam cams; 401 for missing / altered / expired token |
| One failed hls.js download broke HLS cams for the visit — in browsers without native HLS (e.g. Firefox) | the loader promise cached `null`; the code then tried native HLS. Edge / recent Chrome play HLS natively, so there the old code got away with it (`hlsjsfail` scenario recovered on both versions) | code reading; `hlsjsfail` scenario |
| Nothing happened on network return, wake, or return to the tab | no `online` / `offline` / `visibilitychange` / `pageshow` handling | code reading; scenarios |

## What happens now

| Situation | DelDOT (hls.js / native `<video>`) | Angelcam / YouTube (iframe) |
|---|---|---|
| Opening | "Connecting to camera…" (only shown if it takes longer than ~1 s) | same, until the iframe loads |
| Fatal error (network, expired session, bad playlist) | rebuilt with a fresh hls.js instance and a fresh master playlist (new session at the live edge); back-off 1, 2, 4, 8, then every 15 s; "Reconnecting…" over the last picture; after 3 failed attempts the panel "Live camera temporarily unavailable · Retrying automatically · Try again" | — (the page can't see inside) |
| Media (decode) error | `recoverMediaError()` up to twice a minute, then a rebuild | — |
| Picture not moving for 20 s (no error) | jump to the live edge; still frozen 20 s later → rebuild | — |
| No picture 20 s after (re)building | rebuild | iframe not loaded after 30 s → reload |
| Viewer paused the video | left alone | — |
| Autoplay refused (e.g. iPhone Low Power Mode) | no rebuild loop; the player's play button is left for the viewer | — |
| Page hidden | after 30 s the stream is stopped (no background downloads); rebuilt at live on return | left alone; reloaded on return after ≥ 10 min away |
| Device slept / page frozen (clock jump > 30 s) or restored from the back/forward cache | rebuilt at live | reloaded |
| Offline | retries pause, "You’re offline — the camera reconnects when the connection is back" | same message |
| Back online | rebuilt at once — unless the picture kept playing through a brief drop and the player never failed: then left alone | reloaded at once after a drop of ≥ 5 s; a shorter blip is left alone |
| Angelcam open for 100 min | — | reloaded before the 2 h token runs out (waits until the page is visible) |

hls.js settings (`hlsConfig()`): `backBufferLength: 30`; a segment request with no first byte for 8 s fails
(hls.js's default allowed 10 s, then 120 s in all), while a slow, working download may take up to 45 s (DelDOT segments
run up to 29 s). "Playing" means the video's time advancing at about real-time speed — a seek (our jump to live,
hls.js's start position) does not count. Every rebuild is a new `<video>` element; teardown destroys hls.js, releases the
video's source and removes every listener and timer.

## Diagnostics

Every camera event is logged to the console as `[camera] <event> {cam, kind, …}` (failures as warnings) and kept in
`window.__pvCamLog` (last 200 entries). Events: `playing` (with `startupMs`), `fatal` (hls.js `type`, `details`,
HTTP `code`, URL without its query), `stall`, `start-timeout`, `load-timeout`, `retry-scheduled` (`attempt`,
`delayMs`), `rebuild` / `reload` (`reason`), `suspend`, `wake`, `offline`, `online`, `waiting-for-network`,
`autoplay-blocked`, `user-retry`. URLs are logged without their query string, so stream tokens never appear.
Non-fatal hls.js errors (which hls.js retries itself) are logged with `console.debug`.

To look at a viewer's problem: open the browser console on the page and run `copy(JSON.stringify(__pvCamLog))`.

## Testing

* `npm test` — `tests/camera.test.mjs`: every rule above with a fake clock (no browser, no network).
* Browser tests (not part of `npm test`; Playwright driving Edge on Windows) were run, old and new code side by side,
  with a fault-injecting live HLS server built from real DelDOT segments: outage, hanging server, frozen playlist,
  expired session, camera opened during an outage, network loss, a 1.5 s blip, page hidden 2 and 10 min, a 20 min
  clock jump (sleep), hls.js failing to load, 200 camera switches, a 20-cycle outage soak and 15 minutes of
  continuous playback — and the whole app against the real public feeds (both Inlet cams 5 min each with a 30 s
  network drop, Angelcam with a 20 s drop, 24 switches through all eight cameras).
* Not covered: real phones (iOS Safari's native HLS, Low Power Mode, a real device sleep, iOS backgrounding),
  Firefox / Safari desktop, and whether Angelcam's own player survives its token expiry (the 100 min reload is
  unit-tested; the 401 after expiry was checked directly against Angelcam's stream URL).
