import Foundation

#if DEBUG
/// Two chats beside the sessions in folders: each has a folder of its own, whose name says nothing.
extension SampleData {
    static let chats: [SessionRow] = [chat("chat1", "Costs of the trip", 60), chat("chat2", nil, 400)]
    static let chatMessages: [ChatMessage] = [
        ChatMessage(id: "chat1#1", role: .user, text: "What does a week by train to the coast cost for two?", at: ago(180)),
        ChatMessage(id: "chat1#4", role: .agent, text: "About 640 euros: 180 for the train, 390 for a simple room and 70 for local buses.", at: ago(60)),
    ]
    private static func chat(_ id: String, _ title: String?, _ since: Int64) -> SessionRow {
        SessionRow(id: id, computer: computerName, title: title, status: .idle, startedAt: ago(since + 200), updatedAt: ago(since), backend: "moss-code",
                   model: "claude-opus", root: "home/chats/\(id)-7f3a", level: "ask-risky", chat: true)
    }
}
#endif
