import SwiftUI
import Capacitor

// Clearway's version of Capacitor's CapacitorView: the same web view, with the CarNav plugin registered
// so the web app can send the route and turns to the CarPlay screen.
public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        ClearwayBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

class ClearwayBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(CarNavPlugin())
    }
}
