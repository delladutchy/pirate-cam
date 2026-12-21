#!/bin/bash
# Launches in the iOS Simulator's Safari (iOS WebKit and media stack; needs Xcode and a booted simulator).
# Safari is quit before every launch, so each one starts cold.
#   ./launch-sim.sh <runs> <cold|stale> <label=port> [<label=port> …]   reports: out/launch-<server LABEL>.jsonl
# cold: the app's stored copies cleared (first visit); stale: one full visit first, then its copies made 3 h old.
# env: SIM=<simulator udid> (default: the booted one), DUR=<ms recorded> (16000), SWITCH=1, HASH=<beach>
cd "$(dirname "$0")"
UDID=${SIM:-booted}
RUNS=$1; SCEN=$2; shift 2
DUR=${DUR:-16000}
for i in $(seq 1 "$RUNS"); do
  for v in "$@"; do
    label=${v%%=*}; port=${v##*=}
    if [ "$SCEN" = stale ]; then
      xcrun simctl terminate "$UDID" com.apple.mobilesafari >/dev/null 2>&1; sleep 1
      xcrun simctl openurl "$UDID" "http://localhost:$port/?probe=3000&run=prime"; sleep 14
      q="age=3"
    else q="clear=1"; fi
    xcrun simctl terminate "$UDID" com.apple.mobilesafari >/dev/null 2>&1; sleep 1.5
    xcrun simctl openurl "$UDID" "http://localhost:$port/?probe=$DUR&run=sim-$SCEN-$label-$i&$q${SWITCH:+&switch=1}${HASH:+#$HASH}"
    sleep $(( DUR / 1000 + ${EXTRA:-5} ))
    echo "$SCEN $label run $i done"
  done
done
xcrun simctl terminate "$UDID" com.apple.mobilesafari >/dev/null 2>&1
