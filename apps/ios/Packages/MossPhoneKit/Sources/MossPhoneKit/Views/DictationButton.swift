import SwiftUI
import UIKit

private struct DictationEarKey: EnvironmentKey { static let defaultValue: @Sendable () -> any DictationEar = { SystemEar() } }
extension EnvironmentValues {
    /// Who listens: the system, or in pictures and tests a scripted one.
    var dictationEar: @Sendable () -> any DictationEar { get { self[DictationEarKey.self] } set { self[DictationEarKey.self] = newValue } }
}

extension ComposerPreset {
    var ear: @Sendable () -> any DictationEar {
        #if DEBUG
        if dictation == "live" || dictation == "call" { let call = dictation == "call"; return { LiveEar(call: call) } }
        if let name = dictation { return { ScriptedEar(named: name) } }
        #endif
        return { SystemEar() }
    }
}

/// The microphone in a message box. A tap listens, another stops; while it listens a disc behind it moves with the voice.
struct DictationButton: View {
    let dictation: Dictation?
    let slot: CGFloat
    let start: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var state: Dictation.State { dictation?.state ?? .off }

    var body: some View {
        Button {
            if state == .off { start() } else { dictation?.end() }
        } label: {
            ZStack {
                if state == .listening {
                    Circle().fill(Color.primary.opacity(0.14))
                        .frame(width: 30, height: 30)
                        .scaleEffect(reduceMotion ? 1.15 : 1 + 0.3 * (dictation?.level ?? 0))
                        .animation(reduceMotion || Motion.stillForTests ? nil : .easeOut(duration: 0.12), value: dictation?.level)
                }
                if state == .starting || state == .getting { ProgressView().controlSize(.small).accessibilityHidden(true) }
                else { MossGlyph(.microphone, size: ComposerMetrics.microphoneSize, relativeTo: .callout).foregroundStyle(.primary) }
            }
            .dynamicTypeSize(...ComposerMetrics.iconCap)
            .frame(width: slot, height: slot).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(state == .off ? phoneText("Dictate") : phoneText("Stop dictation"))
        .accessibilityValue(state == .listening ? phoneText("Listening") : state == .getting ? Self.getting : "")
        .accessibilityIdentifier("composer-microphone")
    }

    static var getting: String { phoneText("Getting your language ready") }
    /// The box's own hint while it is empty and the microphone is on.
    static func hint(_ dictation: Dictation?, else hint: String) -> String {
        switch dictation?.state {
        case .getting: return getting
        case .listening: return phoneText("Listening")
        default: return hint
        }
    }
}

/// What ends a box's dictation besides the microphone, with the words so far kept: typing, the keyboard coming up, a menu, leaving
/// the screen (leaving the app is `Dictation`'s own). A refusal is said once, in an alert.
struct Dictates: ViewModifier {
    @Binding var dictation: Dictation?
    let text: String
    /// Something opened over the box (the plus menu, a sheet).
    let covered: Bool
    @State private var keyboard = false
    @Environment(\.botVoiceOpen) private var botVoiceOpen
    @Environment(\.dictationEar) private var ear
    @Environment(\.openURL) private var openURL

    func body(content: Content) -> some View {
        content
            .onAppear { if dictation == nil { dictation = Dictation(ear: ear()) } }
            .onDisappear { dictation?.end() }
            .onChange(of: text) { _, now in dictation?.changed(to: now) }
            .onChange(of: covered || botVoiceOpen) { _, now in if now { dictation?.end() } }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                // It announces itself again when only its height changes.
                if !keyboard { dictation?.end() }
                keyboard = true
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
            #if DEBUG
            .overlay(alignment: .top) { if LeaveTimes.enabled { LeaveTimesLabel() } }
            #endif
            .alert(phoneText(dictation?.refusal?.title ?? ""), isPresented: Binding(get: { dictation?.refusal != nil }, set: { if !$0 { dictation?.refusal = nil } }),
                   presenting: dictation?.refusal) { refusal in
                if refusal == .microphone {
                    Button("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
                    Button("Not now", role: .cancel) {}
                } else {
                    Button("OK", role: .cancel) {}
                }
            } message: { Text(phoneText($0.text)) }
    }
}

/// The cursor of the field that has the keyboard. SwiftUI's own selection binding keeps an index into the text it was read from, so
/// a box emptied by a send would hold one past its end; this reads and moves the field's own.
@MainActor enum FieldCursor {
    fileprivate static weak var field: UIResponder?

    static var range: NSRange? {
        guard let input = current, let r = input.selectedTextRange else { return nil }
        return NSRange(location: input.offset(from: input.beginningOfDocument, to: r.start), length: input.offset(from: r.start, to: r.end))
    }
    /// Puts the cursor at `offset` once the field holds `text`: SwiftUI gives it the new text some frames later, and the cursor its end.
    static func move(to offset: Int, in text: String) {
        Task {
            for _ in 0..<20 {
                try? await Task.sleep(for: .milliseconds(16))
                guard let input = current, let all = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument) else { return }
                guard input.text(in: all) == text else { continue }
                if let at = input.position(from: input.beginningOfDocument, offset: offset) { input.selectedTextRange = input.textRange(from: at, to: at) }
                return
            }
        }
    }
    /// The field the person writes in, as what can be pasted into.
    static var pasted: (any UITextPasteConfigurationSupporting)? { current as? any UITextPasteConfigurationSupporting }
    private static var current: (any UITextInput)? {
        field = nil
        UIApplication.shared.sendAction(#selector(UIResponder.mossIsFirstResponder), to: nil, from: nil, for: nil)
        return field as? any UITextInput
    }
}
extension UIResponder {
    @objc fileprivate func mossIsFirstResponder() { FieldCursor.field = self }
}
