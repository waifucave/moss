#if DEBUG
import UIKit

/// Files the library keeps, as a bot's conversation shows them.
extension SampleData {
    static let libraryItems: [LibraryItem] = [
        LibraryItem(id: "k." + keptFiles[0].id, name: "Trip plan.pdf", kind: "document", at: now - 50_000, size: 1_240_000, on: "Studio", of: "Alpha", bot: "alpha", kept: [keptFiles[0].id]),
        LibraryItem(id: "k." + keptFiles[3].id, name: "Harbour.jpg", kind: "picture", at: now - 60_000, size: 2_310_000, on: "Studio", of: "Alpha", bot: "alpha", attached: true, kept: [keptFiles[3].id]),
        LibraryItem(id: "k." + keptFiles[1].id, name: "Photos.zip", kind: "file", at: now - 3_600_000, size: 48_000_000, on: "Laptop", off: true, of: "Alpha", bot: "alpha", kept: [keptFiles[1].id]),
        LibraryItem(id: "o.c1.Budget 2027.xlsx", name: "Budget 2027.xlsx", kind: "sheet", at: now - 86_400_000, size: 91_000, on: "Studio", of: "Plan the year", session: "c1"),
        LibraryItem(id: "o.c2.Walkthrough.mp4", name: "Walkthrough.mp4", kind: "video", at: now - 2 * 86_400_000, size: 1_400_000_000, on: "Studio", of: "Fix the login", session: "c2"),
        LibraryItem(id: "o.c3.Notes from the call.md", name: "Notes from the call.md", kind: "document", at: now - 9 * 86_400_000, size: 5_200, on: "Laptop", of: "Call with the harbour office", session: "c3"),
    ]
    /// For pictures and tests (`-libraryMany`): more files than a screen holds.
    static var libraryShown: [LibraryItem] {
        if ProcessInfo.processInfo.arguments.contains("-libraryPhotos") { return photos }
        guard ProcessInfo.processInfo.arguments.contains("-libraryMany") else { return libraryItems }
        return libraryItems + (1...30).map {
            LibraryItem(id: "o.many.\($0)", name: "Report \($0).pdf", kind: "document", at: now - Int64(10 + $0) * 86_400_000, size: 120_000, on: "Studio", of: "Weekly numbers")
        }
    }
    /// For pictures and tests (`-libraryPhotos`): photos to swipe through, more than the list brings at once, with a film and documents between them.
    static let photos: [LibraryItem] = (1...80).map { n in
        let kind = n == 3 ? "video" : n % 10 == 5 ? "document" : "picture"
        return LibraryItem(id: "o.photo.\(n)", name: n == 3 ? "Film 3.mp4" : kind == "document" ? "Paper \(n).pdf" : "Photo \(n).jpg", kind: kind, at: now - Int64(n) * 3_600_000, size: 2_100_000, on: "Studio", of: "Summer", session: "c1")
    }
    /// The photo of that name: its own colour, and every other one upright.
    static func photo(_ id: String) -> Data? {
        let id = id.hasPrefix("k.") ? String(id.dropFirst(2)) : id
        guard let n = id.hasPrefix("o.photo.") ? Int(id.dropFirst(8)) : nil else { return nil }
        let size = n % 2 == 0 ? CGSize(width: 900, height: 1200) : CGSize(width: 1200, height: 900), format = UIGraphicsImageRendererFormat(), hue = CGFloat(n * 37 % 100) / 100
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.7) { c in
            UIColor(hue: hue, saturation: 0.3, brightness: 0.97, alpha: 1).setFill(); c.fill(CGRect(origin: .zero, size: size))
            UIColor(white: 1, alpha: 0.9).setFill(); c.cgContext.fillEllipse(in: CGRect(x: size.width * 0.64, y: size.height * 0.16, width: 150, height: 150))
            for (from, dark) in [(0.55, 0.75), (0.72, 0.55)] {
                UIColor(hue: hue, saturation: 0.55, brightness: dark, alpha: 1).setFill()
                c.cgContext.fillEllipse(in: CGRect(x: -size.width * (from - 0.4), y: size.height * from, width: size.width * 1.5, height: size.height))
            }
        }
    }
    static let keptFiles: [KeptFile] = [
        KeptFile(id: "file_" + String(repeating: "a", count: 32), state: .ready, on: "Studio", size: 1_240_000),
        KeptFile(id: "file_" + String(repeating: "b", count: 32), state: .away, on: "Laptop"),
        KeptFile(id: "file_" + String(repeating: "c", count: 32), state: .deleted),
        KeptFile(id: "file_" + String(repeating: "d", count: 32), state: .ready, on: "Studio", size: 2_310_000),
        KeptFile(id: "file_" + String(repeating: "e", count: 32), state: .ready, on: "Laptop", size: 18_400),
    ]
    /// One file in each state its card has.
    static let fileStates: [KeptFile] = [
        KeptFile(id: "file_" + String(repeating: "1", count: 32), state: .ready, on: "Studio", size: 1_240_000),
        KeptFile(id: "file_" + String(repeating: "2", count: 32), state: .ready, on: "Studio", size: 318_000),
        KeptFile(id: "file_" + String(repeating: "3", count: 32), state: .ready, on: "Laptop", size: 48_000_000),
        KeptFile(id: "file_" + String(repeating: "4", count: 32), state: .ready, on: "Laptop", size: 96_000_000),
        KeptFile(id: "file_" + String(repeating: "5", count: 32), state: .away, on: "Laptop"),
        KeptFile(id: "file_" + String(repeating: "6", count: 32), state: .deleted),
    ]
    @MainActor static let filesComing: [String: Fetches.Coming] = [
        fileStates[2].id: .init(got: 18_000_000, size: 48_000_000),
        fileStates[3].id: .init(got: 61_000_000, size: 96_000_000, waits: true),
    ]
    static let fileStatesConversation: [ChatMessage] = [
        ChatMessage(id: "s_alpha#1", role: .user, text: "Send me everything for the trip.", at: now - 60_000),
        ChatMessage(id: "s_alpha#2", role: .bot, text: "Here it is.", at: now - 50_000, files: [
            ChatReplyFile(n: 1, name: "Trip plan.pdf", picture: false, state: "ok", size: 1_240_000, file: fileStates[0].id),
            ChatReplyFile(n: 2, name: "Tickets.pdf", picture: false, state: "ok", size: 318_000, file: fileStates[1].id),
            ChatReplyFile(n: 3, name: "Photos.zip", picture: false, state: "ok", size: 48_000_000, file: fileStates[2].id),
            ChatReplyFile(n: 4, name: "Boat ride.mp4", picture: false, state: "ok", size: 96_000_000, file: fileStates[3].id),
            ChatReplyFile(n: 5, name: "Harbour map.png", picture: false, state: "ok", file: fileStates[4].id),
            ChatReplyFile(n: 6, name: "Last year's list.txt", picture: false, state: "ok", file: fileStates[5].id),
            ChatReplyFile(n: 7, name: "Whole trip.mov", picture: false, state: "too_large"),
        ]),
    ]
    /// The small picture of the one the person sent there.
    static let smallPictures: [String: Data] = {
        let size = CGSize(width: 480, height: 360), format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let drawn = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.7) { c in
            for (colour, from, to) in [(UIColor(hue: 0.56, saturation: 0.35, brightness: 0.95, alpha: 1), 0.0, 0.55), (UIColor(hue: 0.57, saturation: 0.6, brightness: 0.6, alpha: 1), 0.55, 0.8), (UIColor(hue: 0.1, saturation: 0.35, brightness: 0.8, alpha: 1), 0.8, 1.0)] {
                colour.setFill(); c.fill(CGRect(x: 0, y: size.height * from, width: size.width, height: size.height * (to - from)))
            }
        }
        return [keptFiles[3].id: drawn]
    }()
    /// For tests (`-chatPhotos`): photos in a conversation, screens of words apart.
    static let photoConversation: [ChatMessage] = {
        let words = Array(repeating: "The light over the water is what makes it. I would take it again an hour later, when the boats are back and the wall is in the sun.", count: 5).joined(separator: "\n\n")
        var all: [ChatMessage] = []
        for n in 1...8 {
            let at: Int64 = now - Int64(100 - n) * 60_000
            let size = n % 2 == 0 ? CGSize(width: 900, height: 1200) : CGSize(width: 1200, height: 900)
            let file = ChatReplyFile(n: 1, name: "View \(n).jpg", picture: true, state: "attached", file: "o.photo.\(n)", shown: size)
            all.append(ChatMessage(id: "s_alpha#\(n * 2 - 1)", role: .user, text: "And this one. [Image #1]", at: at, files: [file]))
            all.append(ChatMessage(id: "s_alpha#\(n * 2)", role: .bot, text: words, at: at + 20_000))
        }
        return all
    }()
    static let keptConversation: [ChatMessage] = [
        ChatMessage(id: "s_alpha#1", role: .user, text: "Send me the plan, the photos and last month's list. These are the ones from before. [Image #1] [File #1]", at: now - 60_000, files: [
            ChatReplyFile(n: 1, name: "Harbour.jpg", picture: true, state: "attached", file: keptFiles[3].id, shown: CGSize(width: 1600, height: 1200)),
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
