# Camera browser tests

Browser tests for the camera players (`js/ui/camera.js`, `js/ui/camsupervisor.js`). They are **not** part of
`npm test`: they need a browser, take minutes to hours, and some need the real camera feeds. The unit tests of the
supervisor's logic are in `tests/camera.test.mjs` and do run with `npm test`. This folder is not deployed
(`tests` is in `.vercelignore`).

```sh
cd tests/browser
npm install                       # playwright-core only; it drives a browser that is already installed
node fetch-segments.mjs           # 3 real DelDOT segments into ./segs (not in git)
PORT=8787 node server.mjs         # in another terminal: the app + a simulated live stream with faults
node scenarios.mjs all --json out.json   # or one scenario: startup, outage, freeze, session, hang, …
node realfeeds.mjs 5              # the whole app against the real public feeds, 5 min per Inlet cam
node sleepwake.mjs                # a 20 min clock jump (simulated sleep) while a camera plays
node compat.mjs out/compat        # what this browser / profile offers, which playback path the page takes, screenshots
node flash.mjs                    # black-screen time and "old picture shown as live" time through each kind of reconnect
```

`BASE=http://localhost:<port>` points the scripts at a server; `ROOT=<checkout>` makes the server serve another
checkout (e.g. a `git worktree` of `main`, to compare old and new code). `BROWSER=edge` (default) |
`chrome` | `chromium` | `firefox` | `webkit` picks the browser (the last three are Playwright's builds:
`npx playwright-core install firefox webkit`). `PROFILE` emulates a device on top of it (see `browser.mjs`):
`android` (Pixel 7 screen, user agent, touch), `iphone` (iPhone 15 screen, user agent), `nomse` (no MediaSource,
as on iPhones before iOS 17.1, so the page takes the native-HLS path), `mms` (only Apple's ManagedMediaSource, as
on iPhones since iOS 17.1, stood in for by the browser's MediaSource).

## What it simulates

`server.mjs` serves a live HLS stream looping the three fetched segments in a sliding three-segment window, the way
DelDOT's Wowza server does, and `/ctl?mode=` switches faults on at runtime:
`down` (503), `hang` (never answers), `freeze` (playlist stops advancing), `session404` / `newsession` (expired
viewer session), `empty` (no segments), `slow&ms=`, `ok`. `/fake/log` lists the requests the stream received.

`scenarios.mjs` prints, per second, what a viewer would see — `play` (picture advancing), `frozen`, `FAIL` (the
failure panel) — and a JSON summary per scenario.

## Limits

These are simulated browser tests. A device profile changes what the page sees (screen, user agent, which media
APIs exist), not the media engine: `iphone`, `nomse` and `mms` still decode with the host browser, not Safari's
AVFoundation. Playwright's WebKit on Windows has neither MediaSource nor native HLS, so it cannot play these streams
at all and tells nothing about Safari's video. They are not tests on phones or with physical camera hardware. Headless
browsers do not reproduce real device sleep, iOS background suspension, Low Power Mode or the cellular network.
The `freezepage` scenario is not meaningful in headless Edge (a "frozen" page keeps running its timers).

## Launch tests

How the page starts: when each part appears, how long the main thread is blocked, how often the beach row and day cards are
rebuilt, whether anything visibly moves, and when the camera starts. See `docs/LAUNCH.md` for what they found.

```sh
ROOT=<checkout> PORT=8790 LABEL=main node launch-server.mjs   # a checkout, /api/* proxied to production, the probe injected
node launch.mjs chrome cold 5 main=http://localhost:8790 fix=http://localhost:8791   # NET=4g CPU=4: a slower phone
node launch.mjs webkit stale 5 main=http://localhost:8790                            # stale: a visit hours earlier
SWITCH=1 node launch.mjs chrome cold 2 main=http://localhost:8790                    # then click through cameras
./launch-sim.sh 5 cold main=8790 fix=8791        # iOS Simulator Safari (Xcode): the iPhone's WebKit and media stack
node launch-summary.mjs . out/launch-*.jsonl     # per run and medians
node launch-taps.mjs chrome http://localhost:8790   # does a tap survive the beach row being rebuilt mid-touch?
```

`launch-server.mjs` serves `ROOT` with the probe (`launch-probe.js`) injected before the app's scripts and posts every report
to `out/launch-<LABEL>.jsonl`. The probe only observes (and, with `switch=1`, clicks beach and angle buttons); `clear=1` and
`age=<hours>` set up a first visit or a returning one before the app reads its stored copies. One server per checkout:
different ports are different origins, so their stored copies never mix.

Limits: the simulator runs on the Mac's CPU and network, so it shows iPhone Safari's behaviour, not an iPhone's speed (Chrome's
`CPU=4` stands in for a slower phone). Safari tabs are not the Home Screen app: its launch screen, its separate storage, and iOS
restoring or reloading it after it has been in the background are not covered. Real touches are not either (the probe clicks).
