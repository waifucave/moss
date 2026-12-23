import SwiftUI
import GameController

/// Whether a keyboard is attached (a case with keys, or one over Bluetooth or USB); the one on the screen is none.
@MainActor @Observable
public final class AttachedKeyboard {
    static let shared = AttachedKeyboard()
    private(set) var here = false
    /// The keys on the screen are up all the same.
    private(set) var screenKeys = false
    /// Only the attached keys are in use: the page stands as it does with no keyboard at all.
    var alone: Bool { here && !screenKeys }

    /// With keys attached the system still announces a keyboard, whose frame holds at most its row of suggestions.
    static func bringsKeys(_ note: Notification) -> Bool {
        guard shared.here, let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return true }
        return end.height > 160
    }

    private init() {
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillChangeFrameNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let height = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect)?.height ?? 0
                MainActor.assumeIsolated { self?.screenKeys = height > 160 }
            }
        }
        NotificationCenter.default.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.screenKeys = false }
        }
        #if DEBUG
        // For pictures: `-keyboard attached` or `-keyboard none` says it, whatever the simulator has.
        let args = ProcessInfo.processInfo.arguments
        if let i = args.firstIndex(of: "-keyboard"), i + 1 < args.count { here = args[i + 1] == "attached"; return }
        // The pictures and UI tests hold still and are taken without one.
        if Motion.stillForTests { return }
        #endif
        here = GCKeyboard.coalesced != nil
        for name in [Notification.Name.GCKeyboardDidConnect, .GCKeyboardDidDisconnect] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.here = GCKeyboard.coalesced != nil }
            }
        }
    }
}

/// What the keys do on the page that is shown. A part that is nil does nothing now, and its line in the system's list is dimmed.
public struct PhoneKeys {
    struct BotKey: Identifiable { let id: String; let name: String }
    /// In the order the panel draws them.
    var bots: [BotKey] = []
    var open: ((String) -> Void)?
    /// The bot before (-1) or after (1) the open one.
    var step: ((Int) -> Void)?
    var new: (() -> Void)?
    var search: (() -> Void)?
    var settings: (() -> Void)?
    var close: (() -> Void)?
}

extension View {
    /// Leaves the page whole under an attached keyboard's row of suggestions; the keys on the screen push it up as always.
    func wholeWithAttachedKeys() -> some View { modifier(WholeWithAttachedKeys()) }
}
private struct WholeWithAttachedKeys: ViewModifier {
    func body(content: Content) -> some View { content.ignoresSafeArea(AttachedKeyboard.shared.alone ? .keyboard : []) }
}

extension FocusedValues {
    @Entry var phoneKeys: PhoneKeys? = nil
}
extension EnvironmentValues {
    /// Alt with an arrow in an empty message box goes to the bot before or after.
    @Entry var stepBot: ((Int) -> Void)? = nil
}

/// MOSS's keys, the desktop's set, as the system's commands: iPadOS lists them while Command is held.
public struct MossKeyCommands: Commands {
    @FocusedValue(\.phoneKeys) private var keys
    public init() {}
    public var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Bot") { keys?.new?() }.keyboardShortcut("n").disabled(keys?.new == nil)
        }
        CommandGroup(replacing: .appSettings) {
            Button("Settings") { keys?.settings?() }.keyboardShortcut(",").disabled(keys?.settings == nil)
        }
        CommandMenu("Bots") {
            Button("Search") { keys?.search?() }.keyboardShortcut("k").disabled(keys?.search == nil)
            Button("Find") { keys?.search?() }.keyboardShortcut("f").disabled(keys?.search == nil)
            Button("Close") { keys?.close?() }.keyboardShortcut(.escape, modifiers: []).disabled(keys?.close == nil)
            Divider()
            Button("Previous Bot") { keys?.step?(-1) }.keyboardShortcut(.upArrow, modifiers: .option).disabled(keys?.step == nil)
            Button("Next Bot") { keys?.step?(1) }.keyboardShortcut(.downArrow, modifiers: .option).disabled(keys?.step == nil)
            Divider()
            ForEach(Array((keys?.bots ?? []).prefix(9).enumerated()), id: \.element.id) { i, bot in
                Button(bot.name) { keys?.open?(bot.id) }.keyboardShortcut(KeyEquivalent(Character(String(i + 1)))).disabled(keys?.open == nil)
            }
        }
    }
}

/// The sign of the Return key, as on the desktop.
struct ReturnSign: View {
    var body: some View {
        Path { p in
            p.move(to: CGPoint(x: 19, y: 6)); p.addLine(to: CGPoint(x: 19, y: 11))
            p.addArc(center: CGPoint(x: 16, y: 11), radius: 3, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false)
            p.addLine(to: CGPoint(x: 5, y: 14))
            p.move(to: CGPoint(x: 9, y: 10)); p.addLine(to: CGPoint(x: 5, y: 14)); p.addLine(to: CGPoint(x: 9, y: 18))
        }
        .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
        .frame(width: 24, height: 24).scaleEffect(0.7).frame(width: 17, height: 17)
        .foregroundStyle(Theme.subtle)
        .accessibilityHidden(true)
    }
}

extension UIView {
    /// The view the keys go to now.
    static var withKeys: UIView? {
        func find(_ view: UIView) -> UIView? {
            if view.isFirstResponder { return view }
            for child in view.subviews { if let found = find(child) { return found } }
            return nil
        }
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows { if let found = find(window) { return found } }
        }
        return nil
    }
}
