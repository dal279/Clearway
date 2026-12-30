import Foundation
import CoreLocation
import Capacitor

/// What the car screen shows, as sent by the web app once a second (see js/carbridge.js carPayload).
struct NavStep {
    let text: String
    let man: String
    let road: String
    let distanceM: Double
}

struct NavState {
    var navigating = false
    var position: CLLocationCoordinate2D?
    var heading: Double?
    var step: NavStep?
    var next: NavStep?
    var remainingM: Double = 0
    var remainingS: Double = 0
    var destination = ""
    var route: [CLLocationCoordinate2D] = []
    var speedLimitMph: Int?
    var speedMph: Int?
    var alertText: String?
}

private func num(_ v: Any?) -> Double? { (v as? NSNumber)?.doubleValue }
/// A whole number from the web app, or nil when it is missing, not a number or out of range (Int(_:) would crash)
private func int(_ v: Any?) -> Int? { num(v).flatMap { $0.isFinite && abs($0) < 100_000 ? Int($0) : nil } }

private func step(_ v: Any?) -> NavStep? {
    guard let d = v as? [String: Any], let text = d["text"] as? String else { return nil }
    return NavStep(text: text, man: d["man"] as? String ?? "straight", road: d["road"] as? String ?? "", distanceM: num(d["distanceM"]) ?? 0)
}

/// Shared between the phone (plugin) and the car screen (CarPlay scene). Changes are posted on the main queue.
final class CarNavStore {
    static let shared = CarNavStore()
    static let changed = Notification.Name("ClearwayCarNavChanged")
    static let alertRaised = Notification.Name("ClearwayCarNavAlert")

    private(set) var state = NavState()
    var onStopFromCar: (() -> Void)?

    func apply(_ d: [String: Any]) {
        var s = NavState()
        s.navigating = d["navigating"] as? Bool ?? false
        if let p = d["position"] as? [Any], p.count == 2, let lat = num(p[0]), let lng = num(p[1]) {
            s.position = CLLocationCoordinate2D(latitude: lat, longitude: lng)
        }
        s.heading = num(d["heading"])
        s.step = step(d["step"])
        s.next = step(d["next"])
        s.remainingM = num(d["remainingM"]) ?? 0
        s.remainingS = num(d["remainingS"]) ?? 0
        s.destination = d["destination"] as? String ?? ""
        s.route = (d["route"] as? [Any] ?? []).compactMap { pt in
            guard let a = pt as? [Any], a.count == 2, let lat = num(a[0]), let lng = num(a[1]) else { return nil }
            return CLLocationCoordinate2D(latitude: lat, longitude: lng)
        }
        s.speedLimitMph = int(d["speedLimitMph"])
        s.speedMph = int(d["speedMph"])
        s.alertText = (d["alert"] as? [String: Any])?["text"] as? String
        DispatchQueue.main.async {
            self.state = s
            NotificationCenter.default.post(name: CarNavStore.changed, object: nil)
        }
    }

    func alert(_ d: [String: Any]) {
        DispatchQueue.main.async { NotificationCenter.default.post(name: CarNavStore.alertRaised, object: nil, userInfo: d) }
    }

    func stopFromCar() { onStopFromCar?() }
}

/// The web app talks to the car screen through this plugin: CarNav.update(payload), CarNav.alert(alert),
/// and listens for "stopNavigation" when the driver presses Stop on the car screen.
@objc(CarNavPlugin)
public class CarNavPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CarNavPlugin"
    public let jsName = "CarNav"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "alert", returnType: CAPPluginReturnPromise)
    ]

    public override func load() {
        CarNavStore.shared.onStopFromCar = { [weak self] in
            self?.notifyListeners("stopNavigation", data: [:])
        }
    }

    @objc func update(_ call: CAPPluginCall) {
        CarNavStore.shared.apply(call.options as? [String: Any] ?? [:])
        call.resolve()
    }

    @objc func alert(_ call: CAPPluginCall) {
        CarNavStore.shared.alert(call.options as? [String: Any] ?? [:])
        call.resolve()
    }
}
