#!/bin/bash
# Clearway: collect why the test app closes in the iOS 26 simulator, into native/sim-diagnose.txt for Claude.
#   bash ~/Documents/clearway/native/sim-diagnose.sh
cd "$(dirname "$0")"
OUT=sim-diagnose.txt
export DEVELOPER_DIR=/Applications/Xcode-26.app/Contents/Developer
UDID=$(xcrun simctl list devices booted | awk '/^-- iOS 26/{g=1; next} /^--/{g=0} g {match($0, /\([0-9A-F-]{36}\)/); if (RSTART) {print substr($0, RSTART+1, 36); exit}}')
[ -n "$UDID" ] || { echo "No iOS 26 simulator is running. Run carplay-test-xcode26.sh first."; exit 1; }
{
  echo "== device $UDID"
  xcrun simctl listapps "$UDID" 2>/dev/null | grep -A3 '"app.clearway.nav"' | head -8
  echo "== launch (15 seconds of the app's own output)"
  xcrun simctl terminate "$UDID" app.clearway.nav 2>/dev/null
  xcrun simctl launch --console-pty "$UDID" app.clearway.nav 2>&1 &
  PID=$!; sleep 15; kill $PID 2>/dev/null
  echo "== system log about the app (last 2 minutes)"
  xcrun simctl spawn "$UDID" log show --last 2m --style compact \
    --predicate 'process == "App" OR eventMessage CONTAINS[c] "clearway" OR eventMessage CONTAINS "App.app"' 2>&1 | tail -150
  echo "== crash reports"
  ls -t ~/Library/Logs/DiagnosticReports/App-* 2>/dev/null | head -3
  f=$(ls -t ~/Library/Logs/DiagnosticReports/App-* 2>/dev/null | head -1); [ -n "$f" ] && head -120 "$f"
} > "$OUT" 2>&1
echo "Saved native/$OUT ($(wc -l < "$OUT") lines). Tell Claude it's ready."
