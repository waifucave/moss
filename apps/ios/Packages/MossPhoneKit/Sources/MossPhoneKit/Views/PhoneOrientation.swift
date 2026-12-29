import SwiftUI
import UIKit

/// The apps are upright. A page that is wider than high, the watched screen, may lie on its side while it is shown.
@MainActor public enum PhoneOrientation {
    public private(set) static var allowed: UIInterfaceOrientationMask = .portrait

    /// Code's iPad window follows the device, including after leaving Screen.
    public static func useTabletWindow() {
        if UIDevice.current.userInterfaceIdiom == .pad { allowed = .all }
    }

    /// A phone lies on its side only for a computer's screen, which covers the app: the pages under it stay as they were, also while it comes back upright.
    static var turnedForScreen: Bool {
        guard UIDevice.current.userInterfaceIdiom == .phone else { return false }
        if allowed != .portrait { return true }
        if comesBack, scene?.effectiveGeometry.interfaceOrientation.isPortrait != false { comesBack = false }
        return comesBack
    }
    private static var comesBack = false

    /// Lets the phone be turned, or upright again: a phone lying on its side then comes back by itself.
    static func mayTurn(_ on: Bool) {
        guard allowed != .all else { return }
        let next: UIInterfaceOrientationMask = on ? .allButUpsideDown : .portrait
        guard next != allowed else { return }
        allowed = next
        comesBack = !on && scene?.effectiveGeometry.interfaceOrientation.isLandscape == true
        ask(for: on ? nil : .portrait)
    }

    /// Turns the page itself, for a phone whose rotation is locked.
    static func turn() {
        guard let scene, allowed != .portrait else { return }
        ask(for: scene.effectiveGeometry.interfaceOrientation.isPortrait ? .landscapeRight : .portrait)
    }

    /// While the app starts, its scene is in front and not yet active: it has to hear of a page that may turn all the same.
    private static var scene: UIWindowScene? {
        let all = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return all.first { $0.activationState == .foregroundActive } ?? all.first { $0.activationState == .foregroundInactive }
    }

    /// Has iOS ask again which ways the app may be held: what was said before the app was active may not have been heard.
    static func tell() { ask(for: nil) }

    private static func ask(for mask: UIInterfaceOrientationMask?) {
        guard let scene else { return }
        for w in scene.windows { w.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations() }
        if let mask { scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) }
    }
}

/// What UIKit asks which ways the app may be held. The app with alerts has a delegate of its own that is one of these.
open class PhoneAppDelegate: NSObject, UIApplicationDelegate {
    public func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask { PhoneOrientation.allowed }

    /// The window tells of a long press on the app's icon (`PhoneSceneDelegate`); the one that started the app comes with its options.
    public func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if let item = options.shortcutItem { QuickActions.take(item) }
        let window = UISceneConfiguration(name: nil, sessionRole: session.role)
        window.delegateClass = PhoneSceneDelegate.self
        return window
    }
}

#if DEBUG
/// For the design: `-dots unified` or `-dots minimal` asks iPadOS for that style of the window's own buttons.
extension PhoneSceneDelegate {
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
