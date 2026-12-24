#if DEBUG
import Foundation

/// Files the library keeps, as a bot's conversation shows them.
extension SampleData {
    static let keptFiles: [KeptFile] = [
        KeptFile(id: "file_" + String(repeating: "a", count: 32), state: .ready, on: "Studio", size: 1_240_000),
        KeptFile(id: "file_" + String(repeating: "b", count: 32), state: .away, on: "Laptop"),
        KeptFile(id: "file_" + String(repeating: "c", count: 32), state: .deleted),
        KeptFile(id: "file_" + String(repeating: "d", count: 32), state: .ready, on: "Studio", size: 2_310_000),
        KeptFile(id: "file_" + String(repeating: "e", count: 32), state: .ready, on: "Laptop", size: 18_400),
    ]
    static let keptConversation: [ChatMessage] = [
        ChatMessage(id: "s_alpha#1", role: .user, text: "Send me the plan, the photos and last month's list. These are the ones from before. [Image #1] [File #1]", at: now - 60_000, files: [
            ChatReplyFile(n: 1, name: "Harbour.jpg", picture: true, state: "attached", file: keptFiles[3].id),
            ChatReplyFile(n: 2, name: "Packing list.docx", picture: false, state: "attached", file: keptFiles[4].id),
        ]),
        ChatMessage(id: "s_alpha#2", role: .bot, text: "Here they are.", at: now - 50_000, files: [
            ChatReplyFile(n: 1, name: "Trip plan.pdf", picture: false, state: "ok", size: 1_240_000, file: keptFiles[0].id),
            ChatReplyFile(n: 2, name: "Photos.zip", picture: false, state: "ok", size: 48_000_000, file: keptFiles[1].id),
            ChatReplyFile(n: 3, name: "List for November.txt", picture: false, state: "ok", size: 2_300, file: keptFiles[2].id),
        ]),
    ]
}
#endif
