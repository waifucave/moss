#if DEBUG
import Foundation

/// Files the library keeps, as a bot's conversation shows them.
extension SampleData {
    static let libraryItems: [LibraryItem] = [
        LibraryItem(id: "k." + keptFiles[0].id, name: "Trip plan.pdf", kind: "document", at: now - 50_000, size: 1_240_000, on: "Studio", of: "Alpha", kept: [keptFiles[0].id]),
        LibraryItem(id: "k." + keptFiles[3].id, name: "Harbour.jpg", kind: "picture", at: now - 60_000, size: 2_310_000, on: "Studio", of: "Alpha", attached: true, kept: [keptFiles[3].id]),
        LibraryItem(id: "k." + keptFiles[1].id, name: "Photos.zip", kind: "file", at: now - 3_600_000, size: 48_000_000, on: "Laptop", off: true, of: "Alpha", kept: [keptFiles[1].id]),
        LibraryItem(id: "o.c1.Budget 2027.xlsx", name: "Budget 2027.xlsx", kind: "sheet", at: now - 86_400_000, size: 91_000, on: "Studio", of: "Plan the year"),
        LibraryItem(id: "o.c2.Walkthrough.mp4", name: "Walkthrough.mp4", kind: "video", at: now - 2 * 86_400_000, size: 1_400_000_000, on: "Studio", of: "Fix the login"),
        LibraryItem(id: "o.c3.Notes from the call.md", name: "Notes from the call.md", kind: "document", at: now - 9 * 86_400_000, size: 5_200, on: "Laptop", of: "Call with the harbour office"),
    ]
    /// For pictures and tests (`-libraryMany`): more files than a screen holds.
    static var libraryShown: [LibraryItem] {
        guard ProcessInfo.processInfo.arguments.contains("-libraryMany") else { return libraryItems }
        return libraryItems + (1...30).map {
            LibraryItem(id: "o.many.\($0)", name: "Report \($0).pdf", kind: "document", at: now - Int64(10 + $0) * 86_400_000, size: 120_000, on: "Studio", of: "Weekly numbers")
        }
    }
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
