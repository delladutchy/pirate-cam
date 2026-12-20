#!/bin/bash
# Poll DelDOT master + chunklist every 4 s for N iterations; log sequence, discontinuity, segment count, durations, chunklist name, status codes.
OUT=$1; N=${2:-150}
declare -A FIRSTCH
for i in $(seq 1 $N); do
  for s in SCAM098 SCAM169; do
    base=https://video.deldot.gov/live/$s.stream
    t=$(date -u +%H:%M:%S)
    m=$(curl -sS -m 10 -w '\n%{http_code} %{time_total}' "$base/playlist.m3u8" 2>&1)
    mc=$(echo "$m" | tail -1); ch=$(echo "$m" | grep chunklist | head -1 | tr -d '\r')
    [ -z "${FIRSTCH[$s]}" ] && FIRSTCH[$s]=$ch
    c=$(curl -sS -m 10 -w '\n%{http_code} %{time_total}' "$base/$ch" 2>&1); cc=$(echo "$c" | tail -1)
    seq=$(echo "$c" | grep MEDIA-SEQUENCE | cut -d: -f2 | tr -d '\r'); dis=$(echo "$c" | grep DISCONTINUITY-SEQUENCE | cut -d: -f2 | tr -d '\r')
    td=$(echo "$c" | grep TARGETDURATION | cut -d: -f2 | tr -d '\r'); n=$(echo "$c" | grep -c '^#EXTINF')
    durs=$(echo "$c" | grep '^#EXTINF' | cut -d: -f2 | tr -d ',\r' | paste -sd' ')
    # does the FIRST chunklist URL we saw still work?
    oc=$(curl -sS -m 10 -o /dev/null -w '%{http_code}' "$base/${FIRSTCH[$s]}" 2>&1)
    echo "$t $s master=$mc ch=$ch chunk=$cc seq=$seq disc=$dis td=$td nseg=$n durs=[$durs] firstch=$oc" >> "$OUT"
  done
  sleep 4
done
echo DONE >> "$OUT"
