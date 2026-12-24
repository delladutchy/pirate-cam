# Launch: what happens when Pirate View opens, and what was changed (21 Dec 2026)

Measured with `tests/browser/launch-*.mjs` (see the README there): a passive probe in the page records when each part
appears, main-thread blocks (a 25 ms heartbeat; frames; long tasks where the browser reports them), every rebuild of the
beach row and the day cards, every visible movement of the page's blocks, the camera's milestones, and the network.
Environments: iOS 26.5 Safari in the iOS Simulator (the iPhone's WebKit and media stack, on a Mac M2's CPU and network),
Chrome with a 4× slower CPU and 4G (100 ms, 9 Mbit/s) at an iPhone-sized screen, and Playwright's WebKit. "First visit":
no stored copies; "returning visitor": copies from a visit made 3 hours old. Main and the change were run interleaved.

## How a launch went before

1. The page is built (0.1–1.9 s: the module graph), the camera player is created at once, the beach on screen starts loading.
2. 600 ms later (iPhone Safari has no `requestIdleCallback`; Chrome: at once) **every other beach** started loading too:
   about 50 requests in parallel with the first beach and the camera.
3. The beaches share some downloads (the NWPS wave file, swell, water levels), so they **finished together**: their
   forecasts were built back to back in one long task, then each one **rebuilt the beach row and the day cards** and
   updated the map — 8 to 14 rebuilds in the first seconds.
4. Meanwhile the camera: an Angelcam/YouTube iframe shares the page's main thread in iOS Safari, so the long tasks
   delayed its start as well; its page paints **white** for a moment before the player draws.

## What was measured (medians)

| | drawn | camera¹ | blocked, first 4 s | longest block | row rebuilds | day-card rebuilds | all beach scores |
|---|---|---|---|---|---|---|---|
| **iOS Safari (sim), first visit** — main (n=4) | 0.61 s | 0.79 s | 278 ms | 139 ms | 8 | 9 | 1.1 s |
| change (n=5) | 0.70 s | 0.77 s | 224 ms | 133 ms | 2 | 3 | 1.8 s |
| **iOS Safari (sim), returning** — main (n=4) | 0.47 s | 0.69 s | 431 ms | 195 ms | 13 | 14 | 1.1 s |
| change (n=4) | 0.51 s | 0.75 s | 234 ms | 144 ms | 2 | 3 | 1.5 s |
| **Chrome, 4× CPU + 4G, first visit** — main (n=5) | 2.74 s | 3.41 s | 1438 ms | 750 ms | 8 | 9 | 3.4 s |
| change (n=5) | 2.72 s | 3.16 s | 975 ms | 479 ms | 2 | 3 | 4.0 s |
| **Chrome, 4× CPU + 4G, returning** — main (n=5) | 2.89 s | 2.85 s | 1262 ms | 878 ms | 8 | 9 | 3.2 s |
| change (n=5) | 2.42 s | 2.45 s | 1295 ms | 443 ms | 2 | 3 | 3.6 s |
| **WebKit, first visit** — main (n=5) | 0.42 s | 1.18 s | 184 ms | 177 ms | 8 | 9 | 0.5 s |
| change (n=5) | 0.35 s | 1.07 s | 112 ms | 112 ms | 2 | 3 | 0.7 s |
| **WebKit, returning** — main (n=5) | 0.61 s | 1.06 s | 309 ms | 309 ms | 8 | 9 | 0.8 s |
| change (n=5) | 0.32 s | 0.87 s | 121 ms | 121 ms | 2 | 3 | 0.6 s |

¹ the camera iframe's `load` (the picture follows 0.3–0.6 s later).

- **Loading every beach at once** is what blocks the page: the cost grows with how busy the CPU is. On the simulator's first
  runs after it booted (a busy CPU) main blocked 1.50 s of the first 4 s against 0.97 s with only the beach on screen loading,
  and the camera iframe took 1.52 s to load against 1.07 s. With a fast idle CPU the difference is small.
- **Rebuilding the beach buttons** costs little time (≈50 ms in all at 4× CPU), moved nothing on screen (no movement of any
  block after the first layout, in any run), kept the row's sideways scroll, and lost no tap in Chrome when it happened
  between finger-down and finger-up (8 of 8). It replaced the buttons under the viewer's finger 8–14 times in the first
  seconds; WebKit's and a real iPhone's touch handling during a rebuild could not be tested here.
- **Camera**: in filmed launches (iOS Simulator, screenshots every ~0.2 s) the camera area was white for a frame in 2 of 9
  launches of main, and once when switching to a YouTube camera (none in 4 launches and 12 switches with the cover); opened on its own, Angelcam's page is white for ~1 s. The
  iframe's `load` came 0.3–0.6 s before the first picture in every film aligned with the page's clock (6). Angelcam's own start varies (once 8+ s).
  DelDOT (HLS) starts took 4 s or more in 7 of 29 tries with main and 7 of 31 with the change: the playlist answered after
  ~4 s or the segments came late, while every other request was fast and answered at once from the same Mac — DelDOT's
  side (the supervisor's start timeout covers a start that never comes).
- Not caused by the launch, left as is: switching to or from an Ocean City beach changes the day-card row's height by
  78 px, which moves PirateCast below it. The font comes through an `@import` in `app.css` (one more render-blocking
  request before the first paint). Safari shows its own white page before the first paint (not the page's background).

## The change

1. `js/app.js`: the beach on screen loads first; the other beaches load after it is drawn, **one at a time**, each when the
   browser is idle (the 10-minute refresh too). Another beach's result updates **its own score on its button in place**
   and the map; the beach row and the day cards are rebuilt only for the beach on screen. A beach that fails never stops
   the others.
2. `js/ui/camera.js` + `css/app.css`: an iframe camera has a **black cover** until its page has loaded (3 s at most), so
   its white document is never seen. A cover, not a hidden iframe, so the player is never "invisible" to autoplay rules.

Trade-off: all the beach buttons have their scores up to 0.6 s later than before (they fill in left to right).

## Still to check on a real iPhone (Home Screen app)

The simulator is iOS Safari in a tab on a Mac's CPU and network. Not covered: the Home Screen app's own launch (its launch
screen, its separate storage, iOS restoring it after it has been in the background — then the camera reload and the
refresh run together), an iPhone's slower CPU and cellular network, real touches on the beach row while it fills in,
Low Power Mode, and how Angelcam's player behaves on a real device.

## 23 Dec 2026: the camera starts first; the font comes with the app

- **The camera starts before the app.** A small script at the top of `index.html`, before the stylesheet, picks the camera the
  app would pick (the beach in the address, else the first favorite, else Dewey; the list is checked against `js/config` by
  `tests/glance.test.mjs`) and creates its Angelcam / YouTube player the moment the camera box is parsed. `js/ui/camera.js`
  adopts that player (same address, the cover, the "loaded" report) instead of making a second one: one provider page per
  launch. For a DelDOT (HLS) camera it only fetches hls.js early (the app's player plays it at ~0.8 s in the simulator).
  Measured: iOS Simulator Safari, the Dewey iframe was made at 66–272 ms (before: 246–375 ms, after the module graph) and
  loaded at 0.61–0.76 s (before: 0.78–1.28 s); Chrome on a throttled connection (150 ms, 1.6 Mbit/s), made at 0.56–0.61 s
  while the stylesheet finished at 2.95 s and `app.js` at 5.4 s (a script after the stylesheet waits for it). The picture
  itself still follows Angelcam's own start (playlist, first segment): about 0.5–1.5 s after the iframe's load.
- **The font is served with the app** (`fonts/pirata-one-latin.woff2`, the latin subset of Pirata One, SIL Open Font
  License in `fonts/OFL.txt`), preloaded, `font-display: swap`: the `@import` of Google's stylesheet — a request to another
  site before the first paint — is gone.
- **The map waits for a scroll.** On the glance page the map can be within a screen of the top; unless it is on the screen
  itself it starts on the first scroll (still a screen early), so a launch never fetches it.

## 24 Dec 2026: the Score card's graph waits for the camera

The Score card now shows the next three days' graph under the score and the best time (`#cardGraph`, `createDayGraph(…,
{ compact: true })` in `js/ui/daygraph.js`). Its box is 92 px from the first paint (`.sx-graph`, `COMPACT_H`), empty until it
is drawn, so drawing it moves nothing.
- **The first drawing waits for the camera's start**: its page loaded (Angelcam, YouTube) or its stream playing (Inlet), read
  from `#media[data-cam-state]`, then an idle moment; 4 s after the forecast at most, for a camera that doesn't start. In
  Safari the provider's player shares the page's main thread, and a drawing costs ~10–25 ms on a 4× slower CPU.
- Measured in the lab: the graph appears ~25 ms after the camera page's load (Dewey, Bethany, OC Downtown) and 0.05–0.7 s after
  Southside's first frame. First picture, production code → this change (medians, alternating runs): Dewey cold, CPU ×4
  1.77 → 1.80 s; WebKit 1.61 → 1.60 s; 4 Mbps 5.35 → 5.28 s; Southside, CPU ×4 1.03 → 1.06 s (12 runs each, spread ~0.1 s; its stream is asked for before the
  forecast arrives); iOS Simulator Safari, Dewey cold
  1.4–1.6 s → 1.3–1.6 s. Nothing below the camera moved after the first paint (Chrome and WebKit; data held back 5 s; a beach
  switch).

## 24 Dec 2026 (later): the Score card shows the six days instead of the graph

The card's three-day graph is gone. In its place, under the score and the best time, is the week's row of day tiles
(`#cardDays`, `createDayCards` in `js/ui/week.js`). That row used to be only in the Score sheet. Each tile shows the day,
its best score and its date. There are six of them: today and the next five, or tomorrow and the five after it once
today's skim hours are over. The forecast's waves currently reach the sixth day.
- **Layout:** the row is one grid of six (no scrolling), 56 px tall from the first paint, with six quiet tiles while the
  forecast loads. The Score sheet's row now uses the same six-across grid, so its sixth day isn't cut off. The card is
  218 px tall (214 px before the graph, 254 px with it).
- **Camera:** the tiles are drawn with the rest of the forecast, from the same `spotOutlook()` the sheet already used,
  so the graph's wait for the camera is gone too. First picture, pre-graph code → this change (medians, alternating
  runs):

  | Camera and condition | Pre-graph code | This change |
  |---|---|---|
  | Dewey, cold, CPU ×4 | 1.75 s | 1.76 s |
  | Southside, CPU ×4 | 1.12 s | 1.04 s |
  | Dewey, WebKit | 1.57 s | 1.56 s |

- **No layout jumps:** nothing below the camera moved after the first paint (Chrome and WebKit, data held back 5 s,
  beach switch). Chrome's layout-shift score is 0.0018 on both, all of it from the card header's existing text.
