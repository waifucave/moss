#if DEBUG
import Foundation

/// Files the library keeps, as a bot's conversation shows them.
extension SampleData {
    static let keptFiles: [KeptFile] = [
        KeptFile(id: "file_" + String(repeating: "a", count: 32), state: .ready),
        KeptFile(id: "file_" + String(repeating: "b", count: 32), state: .away, on: "Laptop"),
        KeptFile(id: "file_" + String(repeating: "c", count: 32), state: .deleted),
    ]
    static let keptConversation: [ChatMessage] = [
        ChatMessage(id: "s_alpha#1", role: .user, text: "Send me the plan, the photos and last month's list.", at: now - 60_000),
        ChatMessage(id: "s_alpha#2", role: .bot, text: "Here they are.", at: now - 50_000, files: [
            ChatReplyFile(n: 1, name: "Trip plan.pdf", picture: false, state: "ok", size: 1_240_000, file: keptFiles[0].id),
            ChatReplyFile(n: 2, name: "Photos.zip", picture: false, state: "ok", size: 48_000_000, file: keptFiles[1].id),
            ChatReplyFile(n: 3, name: "List for November.txt", picture: false, state: "ok", size: 2_300, file: keptFiles[2].id),
        ]),
    ]
}
#endif
