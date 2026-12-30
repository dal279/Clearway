# Clearway Truck GPS on CarPlay and Android Auto

Car screens only run **native apps**, so this folder wraps the Clearway web app in a native iPhone/Android app
(Capacitor) and adds the car-screen parts:

| | iPhone + CarPlay | Android + Android Auto |
|---|---|---|
| Car screen | `car-ios/CarPlay.swift`: map (Apple Maps) with the truck route, next turn with arrow and distance, arrival estimate, warnings as CarPlay alerts, Stop button | `car-android/java/.../car/`: Car App Library navigation screen, route drawn on the car display, next turn with arrow, arrival estimate, warnings as alerts, Stop button |
| Link to the web app | `CarNav` plugin (`CarNav.swift`) | `CarNav` plugin (`CarNavPlugin.java`) |
| Screen-off GPS | `@capacitor-community/background-geolocation` + background location mode | same plugin (foreground service with a notification) |

The route, warnings, tolls and rerouting all stay in the web app (`js/`). Once a second, while you drive,
`js/carbridge.js` sends the car screen the next turn, the turn after, distance and time left, the road ahead,
the next warning and the speed limit. Stop on the car screen stops navigation on the phone.

## What you need

- **Node 24 or newer** (Capacitor 9 refuses older versions): `node -v`
- **iPhone/CarPlay:** a Mac with Xcode. A free Apple ID is enough for the simulator and your own phone.
- **Android Auto:** Android Studio (Mac, Windows or Linux) and an Android phone with the Android Auto app.

## Build it

```
cd native
npm install
npx cap add android        # and/or:
npx cap add ios            # Mac only
npm run sync               # copies the web app in, adds the car code, patches the projects, runs cap sync
```

`npm run sync` again after any change to the web app. `python3 setup.py` is safe to run repeatedly.

## Test CarPlay (no car needed)

**Xcode 27 note:** Xcode 27 replaced the Simulator app with Device Hub, which has no CarPlay screen for simulators.
To test CarPlay without an iPhone, use Xcode 26's Simulator. Download Xcode 26 (`Xcode_26.x_Apple_silicon.xip`) from
developer.apple.com/download into Downloads, then:

```
bash ~/Documents/clearway/native/carplay-test-xcode26.sh
```

It unpacks Xcode 26 next to Xcode 27 as `/Applications/Xcode-26.app` (Xcode 27 stays the default), downloads the
iOS 26 simulator, and builds the same app with Capacitor 8 in `native/build/x26` (Capacitor 9 needs Xcode 27; the
phone shell for Capacitor 8 is `car-ios8/AppDelegate.swift`). Build errors go to `native/build-x26.log`. With an
iPhone and a cable, Apple's way on Xcode 27 is the standalone *CarPlay Simulator* app from "Additional Tools for Xcode".

The script below builds the App Store version (Capacitor 9, Xcode 27) and starts it in Device Hub, without CarPlay.

**One command does all of the setup** (Xcode tools, the iPhone simulator, Node 24, the packages, the iPhone project, a
build, and starting the app in the simulator). Install Xcode from the App Store and open it once first, then:

```
bash ~/Documents/clearway/native/carplay-test.sh
```

It's safe to run again; each step is skipped when it's already done. If the build fails, the errors are in
`native/build.log`. When it says Ready, open the CarPlay screen (Simulator: I/O → External Displays → CarPlay).

By hand, the same steps:


1. `npm run ios` opens Xcode. Pick your team under *Signing & Capabilities* (your Apple ID works).
2. Run on an iPhone simulator.
3. In the Simulator menu: **I/O → External Displays → CarPlay**. Clearway's icon appears on the CarPlay screen.
4. On the phone simulator: plan a trip, tap **Simulate drive**. The CarPlay screen shows the route, turns and warnings.

Apple's standalone *CarPlay Simulator* app (in "Additional Tools for Xcode") can also test with a real iPhone over USB.

**In a real car:** CarPlay navigation apps need Apple's permission. Request the *CarPlay Navigation* entitlement at
developer.apple.com/contact/carplay (needs a paid Apple Developer account). Until Apple grants it, Clearway runs on
the iPhone itself but won't appear on the car's screen. The simulator works without it.

## Test Android Auto (no car needed)

1. `npm run android` opens Android Studio. Plug in your phone (Developer options → USB debugging on) and press Run.
2. Install the **Desktop Head Unit**: Android Studio → SDK Manager → SDK Tools → *Android Auto Desktop Head Unit Emulator*.
3. On the phone, open the Android Auto settings, tap **Version** 10 times to unlock developer settings, then in the
   ⋮ menu choose **Start head unit server**. In developer settings, also turn on **Unknown sources**.
4. On the computer: `adb forward tcp:5277 tcp:5277`, then run `desktop-head-unit` from
   `<Android SDK>/extras/google/auto/`. A car screen opens on your computer; pick Clearway.
5. Plan a trip on the phone and start driving (or Simulate drive).

**In a real car:** with *Unknown sources* on, your own build shows up in Android Auto. To publish on Google Play,
navigation apps go through Google's review for cars.

## Phone permissions it asks for

Location *While Using* and then *Always* (so warnings keep coming with the screen off or CarPlay showing), and on
Android a notification while navigating (required for background location).

## Status

Written and checked here: the setup script (tested on Capacitor 9's real iOS and Android templates; the patched
Xcode project parses and has both files in the target and the entitlements on both builds), the Java (syntax), the
web bridge (unit tests and a browser test with a fake native app). **Not compiled here**: no Xcode or Android SDK
in this workspace. Expect to fix small compile errors the first time; send them back and they'll get fixed.
