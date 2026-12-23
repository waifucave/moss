import SwiftUI
import GameController

/// Whether a keyboard is attached (a case with keys, or one over Bluetooth or USB); the one on the screen is none.
@MainActor @Observable
public final class AttachedKeyboard {
    static let shared = AttachedKeyboard()
    private(set) var here = false

    private init() {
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
