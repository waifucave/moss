import SwiftUI
import UIKit

/// The apps are upright. A page that is wider than high, the watched screen, may lie on its side while it is shown.
@MainActor public enum PhoneOrientation {
    public private(set) static var allowed: UIInterfaceOrientationMask = .portrait

    /// A phone lies on its side only for a computer's screen, which covers the app: the pages under it stay as they were.
    static var turnedForScreen: Bool { UIDevice.current.userInterfaceIdiom == .phone && allowed != .portrait }

    /// Lets the phone be turned, or upright again: a phone lying on its side then comes back by itself.
    static func mayTurn(_ on: Bool) {
        let next: UIInterfaceOrientationMask = on ? .allButUpsideDown : .portrait
        guard next != allowed else { return }
        allowed = next
        ask(for: on ? nil : .portrait)
    }

    /// Turns the page itself, for a phone whose rotation is locked.
    static func turn() {
        guard let scene, allowed != .portrait else { return }
        ask(for: scene.effectiveGeometry.interfaceOrientation.isPortrait ? .landscapeRight : .portrait)
    }

    /// The phone's camera is at the page's left edge.
    static var cameraLeft: Bool { scene?.effectiveGeometry.interfaceOrientation != .landscapeLeft }

    private static var scene: UIWindowScene? {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
    }

    private static func ask(for mask: UIInterfaceOrientationMask?) {
        guard let scene else { return }
        for w in scene.windows { w.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations() }
        if let mask { scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) }
    }
}

/// What UIKit asks which ways the app may be held. The app with alerts has a delegate of its own that is one of these.
open class PhoneAppDelegate: NSObject, UIApplicationDelegate {
    public func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask { PhoneOrientation.allowed }

    #if DEBUG
    /// For the design: `-dots unified` or `-dots minimal` asks iPadOS for that style of the window's own buttons.
    public func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = DotsSceneDelegate.self
        return configuration
    }
    #endif
}

#if DEBUG
final class DotsSceneDelegate: NSObject, UIWindowSceneDelegate {
    func preferredWindowingControlStyle(for windowScene: UIWindowScene) -> UIWindowScene.WindowingControlStyle {
        let args = ProcessInfo.processInfo.arguments
        switch args.firstIndex(of: "-dots").flatMap({ $0 + 1 < args.count ? args[$0 + 1] : nil }) {
        case "unified": return .unified
        case "minimal": return .minimal
        default: return .automatic
        }
    }
}
#endif
