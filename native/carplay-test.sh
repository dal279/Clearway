#!/bin/bash
# Clearway Truck GPS: get the CarPlay test ready on a Mac, in one go.
#   bash ~/Documents/clearway/native/carplay-test.sh
# Safe to run again: each step is skipped when it's already done. When it finishes, the app is running in the
# iPhone simulator; then open the CarPlay screen (Simulator menu: I/O > External Displays > CarPlay).
set -uo pipefail
cd "$(dirname "$0")"
step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31m%s\033[0m\n\n' "$*"; exit 1; }

step "1/7 Xcode"
[ -d /Applications/Xcode.app ] || fail "Xcode isn't installed yet. Install it from the App Store, open it once, then run this again."
if [ "$(xcode-select -p 2>/dev/null)" != "/Applications/Xcode.app/Contents/Developer" ]; then
  echo "Pointing the command-line tools at Xcode. This asks for your Mac's login password (nothing shows while you type)."
  sudo xcode-select -s /Applications/Xcode.app/Contents/Developer || fail "Couldn't switch to Xcode's tools."
fi
if ! xcodebuild -license check >/dev/null 2>&1; then
  echo "Accepting the Xcode license (your Mac's login password again, if asked)."
  sudo xcodebuild -license accept || fail "The Xcode license wasn't accepted."
fi
xcodebuild -checkFirstLaunchStatus >/dev/null 2>&1 || sudo xcodebuild -runFirstLaunch || fail "Xcode's first-launch setup didn't finish. Open Xcode once, then run this again."
xcodebuild -version | head -1

step "2/7 iPhone platform and simulator"
# this Xcode's own iOS SDK must be installed: a simulator left over from an older Xcode isn't enough
if ! xcodebuild -showsdks 2>/dev/null | grep -q "iphonesimulator"; then
  echo "Downloading the iPhone platform for this Xcode (several GB, one time only)…"
  xcodebuild -downloadPlatform iOS || fail "The iPhone platform download didn't finish. In Xcode: Settings > Components > iOS > Get, then run this again."
fi
xcodebuild -showsdks | grep "iphonesimulator" | tail -1
# an iPhone from the newest iOS simulator installed (the last "-- iOS x --" group in the list)
SIM=$(xcrun simctl list devices available | awk '/^-- iOS/{grp=$0; n=0; next} /^--/{grp=""; next} grp && /iPhone/ && !n {sub(/^ +/, ""); sub(/ \(.*/, ""); last=$0; n=1} END{print last}')
[ -n "$SIM" ] || fail "No iPhone simulator found. In Xcode: Window > Devices and Simulators > Simulators > +, then run this again."
echo "Using the $SIM simulator."

step "3/7 Node.js 24"
nodemajor() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if ! command -v node >/dev/null || [ "$(nodemajor)" -lt 24 ]; then
  command -v brew >/dev/null || fail "Homebrew is needed to install Node. Install it from https://brew.sh (copy the one command there into Terminal), then run this again."
  brew install node@24 || fail "Node 24 didn't install."
  export PATH="$(brew --prefix node@24)/bin:$PATH"
  echo "Tip: to keep Node 24 in new Terminal windows: echo 'export PATH=\"$(brew --prefix node@24)/bin:\$PATH\"' >> ~/.zshrc"
fi
echo "Node $(node -v)"

step "4/7 App packages"
npm install || fail "npm install failed (see above)."

step "5/7 iPhone project"
[ -d ios ] || npx cap add ios || fail "Couldn't create the iPhone project."

step "6/7 Copy the web app in and add the CarPlay code"
npm run sync || fail "Sync failed (see above)."

step "7/7 Build for the simulator and start the app"
rm -f build.log
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "platform=iOS Simulator,name=$SIM" -derivedDataPath build/dd build > build.log 2>&1
grep -E "error:" build.log | head -20
if ! grep -q "BUILD SUCCEEDED" build.log; then
  # Xcode prints the "platforms … empty" note on good builds too, so it only means something when the build failed
  grep -q "error:" build.log || ! grep -q "Supported platforms for the buildables in the current scheme is empty" build.log \
    || fail "Xcode is missing its iPhone platform. In Xcode: Settings > Components > iOS > Get (or run: xcodebuild -downloadPlatform iOS), then run this again."
  fail "The build failed. The full log is in native/build.log: send the error lines above to Claude."
fi
echo "Build succeeded."
APP=build/dd/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl boot "$SIM" 2>/dev/null || true
open -b com.apple.dt.Devices 2>/dev/null || open -a Simulator   # Xcode 27: Device Hub (no CarPlay screen); older Xcode: Simulator
xcrun simctl install booted "$APP" || fail "Couldn't install the app on the simulator."
xcrun simctl launch booted app.clearway.nav >/dev/null || fail "Couldn't start the app on the simulator."

printf '\n\033[1;32mReady.\033[0m Clearway is running on the %s simulator.\n' "$SIM"
cat <<'EOF'
Xcode 27 has no CarPlay screen for simulators: for CarPlay, run carplay-test-xcode26.sh instead (see native/README.md).
On older Xcode, test CarPlay:
  1. Click the Simulator window, then in the menu bar: I/O > External Displays > CarPlay.
  2. On the CarPlay window, tap the Clearway icon.
  3. On the iPhone simulator: plan a trip, then tap Simulate drive.
  4. Check: the route on the CarPlay map, the next turn with its arrow and distance, the arrival time,
     a warning popping up as an alert, and Stop on the CarPlay screen stopping the drive on the phone.
To open the project in Xcode (to change signing or run on your own iPhone): npx cap open ios
EOF
