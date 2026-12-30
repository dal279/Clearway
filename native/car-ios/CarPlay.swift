import CarPlay
import MapKit

/// SF Symbols for Clearway's maneuver names (see js/guidance.js MANEUVERS)
enum Maneuvers {
    static func symbol(_ man: String) -> String {
        switch man {
        case "depart", "straight": return "arrow.up"
        case "arrive": return "flag.checkered"
        case "left": return "arrow.turn.up.left"
        case "right": return "arrow.turn.up.right"
        case "sharp-left": return "arrow.turn.down.left"
        case "sharp-right": return "arrow.turn.down.right"
        case "uturn": return "arrow.uturn.down"
        case "merge": return "arrow.merge"
        case "roundabout": return "arrow.triangle.turn.up.right.circle"
        case let m where m.hasSuffix("left"): return "arrow.up.left"
        case let m where m.hasSuffix("right"): return "arrow.up.right"
        default: return "arrow.up"
        }
    }

    static func image(_ man: String) -> UIImage? {
        UIImage(systemName: symbol(man)) ?? UIImage(systemName: "arrow.up")
    }
}

/// The map under the CarPlay buttons: Apple Maps with the truck route drawn on it, following the truck.
final class CarMapViewController: UIViewController, MKMapViewDelegate {
    private let map = MKMapView()
    private var line: MKPolyline?
    private let speed = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        map.frame = view.bounds
        map.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        map.delegate = self
        map.showsUserLocation = true
        map.pointOfInterestFilter = .excludingAll
        view.addSubview(map)

        speed.font = .systemFont(ofSize: 18, weight: .bold)
        speed.textColor = .white
        speed.backgroundColor = UIColor(white: 0.1, alpha: 0.85)
        speed.layer.cornerRadius = 8
        speed.layer.masksToBounds = true
        speed.textAlignment = .center
        speed.isHidden = true
        speed.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(speed)
        NSLayoutConstraint.activate([
            speed.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12),
            speed.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
            speed.heightAnchor.constraint(equalToConstant: 34),
            speed.widthAnchor.constraint(greaterThanOrEqualToConstant: 110)
        ])
    }

    func show(_ s: NavState) {
        loadViewIfNeeded()
        if let old = line { map.removeOverlay(old) }
        line = nil
        if s.route.count > 1 {
            var pts = s.route
            let l = MKPolyline(coordinates: &pts, count: pts.count)
            map.addOverlay(l)
            line = l
        }
        if let p = s.position {
            map.setCamera(MKMapCamera(lookingAtCenter: p, fromDistance: 1800, pitch: 0, heading: s.heading ?? 0), animated: true)
        }
        let parts = [s.speedLimitMph.map { "LIMIT \($0)" }, s.speedMph.map { "\($0) mph" }].compactMap { $0 }
        speed.text = "  " + parts.joined(separator: " · ") + "  "
        speed.isHidden = !s.navigating || parts.isEmpty
        // over the limit by more than 5 mph (no limit known: never "over"; Int.max + 5 would crash)
        let over = s.speedLimitMph.map { (s.speedMph ?? 0) > $0 + 5 } ?? false
        speed.backgroundColor = over ? UIColor.systemRed : UIColor(white: 0.1, alpha: 0.85)
    }

    func mapView(_ mapView: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
        let r = MKPolylineRenderer(overlay: overlay)
        r.strokeColor = UIColor(red: 0.07, green: 0.57, blue: 0.42, alpha: 1)
        r.lineWidth = 8
        return r
    }
}

/// CarPlay: the map, the next turn with its arrow and distance, the arrival estimate, warnings as alerts,
/// and a Stop button. Everything comes from the phone app through CarNavStore.
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate, CPMapTemplateDelegate {
    private var interfaceController: CPInterfaceController?
    private var carWindow: CPWindow?
    private let mapVC = CarMapViewController()
    private let mapTemplate = CPMapTemplate()
    private var session: CPNavigationSession?
    private var trip: CPTrip?
    private var shownStep = ""
    private var observers: [NSObjectProtocol] = []

    func templateApplicationScene(_ templateApplicationScene: CPTemplateApplicationScene,
                                  didConnect interfaceController: CPInterfaceController, to window: CPWindow) {
        self.interfaceController = interfaceController
        carWindow = window
        window.rootViewController = mapVC
        mapTemplate.mapDelegate = self
        interfaceController.setRootTemplate(mapTemplate, animated: false, completion: nil)
        observers.append(NotificationCenter.default.addObserver(forName: CarNavStore.changed, object: nil, queue: .main) { [weak self] _ in
            self?.refresh()
        })
        observers.append(NotificationCenter.default.addObserver(forName: CarNavStore.alertRaised, object: nil, queue: .main) { [weak self] n in
            self?.showAlert(n.userInfo ?? [:])
        })
        refresh()
    }

    func templateApplicationScene(_ templateApplicationScene: CPTemplateApplicationScene,
                                  didDisconnect interfaceController: CPInterfaceController, from window: CPWindow) {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        session?.finishTrip()
        session = nil
        trip = nil
        self.interfaceController = nil
        carWindow = nil
    }

    private func refresh() {
        let s = CarNavStore.shared.state
        mapVC.show(s)
        if s.navigating {
            mapTemplate.trailingNavigationBarButtons = [CPBarButton(title: "Stop") { _ in CarNavStore.shared.stopFromCar() }]
            if session == nil, let from = s.position {
                startSession(from: from, to: s.route.last ?? from, name: s.destination)
            }
            updateManeuver(s)
        } else {
            mapTemplate.trailingNavigationBarButtons = []
            session?.finishTrip()
            session = nil
            trip = nil
            shownStep = ""
        }
    }

    private func startSession(from: CLLocationCoordinate2D, to: CLLocationCoordinate2D, name: String) {
        let dest = MKMapItem(placemark: MKPlacemark(coordinate: to))
        dest.name = name.isEmpty ? "Destination" : name
        let choice = CPRouteChoice(summaryVariants: ["Truck route"], additionalInformationVariants: ["Planned on your phone"],
                                   selectionSummaryVariants: ["Truck route"])
        let t = CPTrip(origin: MKMapItem(placemark: MKPlacemark(coordinate: from)), destination: dest, routeChoices: [choice])
        trip = t
        session = mapTemplate.startNavigationSession(for: t)
    }

    private func updateManeuver(_ s: NavState) {
        guard let session = session, let step = s.step else { return }
        let estimate = CPTravelEstimates(distanceRemaining: Self.distance(step.distanceM), timeRemaining: 0)
        let key = step.text + "|" + step.man
        if key != shownStep {
            shownStep = key
            let m = CPManeuver()
            m.instructionVariants = [step.text]
            m.symbolImage = Maneuvers.image(step.man)
            m.initialTravelEstimates = estimate
            var list = [m]
            if let next = s.next {
                let n = CPManeuver()
                n.instructionVariants = [next.text]
                n.symbolImage = Maneuvers.image(next.man)
                list.append(n)
            }
            session.upcomingManeuvers = list
        }
        if let current = session.upcomingManeuvers.first {
            session.updateEstimates(estimate, for: current)
        }
        if let t = trip {
            mapTemplate.update(CPTravelEstimates(distanceRemaining: Self.distance(s.remainingM), timeRemaining: s.remainingS),
                               for: t, with: .default)
        }
    }

    private func showAlert(_ info: [AnyHashable: Any]) {
        guard let text = info["text"] as? String else { return }
        let detail = info["detail"] as? String ?? ""
        let alert = CPNavigationAlert(titleVariants: [text], subtitleVariants: detail.isEmpty ? [] : [detail],
                                      image: UIImage(systemName: "exclamationmark.triangle.fill"),
                                      primaryAction: CPAlertAction(title: "OK", style: .default) { _ in },
                                      secondaryAction: nil, duration: 10)
        mapTemplate.present(navigationAlert: alert, animated: true)
    }

    /// US units: feet when close, tenths of a mile otherwise
    static func distance(_ meters: Double) -> Measurement<UnitLength> {
        let miles = meters / 1609.344
        if miles < 0.2 { return Measurement(value: (meters / 0.3048 / 50).rounded() * 50, unit: .feet) }
        return Measurement(value: (miles * 10).rounded() / 10, unit: .miles)
    }
}
