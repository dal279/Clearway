#!/bin/bash
# Clearway Truck GPS: test the CarPlay screen with Xcode 26's Simulator (no iPhone needed).
#   bash ~/Documents/clearway/native/carplay-test-xcode26.sh
#
# Why Xcode 26: Xcode 27 replaced the Simulator app with Device Hub, which has no CarPlay screen for simulators.
# Xcode 26 still has it. Xcode 26 sits next to Xcode 27 as /Applications/Xcode-26.app; Xcode 27 stays the default.
# Capacitor 9 needs Xcode 27, so this test builds the same app with Capacitor 8, in native/build/x26 (your normal
# native/ios project isn't touched). Background location is left out of this test build; the simulator doesn't need it.
# Safe to run again: each step is skipped when it's already done.
set -uo pipefail
cd "$(dirname "$0")"
NATIVE=$(pwd)
REPO=$(cd .. && pwd)
WORK="$NATIVE/build/x26"
X26=/Applications/Xcode-26.app
CAP8=8.7.2
step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31m%s\033[0m\n\n' "$*"; exit 1; }

step "1/7 Xcode 26"
if [ ! -d "$X26" ]; then
  XIP=$(ls -t "$HOME"/Downloads/Xcode_26*.xip 2>/dev/null | head -1)
  [ -n "$XIP" ] || fail "Xcode 26 isn't downloaded yet (looked for Xcode_26….xip in Downloads)."
  echo "Unpacking $(basename "$XIP"). This takes 10–20 minutes and shows little progress; leave Terminal open."
  TMP="$HOME/Downloads/xcode26-unpack"
  rm -rf "$TMP" && mkdir -p "$TMP" && (cd "$TMP" && xip --expand "$XIP") || fail "Unpacking failed. Is there enough free disk space (about 15 GB)?"
  APPX=$(ls -d "$TMP"/Xcode*.app | head -1)
  [ -n "$APPX" ] || fail "The unpacked Xcode wasn't found in $TMP."
  mv "$APPX" "$X26" || sudo mv "$APPX" "$X26" || fail "Couldn't move Xcode 26 into Applications."
  rm -rf "$TMP"
  echo "Installed as $X26. You can delete $(basename "$XIP") from Downloads now."
fi
export DEVELOPER_DIR="$X26/Contents/Developer"     # only for this script; Xcode 27 stays the Mac's default
if ! xcodebuild -license check >/dev/null 2>&1; then
  echo "Xcode 26 has its own license. Read it, then type: agree   (your Mac's login password first, if asked)"
  sudo env DEVELOPER_DIR="$DEVELOPER_DIR" xcodebuild -license || fail "The Xcode 26 license wasn't accepted."
fi
xcodebuild -checkFirstLaunchStatus >/dev/null 2>&1 || sudo env DEVELOPER_DIR="$DEVELOPER_DIR" xcodebuild -runFirstLaunch \
  || fail "Xcode 26's first-launch setup didn't finish."
xcodebuild -version | head -1

step "2/7 iOS 26 simulator"
# Xcode comes with the iOS SDK but not the simulator itself (the "runtime"), which is a separate download
has26() { xcrun simctl list runtimes available 2>/dev/null | grep -q '^iOS 26'; }
if ! has26; then
  echo "Downloading the iOS 26 simulator for Xcode 26 (several GB, one time only)…"
  xcodebuild -downloadPlatform iOS || fail "The iOS 26 simulator download didn't finish. Run this again to retry."
  has26 || { xcrun simctl list runtimes; fail "The iOS 26 simulator still isn't listed (runtimes above). Send Claude this output."; }
fi
xcrun simctl list runtimes available | grep '^iOS 26' | tail -1
# an iPhone running iOS 26 (Xcode 26's simulator can't show newer iOS versions)
UDID=$(xcrun simctl list devices available | awk '/^-- iOS 26/{g=1; next} /^--/{g=0} g && /iPhone/ {match($0, /\([0-9A-F-]{36}\)/); print substr($0, RSTART+1, 36); exit}')
if [ -z "$UDID" ]; then
  RT=$(xcrun simctl list runtimes available | awk '/^iOS 26/ {print $NF}' | tail -1)
  TYPES=$(xcrun simctl list devicetypes | awk -F'[()]' '/^iPhone/ {print $2}')
  TYPE=$(echo "$TYPES" | grep -x 'com.apple.CoreSimulator.SimDeviceType.iPhone-17' || echo "$TYPES" | tail -1)
  [ -n "$RT" ] && [ -n "$TYPE" ] || fail "No iOS 26 simulator found. Run this again; if it keeps failing, send Claude the output above."
  UDID=$(xcrun simctl create "Clearway iPhone (iOS 26)" "$TYPE" "$RT") || fail "Couldn't create an iOS 26 iPhone simulator."
fi
NAME=$(xcrun simctl list devices | grep "$UDID" | sed -E 's/^ +//; s/ \(.*//')
echo "Using the $NAME simulator (iOS 26)."

step "3/7 Node.js 24"
nodemajor() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if ! command -v node >/dev/null || [ "$(nodemajor)" -lt 24 ]; then
  command -v brew >/dev/null || fail "Homebrew is needed to install Node. Install it from https://brew.sh, then run this again."
  brew install node@24 || fail "Node 24 didn't install."
  export PATH="$(brew --prefix node@24)/bin:$PATH"
fi
echo "Node $(node -v)"

step "4/7 Capacitor 8 test project in native/build/x26"
mkdir -p "$WORK"
cp setup.py capacitor.config.json "$WORK/"
cat > "$WORK/package.json" <<EOF
{
  "name": "clearway-native-x26",
  "private": true,
  "description": "Clearway CarPlay test build for Xcode 26 (Capacitor 8). Made by carplay-test-xcode26.sh; don't edit.",
  "dependencies": { "@capacitor/core": "$CAP8", "@capacitor/ios": "$CAP8" },
  "devDependencies": { "@capacitor/cli": "$CAP8" }
}
EOF
cd "$WORK"
npm install || fail "npm install failed (see above)."

step "5/7 iPhone project"
[ -d ios ] || npx cap add ios || fail "Couldn't create the iPhone project."

step "6/7 Copy the web app in and add the CarPlay code"
CLEARWAY_APP="$REPO" CLEARWAY_NATIVE="$NATIVE" python3 setup.py || fail "Setup failed (see above)."
npx cap sync ios || fail "Sync failed (see above)."

step "7/7 Build for the simulator and start the app"
LOG="$NATIVE/build-x26.log"
rm -f "$LOG"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath "$WORK/dd" build > "$LOG" 2>&1
grep -E "error:" "$LOG" | head -20
grep -q "BUILD SUCCEEDED" "$LOG" || fail "The build failed. The full log is in native/build-x26.log: send the error lines above to Claude."
echo "Build succeeded."
APP="$WORK/dd/Build/Products/Debug-iphonesimulator/App.app"
xcrun simctl boot "$UDID" 2>/dev/null || true
open -a "$X26/Contents/Developer/Applications/Simulator.app" --args -CurrentDeviceUDID "$UDID"
xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1 || true
xcrun simctl install "$UDID" "$APP" || fail "Couldn't install the app on the simulator."
xcrun simctl launch "$UDID" app.clearway.nav >/dev/null || fail "Couldn't start the app on the simulator."

printf '\n\033[1;32mReady.\033[0m Clearway is running on the %s simulator (Xcode 26).\n' "$NAME"
cat <<'EOF'
Now test CarPlay:
  1. Click the Simulator window, then in the menu bar: I/O > External Displays > CarPlay.
  2. On the CarPlay window, tap the Clearway icon.
  3. On the iPhone simulator: plan a trip, then tap Simulate drive.
  4. Check: the route on the CarPlay map, the next turn with its arrow and distance, the arrival time,
     a warning popping up as an alert, and Stop on the CarPlay screen stopping the drive on the phone.
EOF
