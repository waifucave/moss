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
        // The pictures and UI tests hold still and are taken without one. So is any on a simulator told so once (ios.yml does it for the UI tests): a simulator says
        // its Mac's keys are attached, whether anyone is at them or not.
        if Motion.stillForTests || UserDefaults.standard.string(forKey: "MossAttachedKeyboard") == "none" { return }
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
    var place: ((BotPlace) -> Void)?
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
    /// Something beside the page is open that Escape closes.
    @Entry var escapeCloses = false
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
            Button(phoneText("Settings")) { keys?.settings?() }.keyboardShortcut(",").disabled(keys?.settings == nil)
        }
        CommandMenu(phoneText("Bots")) {
            Button(phoneText("Search")) { keys?.search?() }.keyboardShortcut("k").disabled(keys?.search == nil)
            Button(phoneText("Find")) { keys?.search?() }.keyboardShortcut("f").disabled(keys?.search == nil)
            Button(phoneText("Routines")) { keys?.place?(.routines) }.keyboardShortcut("r", modifiers: [.command, .shift]).disabled(keys?.place == nil)
            Button(phoneText("Library")) { keys?.place?(.library) }.keyboardShortcut("l", modifiers: [.command, .shift]).disabled(keys?.place == nil)
            Button(phoneText("Close")) { keys?.close?() }.keyboardShortcut(.escape, modifiers: []).disabled(keys?.close == nil)
            Divider()
            Button(phoneText("Previous Bot")) { keys?.step?(-1) }.keyboardShortcut(.upArrow, modifiers: .option).disabled(keys?.step == nil)
            Button(phoneText("Next Bot")) { keys?.step?(1) }.keyboardShortcut(.downArrow, modifiers: .option).disabled(keys?.step == nil)
            Divider()
            ForEach(Array((keys?.bots ?? []).prefix(9).enumerated()), id: \.element.id) { i, bot in
                Button(bot.name) { keys?.open?(bot.id) }.keyboardShortcut(KeyEquivalent(Character(String(i + 1)))).disabled(keys?.open == nil)
            }
        }
    }
}

/// The sign of the Return key, as on the desktop.
struct ReturnSign: View {
    var size: CGFloat = 17
    var color: Color = Theme.subtle
    var body: some View {
        Path { p in
            p.move(to: CGPoint(x: 19, y: 6)); p.addLine(to: CGPoint(x: 19, y: 11))
            p.addArc(center: CGPoint(x: 16, y: 11), radius: 3, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false)
            p.addLine(to: CGPoint(x: 5, y: 14))
            p.move(to: CGPoint(x: 9, y: 10)); p.addLine(to: CGPoint(x: 5, y: 14)); p.addLine(to: CGPoint(x: 9, y: 18))
        }
        .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
        .frame(width: 24, height: 24).scaleEffect(size / 24).frame(width: size, height: size)
        .foregroundStyle(color)
        .accessibilityHidden(true)
    }
}

/// A key as it stands on a keyboard, in a filled button beside what it does: the sign or the word in a thin rounded rim of the button's ink.
struct KeyCap: View {
    let ink: Color
    var word: String?
    var body: some View {
        Group {
            if let word { Text(word).font(.caption.weight(.semibold)).foregroundStyle(ink).padding(.horizontal, 6) }
            else { ReturnSign(size: 16, color: ink) }
        }
        .frame(minWidth: 26, minHeight: 22)
        .overlay { RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(ink.opacity(0.75), lineWidth: 1) }
        .accessibilityHidden(true)
    }
}

/// The message box while a keyboard is attached: the system's text view with keys of its own. (SwiftUI's field gives the keyboard up at
/// every Return, whatever is done with the press.) Return sends, Command or Shift with it makes a new line, Option with an arrow in an
/// empty box goes to another bot. It grows with its lines to eight, then scrolls.
struct AttachedKeysField: UIViewRepresentable {
    @Binding var text: String
    @Binding var typing: Bool
    /// The cursor belongs here now.
    let wanted: Bool
    let label: String
    let send: () -> Void
    let step: (Int) -> Void
    /// Command with Return, where it is no new line.
    var queue: (() -> Void)? = nil
    /// Escape, while there is a turn to stop.
    let stop: (() -> Void)?
    /// Takes the pictures that are pasted; nil where none can be sent.
    var pictures: PicturePaste? = nil

    final class Field: UITextView {
        var send: () -> Void = {}
        var step: (Int) -> Void = { _ in }
        var stop: (() -> Void)?
        var queue: (() -> Void)?
        var wanted = false

        override var keyCommands: [UIKeyCommand]? {
            // An input method's own Return picks what it offers.
            guard markedTextRange == nil else { return super.keyCommands }
            var keys = [UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(sends)),
                        UIKeyCommand(input: "\r", modifierFlags: .command, action: queue == nil ? #selector(line) : #selector(queues)),
                        UIKeyCommand(input: "\r", modifierFlags: .shift, action: #selector(line))]
            if text.isEmpty {
                keys += [UIKeyCommand(input: UIKeyCommand.inputUpArrow, modifierFlags: .alternate, action: #selector(before)),
                         UIKeyCommand(input: UIKeyCommand.inputDownArrow, modifierFlags: .alternate, action: #selector(after))]
            }
            // A bot's open question: Option with a number picks.
            if QuestionRun.open != nil { keys += (1...9).map { UIKeyCommand(input: String($0), modifierFlags: .alternate, action: #selector(picks)) } }
            if stop != nil { keys.append(UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(stops))) }
            for key in keys { key.wantsPriorityOverSystemBehavior = true }
            return (super.keyCommands ?? []) + keys
        }
        /// A word it is still correcting is settled first.
        private func settle() { inputDelegate?.selectionWillChange(self); inputDelegate?.selectionDidChange(self) }
        @objc private func sends() { settle(); delegate?.textViewDidChange?(self); send() }
        @objc private func queues() { settle(); delegate?.textViewDidChange?(self); queue?() }
        @objc private func line() { settle(); insertText("\n") }
        @objc private func before() { step(-1) }
        @objc private func after() { step(1) }
        @objc private func stops() { stop?() }
        @objc private func picks(_ key: UIKeyCommand) { if let n = key.input.flatMap(Int.init) { QuestionRun.open?.pick(number: n) } }

        override func didMoveToWindow() { super.didMoveToWindow(); take() }
        /// Another field the person writes in (a question's own answer, a private entry), or a terminal or a watched page that takes their keys: the
        /// cursor is never taken from it.
        private var othersTurn: Bool {
            func holds(_ view: UIView) -> Bool { (view.isFirstResponder && view !== self && view is UIKeyInput) || view.subviews.contains(where: holds) }
            return window.map(holds) ?? false
        }
        private var watching = false
        func take() {
            guard wanted, window != nil, !isFirstResponder else { return }
            if othersTurn {
                // It comes back here once that one is done.
                guard !watching else { return }
                watching = true
                Task { [weak self] in
                    while let self, self.window != nil, self.othersTurn { try? await Task.sleep(for: .milliseconds(200)) }
                    self?.watching = false
                    self?.take()
                }
                return
            }
            // Once the page stands: a bot just opened, or a sheet just gone.
            DispatchQueue.main.async { [weak self] in if let self, self.wanted, self.window != nil, !self.othersTurn { self.becomeFirstResponder() } }
        }
    }

    final class Listener: NSObject, UITextViewDelegate {
        var field: AttachedKeysField
        init(_ field: AttachedKeysField) { self.field = field }
        func textViewDidChange(_ view: UITextView) {
            if field.text != view.text { field.text = view.text }
            view.invalidateIntrinsicContentSize()
        }
        func textViewDidBeginEditing(_ view: UITextView) { field.typing = true }
        func textViewDidEndEditing(_ view: UITextView) { field.typing = false }
    }

    func makeCoordinator() -> Listener { Listener(self) }
    func makeUIView(context: Context) -> Field {
        let view = Field()
        view.delegate = context.coordinator
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textColor = .label
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.isScrollEnabled = false
        view.returnKeyType = .send
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }
    func updateUIView(_ view: Field, context: Context) {
        context.coordinator.field = self
        view.send = send; view.step = step; view.stop = stop; view.queue = queue
        view.accessibilityLabel = label
        pictures?.serve(view)
        if view.text != text { view.text = text }
        let began = wanted && !view.wanted
        view.wanted = wanted
        if began || (wanted && !typing) { view.take() }
    }
    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: Field, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        let line = view.font?.lineHeight ?? 20, all = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        let scrolls = all > line * 8 + 1
        if view.isScrollEnabled != scrolls { DispatchQueue.main.async { view.isScrollEnabled = scrolls } }
        return CGSize(width: width, height: scrolls ? line * 8 : max(line, all))
    }
}
