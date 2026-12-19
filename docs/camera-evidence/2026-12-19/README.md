# Camera reliability test evidence — 19 Dec 2026

Raw output of the runs summarised in `docs/CAMERAS.md`. Machine: Windows 11 laptop, headless Microsoft Edge driven
by Playwright (`tests/browser`). **Simulated browser testing, not physical devices.** `*-main` = the code before the
change (`main` at f898c67); `*-new` = the change (identical to the committed code except one comment).

At the time of these runs the fake stream advertised a fixed 8.27 s per segment (three SCAM098 segments
fetched 19 Dec 06:25 UTC); the harness now reads each segment's real duration.

| File | What | Valid? |
|---|---|---|
| `run-new.txt` / `run-main.txt` (+ `.json` per-second timelines) | all scenarios, one pass each | yes, **except**: `visibility` and `longhide` times include a 20 s observation window (superseded below); `soak` counted a cycle as missed when the panel was up (superseded); `freezepage` is not meaningful in headless Edge |
| `rerun-new.txt` / `rerun-main.txt` | `visibility`, corrected timing | yes |
| `final-longhide-*.txt` | `longhide` (10 min hidden), corrected, each version on its own server | yes |
| `final-soak-*.txt` | 20-cycle outage soak, corrected, own servers | yes |
| `run-main-extra.txt` | `blip` on old code (valid); `longhide` (run concurrently with another test — discarded) | partly |
| `baseline-scenarios.txt` | first scenario pass, new then old code | yes (superseded by `run-*`) |
| `real-new.txt` / `real-main.txt` | whole app against the real public feeds (`realfeeds.mjs`) | yes |
| `probe/deldot.log` (+ `watch.sh`) | DelDOT playlists polled every ~4 s for 10 min: session expiry (403/404), segments in window, still live edge | yes |
| `probe/angel_expiry.log` (+ `expiry.sh`) | one Angelcam stream token polled until 5 min after it expired: 200 → 301 (renewal offered) → 401 | yes; the token itself is not kept |
