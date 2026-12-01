#!/bin/sh
# Pirate View — scheduled evaluation reports (runs on your Mac; nothing here is deployed).
#
# Each run: incremental checksum-verified copy of the R2 archive → re-hash check → evaluation reports for
# 7, 14, 30, 60 and 90 days (windows longer than the archive are written and marked "incomplete").
# Reports: $ARCHIVE_DIR/reports/eval-<N>d.md (+ .json). They are evidence only: nothing changes production.
#
# One-time setup (free; needs you):
#   1. Cloudflare → R2 → Manage API tokens → Create token: "Object Read only", bucket pirate-view-archive.
#   2. Store it in the macOS Keychain (typed, never saved in a file):
#        security add-generic-password -a "$USER" -s pirate-view-r2-account -w        (account id)
#        security add-generic-password -a "$USER" -s pirate-view-r2-key-id -w         (access key id)
#        security add-generic-password -a "$USER" -s pirate-view-r2-secret -w         (secret access key)
#   3. pip3 install -r archive/analysis/requirements.txt
#   4. Weekly schedule (Mondays 7:10 AM):  sh archive/tools/report.sh --install
#      Remove it:                           sh archive/tools/report.sh --uninstall
set -eu
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
ARCHIVE_DIR="${ARCHIVE_DIR:-$HOME/PirateViewArchive}"
LABEL=com.pirateview.evaluate
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ "${1:-}" = "--install" ]; then
  mkdir -p "$HOME/Library/LaunchAgents" "$ARCHIVE_DIR"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$REPO/archive/tools/report.sh</string></array>
  <key>StartCalendarInterval</key><dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>7</integer><key>Minute</key><integer>10</integer></dict>
  <key>StandardOutPath</key><string>$ARCHIVE_DIR/reports/last-run.log</string>
  <key>StandardErrorPath</key><string>$ARCHIVE_DIR/reports/last-run.log</string>
</dict></plist>
EOF
  mkdir -p "$ARCHIVE_DIR/reports"
  launchctl unload "$PLIST" 2>/dev/null || true
  launchctl load "$PLIST"
  echo "Installed: weekly on Mondays 7:10 AM → $ARCHIVE_DIR/reports"
  exit 0
fi
if [ "${1:-}" = "--uninstall" ]; then
  launchctl unload "$PLIST" 2>/dev/null || true
  mv "$PLIST" "$HOME/.Trash/" 2>/dev/null || true
  echo "Removed the weekly schedule."
  exit 0
fi

key() { security find-generic-password -a "$USER" -s "$1" -w 2>/dev/null || true; }
R2_ACCOUNT_ID="$(key pirate-view-r2-account)"; R2_ACCESS_KEY_ID="$(key pirate-view-r2-key-id)"; R2_SECRET_ACCESS_KEY="$(key pirate-view-r2-secret)"
export R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY
mkdir -p "$ARCHIVE_DIR/reports"
echo "== $(date -u +%Y-%m-%dT%H:%MZ) Pirate View evaluation"
if [ -n "$R2_SECRET_ACCESS_KEY" ]; then
  python3 "$REPO/archive/analysis/pv_archive.py" sync "$ARCHIVE_DIR"
  python3 "$REPO/archive/analysis/pv_archive.py" check "$ARCHIVE_DIR"
else
  echo "No read-only R2 token in the Keychain: evaluating the local copy as it is (see the setup notes in this file)."
fi
node "$REPO/archive/tools/evaluate.mjs" "$ARCHIVE_DIR" --out "$ARCHIVE_DIR/reports" --days 7,14,30,60,90
