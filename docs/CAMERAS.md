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
| Fatal error (network, expired session, bad playlist) | rebuilt with a fresh hls.js instance and a fresh master playlist (new session at the live edge); back-off 1, 2, 4, 8, then every 15 s; "Reconnecting…" over the last picture, held greyed out (no black screen); after 3 failed attempts the panel "Live camera temporarily unavailable · Retrying automatically · Try again" | — (the page can't see inside) |
| Media (decode) error | "Reconnecting…" and `recoverMediaError()` up to twice a minute, then a rebuild | — |
| Picture not moving for 4 s (no error) | "Waiting for the camera…", picture greyed out, until it moves again | — |
| Picture not moving for 20 s (no error) | jump to the live edge; still frozen 20 s later → rebuild | — |
| No picture 20 s after (re)building | rebuild | iframe not loaded after 30 s → reload |
| Viewer paused the video | left alone | — |
| Autoplay refused (e.g. iPhone Low Power Mode) | no rebuild loop; the player's play button is left for the viewer | — |
| Page hidden | after 30 s the stream is stopped (no background downloads); rebuilt at live on return, the last picture held greyed out until the new one plays | left alone; reloaded on return after ≥ 10 min away |
| Device slept / page frozen (clock jump > 30 s) or restored from the back/forward cache | rebuilt at live | reloaded |
| Offline | retries pause, "You’re offline — the camera reconnects when the connection is back" | same message |
| Back online | rebuilt at once — unless the picture kept playing through a brief drop and the player never failed: then left alone | reloaded at once after a drop of ≥ 5 s; a shorter blip is left alone |
| Angelcam open for 100 min | — | reloaded before the 2 h token runs out (waits until the page is visible) |

**Never an old picture passed off as live.** Whenever a `<video>` camera is not live — stalled, reconnecting,
offline — the picture is greyed out and darkened under the status line. When a player is rebuilt, its last picture is
copied to a canvas and shown the same way (greyed, with the status line) until the new player is really playing,
instead of a black screen; it is dropped at once if the browser refuses to play (so the play button shows). Iframe
players (Angelcam, YouTube) can't be copied: their reload shows ~0.5–0.8 s of black (measured; the new Angelcam player
shows a picture within ~1 s), which was left as it is.

hls.js settings (`hlsConfig()`): `backBufferLength: 30`; a segment request with no first byte for 8 s fails
(hls.js's default allowed 10 s, then 120 s in all), while a slow, working download may take up to 45 s (DelDOT segments
run up to 29 s). "Playing" means the video's time advancing at about real-time speed — a seek (our jump to live,
hls.js's start position) does not count. Every rebuild is a new `<video>` element; teardown destroys hls.js, releases the
video's source and removes every listener and timer.

## Diagnostics

Every camera event is logged to the console as `[camera] <event> {cam, kind, …}` (failures as warnings) and kept in
`window.__pvCamLog` (last 200 entries). Events: `playing` (with `startupMs`), `still` / `resumed` (the picture stopped / moved again), `recovered` (moving again after a jump to live or an in-place recovery), `fatal` (hls.js `type`, `details`,
HTTP `code`, URL without its query), `stall`, `start-timeout`, `load-timeout`, `retry-scheduled` (`attempt`,
`delayMs`), `rebuild` / `reload` (`reason`), `suspend`, `wake`, `offline`, `online`, `waiting-for-network`,
`autoplay-blocked`, `user-retry`. URLs are logged without their query string, so stream tokens never appear.
Non-fatal hls.js errors (which hls.js retries itself) are logged with `console.debug`.

To look at a viewer's problem: open the browser console on the page and run `copy(JSON.stringify(__pvCamLog))`.

## Browsers and devices

| Browser / device | Playback path | How it was tested | Result |
|---|---|---|---|
| Edge / Chrome (Windows, Mac) | hls.js + MediaSource | headless Edge, all fault scenarios, real feeds | recovers from every fault |
| Firefox | hls.js + MediaSource (no native HLS) | Playwright's Firefox 162 on Windows, all fault scenarios incl. hls.js failing to load | recovers from every fault |
| Android Chrome | hls.js + MediaSource | **emulated**: Edge with a Pixel 7 screen, user agent and touch | plays, recovers; status and held picture fit the phone layout |
| iPhone, iOS 17.1 or later | hls.js + Apple's ManagedMediaSource (hls.js sets `disableRemotePlayback`, as Safari requires) | **simulated**: the page sees only `ManagedMediaSource` (stood in for by Edge's MediaSource) | plays, recovers from every fault |
| iPhone before iOS 17.1 | Safari's native HLS | **simulated**: MediaSource removed, so the page plays the stream natively in Edge | plays, recovers from every fault |

None of this ran on a phone. Not verified on real devices: Safari's own media engine (native HLS errors and
stalls, drawing a native-HLS video onto the held-picture canvas), iOS Low Power Mode, iOS pausing video when the app
goes to the background (if iOS pauses it before the page is reported hidden, the camera counts as paused by the
viewer and, after an absence under 30 s, waits for a tap on return; after longer it is rebuilt anyway), a real sleep, and cellular networks. Playwright's WebKit on Windows has neither
MediaSource nor native HLS, so it can't stand in for Safari.

## Testing

* `npm test` — `tests/camera.test.mjs`: every rule above with a fake clock (no browser, no network).
* Browser tests (not part of `npm test`; Playwright driving Edge on Windows) were run, old and new code side by side,
  with a fault-injecting live HLS server built from real DelDOT segments: outage, hanging server, frozen playlist,
  expired session, camera opened during an outage, network loss, a 1.5 s blip, page hidden 2 and 10 min, a 20 min
  clock jump (sleep), hls.js failing to load, 200 camera switches, a 20-cycle outage soak and 15 minutes of
  continuous playback — and the whole app against the real public feeds (both Inlet cams 5 min each with a 30 s
  network drop, Angelcam with a 20 s drop, 24 switches through all eight cameras).
* The same fault scenarios on Firefox and on the simulated iPhone media paths, and black-screen time measured through
  each kind of reconnect (`tests/browser/flash.mjs`): see `docs/camera-evidence/`.
  Measured on the fake stream (Edge; Firefox and the simulated iPhone paths alike): black screen during a 25 s outage
  4 s → 0 s (the held picture instead); on return after 35 s hidden, black → 0 s; a frozen feed shown as if live
  37.7 s → 4.7 s; frozen while offline 18.6 s → 0.7 s. A held picture was never up while the camera said "playing"
  and was always greyed out. On the native-HLS path an outage also shows 0 s of black.
* An unplanned real sleep: the test laptop went into Modern Standby for ~7 h during a run; the Edge
  "page hidden" scenario and the 20-cycle Firefox soak running across it both recovered after the wake.
* Not covered: real phones (see above), Safari on a Mac, and whether Angelcam's own player survives its token expiry (the 100 min reload is
  unit-tested; the 401 after expiry was checked directly against Angelcam's stream URL).

## Early start (23 Dec 2026)

The launch camera is created by a small script at the top of `index.html` before the app's code has loaded (see
docs/LAUNCH.md); `renderMedia` in `js/ui/camera.js` adopts that iframe only when it is the same camera address and no camera
is on screen yet, so the supervisor watches it from the start exactly as one it made itself (its load, or an already
loaded page reported at once). Any other camera — a different beach in the address, a switch — is built as before.

## Start-up speed (24 Dec 2026)

Measured as **time to the first decoded video frame** (`requestVideoFrameCallback` on the `<video>` inside the provider's
player, and a second time once the picture has moved 0.2 s), never the iframe's `load` event. Each camera was compared with
the provider's own player alone in a bare page (same iframe attributes, or stock hls.js for DelDOT) under the same
conditions: cold start (empty cache), reload, a switch from another beach, Chrome and WebKit, and a slow phone-like
connection (4 Mbps down, 150 ms, CPU ×4). The app was served over HTTP/2 with brotli like Vercel; an HTTP/1.1 test server
makes 80 modules queue behind six connections and invents a ~3 s Inlet delay that production doesn't have.

What the app was adding, and what was done:

* **Phones, YouTube (Ocean City):** the 3:2 side crop made YouTube's player 118 % wide, so YouTube started a size up
  (1280-wide instead of 854 on a 2× screen) and the first picture came 0.3–0.6 s later on the slow connection. YouTube's
  player is now shown at its real size (it letterboxes the picture itself; the box keeps its 3:2 size).
* **Switching to an Inlet camera:** hls.js (~125 KB) was only downloaded at the tap — on the slow connection the stream was
  asked for ~0.42 s after the tap, now ~0.11 s. It is fetched into the cache (fetched, not run, never a stream) 12 s after an
  Angelcam / YouTube camera's page has loaded, and not with Save-Data; the switch then reads it from disk (checked in Chrome
  and in WebKit with a persistent profile, as Safari and the Home Screen app have). 3 s after the load was too soon: on the
  slow connection it landed in Bethany South's first segment and put its picture 0.6 s later.
* **Ocean City Downtown** pointed at a stream that ended on 2026-11-26 ("Video unavailable"). It now uses the owner's
  channel embed (`embed/live_stream?channel=…`), which plays whatever that channel has live (verified live and moving in
  Chrome and WebKit).

* **Inlet launch (Southside / Northside opened first):** hls.js was only run when the app's player asked for it, and the
  connection to DelDOT's server only opened at the stream's first request. On production the stream went out 0.1–0.3 s after
  hls.js had arrived on a fast first visit, and 0.6 s after it (0.82 s instead of 0.2 s) on a repeat visit over a slow
  connection: the app's ~80 modules (each revalidated) and then compiling hls.js (~0.2 s on a slow phone CPU) came first.
  `index.html` now runs hls.js as soon as it is here (camera.js's `loadHls()` waits for that copy, or loads a new one if it
  failed) and opens the connection to the stream's server meanwhile. First picture, before → after (lab, each file answered
  after a server round trip like Vercel's): cold 100 ms / CPU ×4 1.44 → 1.01 s, WebKit cold 0.83 → 0.63 s, slow 4 Mbps
  3.97 → 3.75 s, warm 1.04 → 1.00 s (medians of 6). Starting the player itself before the app (a separate small module)
  was tried again and saved nothing: the app's modules arrive with it and the app starts the camera first.

Checked and **not** an app delay: the launch camera's iframe is made ~0.2 s after navigation by `index.html`, before the
app's code; Angelcam cold starts match Angelcam's own player. About 1 Inlet launch in 15, in every version and in a plain
hls.js page alike, DelDOT answers the playlist at once and then holds the first segment 5–12 s (the playlist window itself
is irregular: segments of 4–29 s, sometimes one segment after the camera reconnects). On a slow connection the app's own
scripts and data share the bandwidth with the camera (~0.3 s for the scripts the page needs to run at all, 0.15–0.4 s for the
other beaches' forecasts, which the beach chips show). For the Inlet cameras it is ~1–1.4 s at 4 Mbps, because hls.js itself
arrives with the app's ~800 KB of start-up files (~1.35–1.5 s instead of ~0.6 s alone); Vercel shares the connection evenly
(a `fetchpriority` hint changed nothing), and on a fast connection the gap is ~0.1 s. Deferring any of it would slow the
rest of the page, so it stays.

Limited by the providers (nothing in the page can change these):

* **Angelcam (Dewey, Bethany):** a chain of player page (~0.5 s to first byte), its scripts, the playlist, then a whole
  6 s segment before anything is drawn. Bethany Ocean is a 3840-wide stream at ~6 Mbps (4–4.7 MB a segment), Bethany North /
  South 1920-wide at ~4 Mbps; Dewey is a single rendition that is sometimes 1920-wide at ~4 Mbps (~3 MB a segment) and
  sometimes 256-wide at ~1.4 Mbps — on a slow connection that alone is the difference between ~3.5 s and ~10 s. No lower
  quality is offered for slow connections. Keyframes come every ~2 s (Angelcam's recommended 1–2 s), but segments don't
  start on one: the first keyframe is up to 1.4–1.8 s into a segment. Idle cameras are not slow to wake: after 10 min with
  no viewer Angelcam restarts the session with a short 3 s first segment and answers the playlist in ~0.25 s.
  The setting that would materially shorten start-up is the camera owner's: a lower broadcast bitrate / resolution (e.g.
  1080p at ~2 Mbps, or 720p) with a fixed 1–2 s keyframe interval (no dynamic GOP / Zipstream). These are public broadcasts we
  don't control, and no other public embed of the same views was found.
* **DelDOT (Inlet):** segment sizes vary from ~350 to ~900 KB, which sets the first picture on a slow connection.
* **YouTube:** ~1 MB of player scripts before the stream is asked for.

Seconds to the first picture, Pirate View before → after this change, and the provider's own player (24 Dec 2026, two runs
each; a range where the runs differed; the occasional ~10 s run of either version was DelDOT or Angelcam holding the first
segment or player page):

| Camera | Cold, fast (Chrome) | Cold, slow 4 Mbps | Switch from Dewey, slow |
|---|---|---|---|
| Dewey | 1.5 → 1.4 · 1.5 | 3.2–3.4 → 3.2 · 3.2–9.6 | — |
| Bethany · Ocean | 2.3 → 2.2 · 2.3 | 12.7–13.1 → 12.8–13.3 · 11.1–12.9 | 10.5 → 10.4 · 10.5 |
| Bethany · North / South | 1.6–1.8 → 1.6–1.7 · 1.7 | 8.8–9.8 → 9.3–9.8 · 8.1–9.0 | — |
| Southside / Northside | 0.5–0.6 → 0.5–0.7 · 0.5 | 3.2 → 3.2 · 1.8–2.2 | 3.6–4.5 → 2.4 · 3.0–3.7 |
| OC Downtown | unavailable → 0.8 · 1.4–1.9 | — → 4.5 · 3.6–3.7 | — |
| OC Midtown | 0.8 → 0.8 · 0.8 | 5.3–5.5 → 4.7–5.0 · 3.7 | 3.9 → 3.5 · 3.6 |

Not measured here: a real iPhone (Home Screen launch, mobile network).
