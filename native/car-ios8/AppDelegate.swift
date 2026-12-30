import UIKit
import Capacitor

// Clearway's app shell for Capacitor 8, used only by the Xcode 26 test build (carplay-test-xcode26.sh), because
// Xcode 26 can't build Capacitor 9. It replaces Capacitor 8's AppDelegate.swift and its storyboard:
//  - the phone screen is Capacitor's web view (with the CarNav plugin registered), made in code;
//  - when CarPlay connects, iOS asks for a scene with the car role and gets CarPlaySceneDelegate.
// The App Store build uses car-ios/ with Capacitor 9 instead.

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        true
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        if connectingSceneSession.role == .carTemplateApplication {
            let car = UISceneConfiguration(name: "CarPlay", sessionRole: connectingSceneSession.role)
            car.delegateClass = CarPlaySceneDelegate.self
            return car
        }
        let phone = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        phone.delegateClass = PhoneSceneDelegate.self
        return phone
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }
}

/// The phone's window: Capacitor's web view running the Clearway web app.
class PhoneSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = ClearwayBridgeViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}

/// Capacitor's web view controller, with the CarNav plugin registered so the web app can drive the CarPlay screen.
class ClearwayBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(CarNavPlugin())
    }
}
