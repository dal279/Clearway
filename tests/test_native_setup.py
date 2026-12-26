import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "native"))
import setup as s  # noqa: E402

MANIFEST = """<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="@string/app_name">
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>
    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
"""
GRADLE = "android {\n}\n\ndependencies {\n    implementation project(':capacitor-android')\n}\n"
PBX = """\t\tAAAAAAAAAAAAAAAAAAAAAAA1 /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = AAAAAAAAAAAAAAAAAAAAAAA2 /* AppDelegate.swift */; };
\t\tAAAAAAAAAAAAAAAAAAAAAAA2 /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };
\t\t\tchildren = (
\t\t\t\tAAAAAAAAAAAAAAAAAAAAAAA2 /* AppDelegate.swift */,
\t\t\t);
\t\t\tfiles = (
\t\t\t\tAAAAAAAAAAAAAAAAAAAAAAA1 /* AppDelegate.swift in Sources */,
\t\t\t);
\t\t\t\tINFOPLIST_FILE = App/Info.plist;
\t\t\t\tINFOPLIST_FILE = App/Info.plist;
"""


class NativeSetupTest(unittest.TestCase):
    def test_manifest_declares_a_navigation_car_app_once(self):
        m = s.patch_manifest(MANIFEST)
        self.assertIn('<category android:name="androidx.car.app.category.NAVIGATION" />', m)
        self.assertIn('android:resource="@xml/automotive_app_desc"', m)
        for p in ("androidx.car.app.NAVIGATION_TEMPLATES", "androidx.car.app.ACCESS_SURFACE", "android.permission.ACCESS_FINE_LOCATION"):
            self.assertEqual(m.count(f'"{p}"'), 1)
        self.assertLess(m.index("ClearwayCarAppService"), m.index("</application>"))
        self.assertEqual(s.patch_manifest(m), m)                     # running again changes nothing

    def test_gradle_gets_the_car_app_library_once(self):
        g = s.patch_gradle(GRADLE)
        self.assertIn('dependencies {\n    implementation "androidx.car.app:app:1.7.0"\n', g)
        self.assertEqual(s.patch_gradle(g), g)

    def test_info_plist_carplay_scene_and_background_location(self):
        d = s.patch_plist({"UIApplicationSceneManifest": {"UIApplicationSupportsMultipleScenes": False}})
        self.assertEqual(d["UIApplicationSceneManifest"]["UISceneConfigurations"]["CPTemplateApplicationSceneSessionRoleApplication"][0]["UISceneDelegateClassName"],
                         "$(PRODUCT_MODULE_NAME).CarPlaySceneDelegate")
        self.assertIn("location", d["UIBackgroundModes"])
        self.assertIn("NSLocationAlwaysAndWhenInUseUsageDescription", d)
        self.assertEqual(s.patch_plist(dict(d))["UIBackgroundModes"].count("location"), 1)

    def test_xcode_project_gets_the_files_and_entitlements(self):
        p = s.patch_pbxproj(PBX)
        for name in ("CarNav.swift", "CarPlay.swift"):
            self.assertEqual(p.count(f"/* {name} in Sources */"), 2)   # build file + entry in the Sources phase
            self.assertEqual(p.count(f"/* {name} */,"), 1)            # in the App group
        self.assertIn("path = App.entitlements;", p)
        self.assertNotIn("App.entitlements in Sources", p)
        self.assertEqual(p.count("CODE_SIGN_ENTITLEMENTS = App/App.entitlements;"), 2)
        self.assertEqual(s.patch_pbxproj(p), p)
        with self.assertRaises(SystemExit):
            s.patch_pbxproj("no app delegate here")


if __name__ == "__main__":
    unittest.main()
