import SwiftUI
import UIKit

/// The keyboard of a terminal, on the screen or attached: every key goes on as it is pressed, one that is held goes on again.
/// Tab, Escape and the arrows are the program's, not the page's; F6 leaves, as on the desktop.
struct TerminalKeyboard: UIViewRepresentable {
    @Binding var typing: Bool
    let press: (TerminalKey, TerminalKey.Held) -> Void
    let type: (String, TerminalKey.Held) -> Void
    let paste: (String) -> Void

    func makeUIView(context: Context) -> Keys { let keys = Keys(); keys.isAccessibilityElement = true; keys.accessibilityIdentifier = "terminal-heard"; return keys }
    func updateUIView(_ view: Keys, context: Context) {
        view.press = press; view.type = type; view.pasted = paste
        view.left = { if typing { typing = false } }
        view.wanted = typing
        if typing, !view.isFirstResponder { DispatchQueue.main.async { view.takeKeys() } }
        if !typing, view.isFirstResponder { DispatchQueue.main.async { _ = view.resignFirstResponder() } }
    }

    final class Keys: UIView, UIKeyInput {
        var press: (TerminalKey, TerminalKey.Held) -> Void = { _, _ in }
        var type: (String, TerminalKey.Held) -> Void = { _, _ in }
        var pasted: (String) -> Void = { _ in }
        var left: () -> Void = {}
        private func heard(_ what: String) { accessibilityValue = (accessibilityValue ?? "") + what + "; " }

        override var canBecomeFirstResponder: Bool { true }
        /// The keys are to come here, also where the view isn't on the page yet: then as soon as it is.
        var wanted = false
        func takeKeys() { if wanted, window != nil, !isFirstResponder { _ = becomeFirstResponder() } }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil, wanted { DispatchQueue.main.async { [weak self] in self?.takeKeys() } }
        }
        var hasText: Bool { true }
        var keyboardType: UIKeyboardType = .asciiCapable
        var autocorrectionType: UITextAutocorrectionType = .no
        var autocapitalizationType: UITextAutocapitalizationType = .none
        var spellCheckingType: UITextSpellCheckingType = .no
        var smartQuotesType: UITextSmartQuotesType = .no
        var smartDashesType: UITextSmartDashesType = .no
        var smartInsertDeleteType: UITextSmartInsertDeleteType = .no
        /// A key is one letter. Several with a line break among them (a keyboard's clipboard, dictation) are a paste, which the environment asks about.
        func insertText(_ text: String) { heard("text \(text.unicodeScalars.map(\.value))"); if text.count > 1, text.contains(where: \.isNewline) { pasted(text) } else { type(text, []) } }
        func deleteBackward() { press(.backspace, []) }

        override func resignFirstResponder() -> Bool {
            let gone = super.resignFirstResponder()
            if gone { letGo(); let left = left; DispatchQueue.main.async { left() } }
            return gone
        }

        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            action == #selector(paste(_:)) ? UIPasteboard.general.hasStrings : super.canPerformAction(action, withSender: sender)
        }
        override func paste(_ sender: Any?) { if let text = UIPasteboard.general.string { pasted(text) } }

        // MARK: Attached keys

        /// What an attached key does here; nil leaves it to the system, which writes its letter or takes its shortcut.
        static func act(_ code: UIKeyboardHIDUsage, _ flags: UIKeyModifierFlags, letters: String, plain: String) -> Act? {
            if flags.contains(.command) { return nil }
            var held: TerminalKey.Held = []
            if flags.contains(.shift) { held.insert(.shift) }
            if flags.contains(.alternate) { held.insert(.option) }
            if flags.contains(.control) { held.insert(.control) }
            let modified = !held.subtracting(.shift).isEmpty
            switch code {
            case .keyboardEscape: return .key(.escape, held)
            case .keyboardTab: return .key(.tab, held)
            case .keyboardUpArrow: return .key(.up, held)
            case .keyboardDownArrow: return .key(.down, held)
            case .keyboardLeftArrow: return .key(.left, held)
            case .keyboardRightArrow: return .key(.right, held)
            case .keyboardHome: return .key(.home, held)
            case .keyboardEnd: return .key(.end, held)
            case .keyboardPageUp: return .key(.pageUp, held)
            case .keyboardPageDown: return .key(.pageDown, held)
            case .keyboardInsert: return .key(.insert, held)
            case .keyboardDeleteForward: return .key(.delete, held)
            case .keyboardReturnOrEnter, .keypadEnter: return .key(.enter, held)
            case .keyboardDeleteOrBackspace: return .key(.backspace, held)
            case .keyboardF6: return .leave
            default: break
            }
            let f = code.rawValue - UIKeyboardHIDUsage.keyboardF1.rawValue
            if (0..<12).contains(f) { return .key(.function(f + 1), held) }
            guard modified, plain.unicodeScalars.count == 1 else { return nil }
            // On many keyboards Option writes a sign programs need (an at sign, a bracket): then it is that sign.
            if held.contains(.option), !held.contains(.control), let sign = letters.unicodeScalars.first, letters.unicodeScalars.count == 1,
               (33..<127).contains(sign.value), letters != plain, letters.lowercased() != plain.lowercased() { return .letters(letters, []) }
            return .letters(plain, held)
        }
        enum Act: Equatable { case key(TerminalKey, TerminalKey.Held), letters(String, TerminalKey.Held), leave }

        private func run(_ act: Act) {
            switch act {
            case .key(let key, let held): press(key, held)
            case .letters(let text, let held): type(text, held)
            case .leave: _ = resignFirstResponder()
            }
        }

        private var down: (code: UIKeyboardHIDUsage, act: Act)?
        private var again: Timer?
        private func letGo() { again?.invalidate(); again = nil; down = nil }
        private func goOn(_ code: UIKeyboardHIDUsage, _ act: Act) {
            letGo()
            down = (code, act)
            guard act != .leave else { return }
            again = Timer.scheduledTimer(withTimeInterval: 0.45, repeats: false) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.again = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
                        MainActor.assumeIsolated { if let self, self.window != nil { self.run(act) } else { self?.letGo() } }
                    }
                }
            }
        }

        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            // A key that was sent isn't passed on: it would arrive as text too.
            for p in presses { heard("press \(p.key?.keyCode.rawValue ?? -1) flags \(p.key?.modifierFlags.rawValue ?? -1) first \(isFirstResponder)") }
            let rest = presses.filter { p in
                guard let key = p.key, let act = Self.act(key.keyCode, key.modifierFlags, letters: key.characters, plain: key.charactersIgnoringModifiers) else { return true }
                run(act)
                goOn(key.keyCode, act)
                return false
            }
            if !rest.isEmpty { super.pressesBegan(rest, with: event) }
        }
        override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            let mine = presses.filter { $0.key.map { $0.keyCode == down?.code } ?? false }
            if !mine.isEmpty { letGo() }
            super.pressesEnded(presses, with: event)
        }
        override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            letGo()
            super.pressesCancelled(presses, with: event)
        }

        // The page's own use of these keys (closing a sheet, moving the focus) comes after the terminal's.
        private static let claimed: [(String, UIKeyModifierFlags, TerminalKey, TerminalKey.Held)] = [
            (UIKeyCommand.inputEscape, [], .escape, []), ("\t", [], .tab, []), ("\t", .shift, .tab, .shift),
            (UIKeyCommand.inputUpArrow, [], .up, []), (UIKeyCommand.inputDownArrow, [], .down, []),
            (UIKeyCommand.inputLeftArrow, [], .left, []), (UIKeyCommand.inputRightArrow, [], .right, []),
            ("\r", [], .enter, []),
        ]
        override var keyCommands: [UIKeyCommand]? {
            Self.claimed.map { input, flags, _, _ in
                let command = UIKeyCommand(input: input, modifierFlags: flags, action: #selector(claims))
                command.wantsPriorityOverSystemBehavior = true
                return command
            }
        }
        @objc private func claims(_ command: UIKeyCommand) {
            heard("command \((command.input ?? "none").unicodeScalars.map(\.value))")
            guard let one = Self.claimed.first(where: { $0.0 == command.input && $0.1 == command.modifierFlags }) else { return }
            let act = Act.key(one.2, one.3)
            // Its press came as well: it is sent already.
            if down?.act == act { return }
            run(act)
        }
    }
}
