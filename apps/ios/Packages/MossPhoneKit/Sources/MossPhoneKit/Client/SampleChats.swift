import Foundation

#if DEBUG
/// Two chats beside the sessions in folders: each has a folder of its own, whose name says nothing.
extension SampleData {
    static let chats: [SessionRow] = [chat("chat1", "Costs of the trip", 60), chat("chat2", nil, 400)]
    static let chatMessages: [ChatMessage] = [
        ChatMessage(id: "chat1#1", role: .user, text: "What does a week by train to the coast cost for two?", at: ago(180)),
        ChatMessage(id: "chat1#4", role: .agent, text: "About 640 euros: 180 for the train, 390 for a simple room and 70 for local buses.", at: ago(60)),
    ]
    /// The first chat, with a second message, and a version of it from that message, written anew.
    static let chatVersions: [SessionRow] = {
        var anew = chat("chat1b", nil, 20)
        anew.version = ChatVersion(root: "chat1", from: "chat1", at: 6, files: true)
        anew.branchOf = "chat1"
        var away = chat("chat2", nil, 400)
        away.computer = "Workstation"
        return [chats[0], away, anew]
    }()
    static func moveReady(to computer: String, chat: Bool) -> MoveStand {
        var s = MoveStand(.ready, computer)
        s.agent = chat ? "unasked" : "answered"; s.place = "home/\(computer)/" + (chat ? "chats/chat1-7f3a" : "website"); s.worktree = false
        s.size = chat ? 1_240_000 : 340_000_000; s.free = 212_000_000_000
        s.things = chat ? [] : [
            .init(id: "home/Studio/Downloads/brand", name: "brand", kind: "folder", size: 48_000_000, by: "agent", why: "The pictures the pages use", where: "Downloads", ticked: true),
            .init(id: "home/Studio/Desktop/notes.md", name: "notes.md", kind: "file", size: 12_000, by: "read", why: nil, where: "Desktop", ticked: false),
        ]
        return s
    }
    static let chatMore: [ChatMessage] = chatMessages + [
        ChatMessage(id: "chat1#7", role: .user, text: "And by car?", at: ago(50)),
        ChatMessage(id: "chat1#10", role: .agent, text: "About 590 euros: 130 for fuel and parking, 390 for the room and 70 for buses.", at: ago(45)),
    ]
    static let chatAnew: [ChatMessage] = chatMessages.map { var m = $0; m.id = "chat1b" + m.id.dropFirst(5); return m } + [
        ChatMessage(id: "chat1b#8", role: .user, text: "And for four people?", at: ago(30)),
        ChatMessage(id: "chat1b#11", role: .agent, text: "About 1,170 euros: 360 for the train, 670 for two simple rooms and 140 for local buses.", at: ago(20)),
    ]
    private static func chat(_ id: String, _ title: String?, _ since: Int64) -> SessionRow {
        SessionRow(id: id, computer: computerName, title: title, status: .idle, startedAt: ago(since + 200), updatedAt: ago(since), backend: "moss-code",
                   model: "claude-opus", root: "home/chats/\(id)-7f3a", level: "ask-risky", chat: true)
    }
}
#endif
