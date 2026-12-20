# Cross-browser and black-screen evidence — 19 Dec 2026 (second round)

Windows 11 laptop, Playwright (`tests/browser`) driving headless Microsoft Edge 159 and Playwright's Firefox 162 and
WebKit 27.2. **Simulated browser testing; no phone or tablet was used.** Device profiles (`PROFILE`) change the
screen, user agent and media APIs the page sees, not the media engine — see `tests/browser/README.md`.

Final code = `final-hashes.txt` (sha-256 prefixes of `camera.js`, `camsupervisor.js`, `app.css`), identical to the
committed code. The PC went into Modern Standby from 14:57 to 22:10 (Windows Kernel-Power events 506/507) during the
`last-*` runs: `last-edge.txt` (visibility) and `last-ff-soak.txt` spanned that real sleep and still recovered; their
`secs` include it. One `last-flash-mms.txt` offline measurement (20 s black) fell across the wake; two reruns on the
same code showed 0 s black (reported in the doc, not kept as files).

| File | What | Code |
|---|---|---|
| `compat.txt` | per browser / profile: media APIs, playback path, first picture, 30 s outage → panel → recovery | final |
| `screenshots/` | live, "Waiting for the camera…" (frozen picture), held picture while reconnecting — desktop and Pixel 7 screen | before the review fixes (same look) |
| `flash-before.json` | black-screen time per reconnect, first measurement | previous commit (703f7cf) |
| `flash-prev.txt` / `flash-new.txt` | the same, old and new code side by side, with the honesty checks | previous commit / before the review fixes |
| `last-flash*.txt` (+ `.json`) | the same on the final code: Edge, native HLS (`nomse`), ManagedMediaSource (`mms`), Firefox | final |
| `last-edge.txt` (+ `.json`) | all fault scenarios, Edge | final |
| `last-ff-soak.txt` | 20-cycle outage soak, Firefox | final |
| `final-edge.txt`, `final-firefox.txt`, `final-real.txt` | full scenario suites (incl. Edge soak) and the real public feeds | before the review fixes |
| `post-*.txt` | re-checks after the first review fixes | intermediate (superseded by `last-*`) |
| `xb-*.txt` | first fault suite on Firefox, native HLS, ManagedMediaSource | the first round's code, partly with the stall change (edited during the run) |
| `angelcam-reload.txt` (+ `.mjs`, a one-off script with this machine's paths) | screenshot brightness every ~250 ms after Angelcam reloads following a 6 s network cut | first round's code |

Honesty checks in `flash.mjs`: `heldWhilePlaying` (a held picture up while the camera says playing) and
`heldUndimmed` must be 0; `longestFrozenShownAsLiveS` is the longest a picture stood still while shown as live
(not greyed).
