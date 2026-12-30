#!/usr/bin/env python3
"""Turn the Capacitor projects into Clearway Truck GPS with CarPlay and Android Auto.

Run from native/ after `npx cap add ios` / `npx cap add android` (see README.md). Safe to run again:
every step checks whether it's already done.

  python3 setup.py            # web files + whichever platforms exist
  python3 setup.py --web      # only copy the web app into www/ (then: npx cap sync)
"""
import argparse, os, plistlib, re, secrets, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.environ.get("CLEARWAY_APP") or os.path.dirname(HERE)   # the web app (index.html, js/, …)
SRC = os.environ.get("CLEARWAY_NATIVE") or HERE                # car-ios/, car-ios8/, car-android/
PKG = "app.clearway.nav"
WEB = ["index.html", "styles.css", "manifest.webmanifest", "sw.js", "js", "icons", "vendor", "data"]


def log(*a):
    print("  ", *a)


# ---------- web app → www/ ----------
def copy_web(www=os.path.join(HERE, "www")):
    if os.path.isdir(www):
        shutil.rmtree(www)
    os.makedirs(www)
    for name in WEB:
        src = os.path.join(APP, name)
        if not os.path.exists(src):
            continue
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(www, name), ignore=shutil.ignore_patterns("raw", "*.pbf"))
        else:
            shutil.copy(src, www)
    log("web app copied to www/")


# ---------- Android ----------
CAR_SERVICE = f'''
        <!-- Android Auto (Clearway) -->
        <service
            android:name=".car.ClearwayCarAppService"
            android:exported="true">
            <intent-filter>
                <action android:name="androidx.car.app.CarAppService" />
                <category android:name="androidx.car.app.category.NAVIGATION" />
            </intent-filter>
        </service>
        <meta-data
            android:name="com.google.android.gms.car.application"
            android:resource="@xml/automotive_app_desc" />
        <meta-data
            android:name="androidx.car.app.minCarApiLevel"
            android:value="1" />
'''
PERMISSIONS = ["androidx.car.app.NAVIGATION_TEMPLATES", "androidx.car.app.ACCESS_SURFACE",
               "android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION",
               "android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_LOCATION",
               "android.permission.POST_NOTIFICATIONS", "android.permission.WAKE_LOCK"]
CAR_LIB = 'implementation "androidx.car.app:app:1.7.0"'


def patch_manifest(text):
    if "ClearwayCarAppService" not in text:
        text = text.replace("    </application>", CAR_SERVICE + "    </application>", 1)
    for p in PERMISSIONS:
        line = f'    <uses-permission android:name="{p}" />'
        if f'"{p}"' not in text:
            text = text.replace("</manifest>", line + "\n</manifest>", 1)
    return text


def patch_gradle(text):
    if CAR_LIB in text:
        return text
    return re.sub(r"(\ndependencies \{\n)", r"\1    " + CAR_LIB.replace("\\", "\\\\") + "\n", text, count=1)


def setup_android(root):
    main = os.path.join(root, "app", "src", "main")
    java = os.path.join(main, "java", *PKG.split("."))
    if not os.path.isdir(java):
        sys.exit(f"{java} not found. Is appId in capacitor.config.json still {PKG}? Run `npx cap add android` first.")
    src = os.path.join(SRC, "car-android")
    shutil.copytree(os.path.join(src, "java", *PKG.split(".")), java, dirs_exist_ok=True)
    shutil.copytree(os.path.join(src, "res"), os.path.join(main, "res"), dirs_exist_ok=True)
    for path, fn in ((os.path.join(main, "AndroidManifest.xml"), patch_manifest), (os.path.join(root, "app", "build.gradle"), patch_gradle)):
        old = open(path).read()
        new = fn(old)
        if new != old:
            open(path, "w").write(new)
    log("Android: car app service, plugin, icons, manifest and Car App Library added")


# ---------- iOS ----------
SWIFT_NEW = ["CarNav.swift", "CarPlay.swift"]            # added to the Xcode target
SWIFT_REPLACE = ["AppDelegate.swift", "CapacitorView.swift"]   # Capacitor's own files, replaced by Clearway's versions


def capacitor_major(root):
    """Major version of the installed @capacitor/ios (9 for the App Store build, 8 for the Xcode 26 test build)."""
    import json
    try:
        with open(os.path.join(os.path.dirname(root), "node_modules", "@capacitor", "ios", "package.json")) as f:
            return int(json.load(f)["version"].split(".")[0])
    except (OSError, ValueError, KeyError):
        return 9


def patch_plist_cap8(d):
    """Capacitor 8's storyboard is replaced by PhoneSceneDelegate (car-ios8/AppDelegate.swift), which makes the web view in code."""
    d.pop("UIMainStoryboardFile", None)
    conf = d.setdefault("UIApplicationSceneManifest", {}).setdefault("UISceneConfigurations", {})
    conf["UIWindowSceneSessionRoleApplication"] = [{
        "UISceneConfigurationName": "Default Configuration",
        "UISceneDelegateClassName": "$(PRODUCT_MODULE_NAME).PhoneSceneDelegate",
    }]
    return d


def patch_plist(d):
    d["CFBundleDisplayName"] = "Clearway"                          # the label under the home-screen icon; the App Store name is "Clearway Truck GPS"
    d.setdefault("NSLocationWhenInUseUsageDescription", "Clearway Truck GPS uses your location for turn-by-turn truck directions and low-bridge warnings.")
    d.setdefault("NSLocationAlwaysAndWhenInUseUsageDescription", "Clearway Truck GPS keeps guiding you and warning about low bridges while the screen is off or CarPlay is showing.")
    modes = d.setdefault("UIBackgroundModes", [])
    for m in ("location", "audio"):
        if m not in modes:
            modes.append(m)
    scenes = d.setdefault("UIApplicationSceneManifest", {})
    scenes["UIApplicationSupportsMultipleScenes"] = True
    conf = scenes.setdefault("UISceneConfigurations", {})
    conf["CPTemplateApplicationSceneSessionRoleApplication"] = [{
        "UISceneConfigurationName": "CarPlay",
        "UISceneDelegateClassName": "$(PRODUCT_MODULE_NAME).CarPlaySceneDelegate",
    }]
    return d


def _id(text):
    while True:
        i = secrets.token_hex(12).upper()
        if i not in text:
            return i


def patch_pbxproj(text, files=SWIFT_NEW, entitlements="App.entitlements"):
    """Add Swift files to the App target and point code signing at the entitlements file.
    Anchors on AppDelegate.swift, which every Capacitor iOS project has."""
    ref = re.search(r"(\w{24}) /\* AppDelegate\.swift \*/ = \{isa = PBXFileReference;[^\n]*\n", text)
    bld = re.search(r"(\w{24}) /\* AppDelegate\.swift in Sources \*/ = \{isa = PBXBuildFile;[^\n]*\n", text)
    if not ref or not bld:
        raise SystemExit("Couldn't find AppDelegate.swift in the Xcode project; add the files by hand (see README).")
    ref_id, bld_id = ref.group(1), bld.group(1)
    for name in files + [entitlements]:
        if f"path = {name};" in text:
            continue
        fid = _id(text)
        kind = "text.plist.entitlements" if name.endswith(".entitlements") else "sourcecode.swift"
        text = text.replace(ref.group(0), ref.group(0) + f'\t\t{fid} /* {name} */ = {{isa = PBXFileReference; lastKnownFileType = {kind}; path = {name}; sourceTree = "<group>"; }};\n', 1)
        text = re.sub(rf"(\n(\s*){ref_id} /\* AppDelegate\.swift \*/,\n)", rf"\1\g<2>{fid} /* {name} */,\n", text, count=1)
        if kind == "sourcecode.swift":
            bid = _id(text)
            text = text.replace(bld.group(0), bld.group(0) + f"\t\t{bid} /* {name} in Sources */ = {{isa = PBXBuildFile; fileRef = {fid} /* {name} */; }};\n", 1)
            text = re.sub(rf"(\n(\s*){bld_id} /\* AppDelegate\.swift in Sources \*/,\n)", rf"\1\g<2>{bid} /* {name} in Sources */,\n", text, count=1)
    if "CODE_SIGN_ENTITLEMENTS" not in text:
        text = re.sub(r"^([ \t]*)INFOPLIST_FILE = App/Info\.plist;\n", rf"\g<0>\g<1>CODE_SIGN_ENTITLEMENTS = App/{entitlements};\n", text, flags=re.M)
    return text


def setup_ios(root):
    app = os.path.join(root, "App", "App")
    proj = os.path.join(root, "App", "App.xcodeproj", "project.pbxproj")
    if not os.path.isfile(proj):
        sys.exit(f"{proj} not found. Run `npx cap add ios` first (on a Mac).")
    src = os.path.join(SRC, "car-ios")
    cap8 = capacitor_major(root) < 9
    for name in SWIFT_NEW + ["App.entitlements"]:
        shutil.copy(os.path.join(src, name), app)
    if cap8:
        shutil.copy(os.path.join(SRC, "car-ios8", "AppDelegate.swift"), app)
        log("iOS: Capacitor 8 (Xcode 26 test build): app shell from car-ios8/")
    else:
        for name in SWIFT_REPLACE:
            shutil.copy(os.path.join(src, name), app)
    plist = os.path.join(app, "Info.plist")
    with open(plist, "rb") as f:
        d = plistlib.load(f)
    d = patch_plist(d)
    if cap8:
        d = patch_plist_cap8(d)
    with open(plist, "wb") as f:
        plistlib.dump(d, f)
    old = open(proj).read()
    new = patch_pbxproj(old)
    if new != old:
        open(proj, "w").write(new)
    log("iOS: CarPlay scene, plugin, entitlements, background location and Info.plist set up")


def main(argv=None):
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--web", action="store_true", help="only copy the web app into www/")
    o = a.parse_args(argv)
    print("Clearway Truck GPS native setup")
    copy_web()
    if o.web:
        return
    did = False
    if os.path.isdir(os.path.join(HERE, "android")):
        setup_android(os.path.join(HERE, "android")); did = True
    if os.path.isdir(os.path.join(HERE, "ios")):
        setup_ios(os.path.join(HERE, "ios")); did = True
    if not did:
        print("No ios/ or android/ yet. Run `npx cap add android` and/or `npx cap add ios`, then this again.")
    else:
        print("Done. Next: npx cap sync, then open the project (npx cap open android / npx cap open ios).")


if __name__ == "__main__":
    main()
