import SwiftUI
import UIKit

/// Where a composer's menu can stand over the keyboard's keys while the keyboard stays up.
///
/// The system draws the keyboard over every window an app has, and Apple offers no way to draw over it. The keyboard's own window
/// does announce itself, though, with UIKit's public "a window became visible" notification, and a view laid into it is drawn over
/// the keys. So this remembers the windows that announced themselves and offers one only when everything about it fits: it belongs
/// to a scene that isn't the app's, it is visible, and it covers exactly the app's window. No class name, selector or level is
/// asked for, so nothing here can fail loudly when a system release changes them: there is then no such window, and the menu
/// opens above the keyboard as before.
///
/// The menu only lies there. It reads no key, takes no typed text and touches none of the keyboard's views.
@MainActor @Observable
public final class KeyboardOverlay: NSObject {
    /// THE SWITCH: `false` turns all of this off, in both apps (for a build that goes to the App Store, whose review may refuse it).
    static let allowed = true

    static let shared = KeyboardOverlay()
    /// Called once as the app starts: the keyboard's window announces itself the first time it shows.
    public static func start() { _ = shared }

    /// The software keyboard is up and its window is known: a menu may stand over the keys.
    private(set) var isReady = false
    /// The software keyboard's place on the screen while it is up, docked and tall enough to be keys (with a hardware keyboard
    /// there is at most a thin bar).
    private(set) var keyboard: CGRect?
    @ObservationIgnored private let announced = NSHashTable<UIWindow>.weakObjects()

    private override init() {
        super.init()
        guard Self.allowed else { return }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(windowShown(_:)), name: UIWindow.didBecomeVisibleNotification, object: nil)
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardDidShowNotification, UIResponder.keyboardDidChangeFrameNotification] {
            center.addObserver(self, selector: #selector(keyboardMoved(_:)), name: name, object: nil)
        }
        center.addObserver(self, selector: #selector(keyboardGone), name: UIResponder.keyboardWillHideNotification, object: nil)
    }

    @objc private func windowShown(_ note: Notification) {
        guard let window = note.object as? UIWindow else { return }
        announced.add(window)
        update()
    }
    @objc private func keyboardMoved(_ note: Notification) {
        guard let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        let screen = appWindow?.bounds ?? .zero
        let keys = end.height >= 160 && end.width >= screen.width - 1 && abs(end.maxY - screen.maxY) < 1
        keyboard = keys ? end : nil
        update()
    }
    @objc private func keyboardGone() { keyboard = nil; update() }

    private var appWindow: UIWindow? {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    }
    private func update() {
        let ready = appWindow.flatMap { window(over: $0) } != nil
        if ready != isReady { isReady = ready }
    }

    /// The window to lay a menu into over the keyboard of `app`; nil whenever anything about it doesn't fit.
    func window(over app: UIWindow) -> UIWindow? {
        guard Self.allowed, keyboard != nil, KeyboardOverlayDoor.current != .missing, let scene = app.windowScene else { return nil }
        return announced.allObjects.filter {
            guard let other = $0.windowScene else { return false }
            return other !== scene && Self.shows($0) && $0.bounds.size == app.bounds.size && $0.frame.origin == app.frame.origin
        }.max { $0.windowLevel.rawValue < $1.windowLevel.rawValue }
    }

    static func shows(_ window: UIWindow) -> Bool { !window.isHidden && window.alpha > 0.99 }

    /// `card`, inside `container`, is really there: in that window, nothing of it hidden, and the topmost thing where it lies over
    /// the keys (its foot; further up that window may take no touches).
    func shows(_ card: UIView, in container: UIView, of window: UIWindow) -> Bool {
        guard KeyboardOverlayDoor.current != .refuses, container.superview === window, card.window === window, Self.shows(window),
              !container.isHidden, !card.isHidden, !card.bounds.isEmpty else { return false }
        return window.hitTest(CGPoint(x: card.center.x, y: card.frame.maxY - 24), with: nil)?.isDescendant(of: container) == true
    }
}

func tmpTrace(_ s: String) { // TEMPORARY
    let line = "TRACE \(Date().timeIntervalSince1970) \(s)\n"
    if let h = FileHandle(forWritingAtPath: "/tmp/kb-trace.log") { h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close() }
}
/// What a test asks of the lookup (a Debug build only): `-keyboardWindow missing` finds no window, `refuses` finds one that doesn't
/// show the menu, `noTouches` one that takes no touches.
enum KeyboardOverlayDoor: String {
    case open, missing, refuses, noTouches
    static let current: KeyboardOverlayDoor = {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-keyboardWindow"), i + 1 < args.count else { return .open }
        return KeyboardOverlayDoor(rawValue: args[i + 1]) ?? .open
        #else
        return .open
        #endif
    }()
}

/// The rows of a card over the keys, by where they are drawn. A keyboard window may take touches over the keys alone and leave the
/// rest to the app's window; a tap that lands there on the card is then handed to its row.
@MainActor final class CardPresses {
    static let space = "composer-card"
    fileprivate(set) var rows: [UUID: (frame: CGRect, run: () -> Void)] = [:]
    func clear() { rows = [:] }
    /// Runs the row drawn at `point` of the card.
    func press(at point: CGPoint) { rows.values.first { $0.frame.contains(point) }?.run() }
}
private struct CardPressesKey: EnvironmentKey { static let defaultValue: CardPresses? = nil }
extension EnvironmentValues {
    var cardPresses: CardPresses? { get { self[CardPressesKey.self] } set { self[CardPressesKey.self] = newValue } }
}
/// A row of a composer's card.
struct CardRow<Label: View>: View {
    let action: () -> Void
    @ViewBuilder let label: () -> Label
    @Environment(\.cardPresses) private var presses
    @State private var id = UUID()
    var body: some View {
        Button(action: action, label: label)
            .buttonStyle(.plain)
            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(CardPresses.space)) }) { presses?.rows[id] = ($0, action) }
            .onDisappear { presses?.rows[id] = nil }
    }
}
