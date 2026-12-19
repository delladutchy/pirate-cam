#!/bin/bash
P=$1; u=$(cat $P/angel_url.txt); EXP=1797668657
log(){ echo "$(date -u +%FT%TZ) $*" >> $P/angel_expiry.log; }
log "start; token exp=$(date -u -d @$EXP +%FT%TZ)"
log "before: code=$(curl -sS -m 15 -o /dev/null -w '%{http_code}' "$u")"
while [ $(date +%s) -lt $((EXP-120)) ]; do sleep 300; log "still valid check: code=$(curl -sS -m 15 -o /dev/null -w '%{http_code}' "$u")"; done
while [ $(date +%s) -lt $((EXP+60)) ]; do sleep 10; done
log "after expiry+60s: code=$(curl -sS -m 15 -o /dev/null -w '%{http_code}' "$u")"
sleep 240
log "after expiry+5min: code=$(curl -sS -m 15 -o /dev/null -w '%{http_code}' "$u")"
log DONE
