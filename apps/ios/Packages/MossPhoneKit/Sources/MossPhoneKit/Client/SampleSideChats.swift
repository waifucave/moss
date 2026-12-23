#if DEBUG
import Foundation

extension SampleData {
    /// Two side chats beside the session c1: one asks the person something, one has answered.
    static let sideChats: [SessionRow] = [
        SessionRow(id: "side1", computer: computerName, title: "How many runs have passed", status: .idle, startedAt: ago(500), updatedAt: ago(60),
                   backend: "claude-code", model: "claude-opus", root: "home/Studio/moss", needsYou: NeedsYou(cards: 0, questions: 1), level: "read-only", sideOf: "c1"),
        SessionRow(id: "side2", computer: computerName, title: "Why the test waits", status: .idle, startedAt: ago(1400), updatedAt: ago(1300),
                   backend: "claude-code", model: "claude-opus", root: "home/Studio/moss", level: "read-only", sideOf: "c1"),
    ]
    static func sideChatMessages(for id: String) -> [ChatMessage] {
        id == "side1" ? [ChatMessage(id: "side1-1", role: .user, text: "How many runs have passed so far?", at: ago(80))] : [
            ChatMessage(id: "side2-1", role: .user, text: "Why does the test wait at all?", at: ago(1390)),
            ChatMessage(id: "side2-2", role: .agent, text: "The four words come from the other device, so the test has to wait until they are there.", at: ago(1300)),
        ]
    }
}
#endif
