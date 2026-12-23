import SwiftUI

/// The grey words of a coding session's empty box: one short hint at a time, of what can be done just now, as on the desktop. The next one comes
/// when a turn begins or ends or the box is empty again, never while someone types. Without a keyboard attached no hint names a key.
enum CodeHint: CaseIterable {
    case commands, queue, side

    /// The hints that hold now, in the order they come.
    static func now(running: Bool, keys: Bool) -> [CodeHint] { !running ? [.commands] : keys ? [.queue, .side] : [.side] }

    /// The one after `last`, which doesn't come again while there is another.
    static func next(running: Bool, keys: Bool, after last: CodeHint?) -> CodeHint {
        let can = now(running: running, keys: keys)
        guard let last, let at = can.firstIndex(of: last) else { return can[0] }
        return can[(at + 1) % can.count]
    }

    /// The whole sentence VoiceOver says.
    var said: String {
        switch self {
        case .commands: "Type a slash for commands."
        case .queue: "The agent is working. Command Return queues a message until the turn is over."
        case .side: "Type slash btw to ask something on the side while the agent works."
        }
    }
}

struct CodeHintWords: View {
    let hint: CodeHint
    var body: some View {
        switch hint {
        case .commands: FieldHint(text: "Type / for commands")
        case .side: FieldHint(text: "/btw to ask on the side")
        case .queue:
            HStack(spacing: 3) { Text("⌘"); ReturnSign(size: 20); Text("to queue") }
                .font(.body).foregroundStyle(Theme.subtle).fixedSize().allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}
