import Foundation
import OpenUI
import SwiftUI

// A press inside a reply's interface becomes the person's next message: a port of the desktop's Block.tsx press rules
// (`press`, `handle`, `messageFor`). A control's tap arms the block's gate with the words it would send and runs the
// control's OpenUI action; OpenUI delivers the action's events inside that run (its plans run synchronously: MOSS
// gives bots no tools, so nothing waits on a mutation). Only an armed gate acts on an event:
// * continue the conversation: the armed words are sent, once, as plain text (never the bot's `@ToAssistant` message,
//   its context or the form's state). A button sends its label, a list row its title, a form's button the form's
//   "Label: value" lines.
// * open a link: the first `@OpenUrl` of the press that may open (http or https with a host, or mailto), at most one per press.
// * anything else: nothing.
// After a send the block's presses wait until the send is refused (the person may press again) or the turn changes.

/// What a block's controls read: whether they wait, whether a press may send or open, and the press itself.
struct VisualBlockAPI {
    /// The block's controls wait (the turn runs, a send is on its way, or the block's message is still arriving).
    var live: Bool = true
    /// A press can become the person's message here.
    var canSend: Bool = false
    /// A press can open a link here.
    var canOpen: Bool = false
    /// A tap: arms the gate with `text`, then runs `run` (the control's OpenUI action).
    var press: @MainActor (_ text: String, _ run: () -> Void) -> Void = { _, _ in }
}

/// The form a field is drawn in: each field writes its line's words here, and the form's buttons read them.
@MainActor
final class VisualFormLines {
    private var fields: [Int: (label: String, words: String)] = [:]
    /// How many buttons the form has: with more than one, the pressed button's label leads the message.
    var buttons = 0

    func set(_ index: Int, label: String, words: String) { fields[index] = (label, words) }
    /// Records how many buttons the form draws (from its body).
    func count(buttons n: Int) { buttons = n }

    /// One "Label: value" line per field with a value, in the form's order.
    func lines() -> [String] {
        fields.keys.sorted().compactMap { i in
            guard let f = fields[i], !f.words.isEmpty else { return nil }
            return "\(f.label): \(f.words)"
        }
    }
}

/// The message a press sends (the desktop's `messageFor`): the label, or a form's lines (led by the label when the form
/// has more than one button).
@MainActor
func visualMessage(label: String, form: VisualFormLines?) -> String {
    guard let form else { return label }
    let lines = form.lines()
    if lines.isEmpty { return label }
    return (form.buttons > 1 ? [label] + lines : lines).joined(separator: "\n")
}

/// Where a field sits: the label its FormControl gives it and its place among the form's fields.
struct VisualFieldSlot: Equatable {
    var label: String
    var index: Int
}

extension EnvironmentValues {
    @Entry var visualBlock = VisualBlockAPI()
    @Entry var visualForm: VisualFormLines? = nil
    /// Set by a Form on each of its FormControls: the control's place among the form's fields.
    @Entry var visualFieldIndex: Int? = nil
    /// Set by a FormControl on its input.
    @Entry var visualFieldSlot: VisualFieldSlot? = nil
}

/// One block's press gate.
@MainActor
final class VisualPressGate {
    /// What the press being run may still do.
    private var pending: (text: String?, open: Bool)?
    /// A send went and hasn't been refused: presses wait.
    private(set) var sent = false

    var send: (String) async -> Bool = { _ in false }
    var open: (URL) -> Void = { _ in }
    /// Called when `sent` changes, so the block redraws its controls.
    var changed: () -> Void = {}

    /// A tap on a control: arms the gate with `text` for the length of `run`.
    func press(_ text: String, _ run: () -> Void) {
        guard !sent else { return }
        pending = (text, true)
        defer { pending = nil }
        run()
    }

    /// What an OpenUI event asks of the gate.
    enum Event: Equatable {
        case send
        case open(URL)
        case other
    }

    /// An event OpenUI delivered: acted on only inside a press.
    func handle(_ event: OpenUIActionEvent) {
        switch event {
        case .continueConversation: handle(.send)
        case .openURL(let url, _): handle(.open(url))
        case .custom: handle(.other)
        }
    }

    func handle(_ event: Event) {
        guard var press = pending else { return }
        switch event {
        case .send:
            guard let text = press.text else { return }
            press.text = nil
            pending = press
            sent = true
            changed()
            Task { @MainActor in
                if await self.send(text) == false {
                    self.sent = false
                    self.changed()
                }
            }
        case .open(let url):
            guard press.open, let safe = VisualLinks.safe(url.absoluteString) else { return }
            press.open = false
            pending = press
            open(safe)
        case .other:
            return
        }
    }

    /// The turn changed: presses may send again.
    func turnChanged() {
        guard sent else { return }
        sent = false
        changed()
    }
}
