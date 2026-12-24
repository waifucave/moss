#if DEBUG
import Foundation

/// The world of the README's iPhone pictures (`-scenario readme`, `readmeCard`; assets/readme/): a trip planned with a bot, the session the desktop's
/// picture shows too, and a library with a few weeks in it.
extension SampleData {
    static let readmeFile = "file_" + String(repeating: "f", count: 32)

    static let readmeChat: [ChatMessage] = [
        ChatMessage(id: "s_juniper#1", role: .user, text: "Which train should I take to Porto on Friday?", at: ago(600), delivery: .taken),
        ChatMessage(id: "s_juniper#2", role: .bot, text: """
        There are three direct ones.

        | Leaves | Arrives | Price |
        |---|---|---|
        | 8:05 | 11:10 | €24 |
        | 9:35 | 12:40 | €31 |
        | 12:05 | 15:10 | €19 |

        I'd take the 9:35. You arrive in time for lunch.
        """, at: ago(560)),
        ChatMessage(id: "s_juniper#3", role: .user, text: "Good. Put it in the trip plan", at: ago(90), device: "Laptop", delivery: .taken),
        ChatMessage(id: "s_juniper#4", role: .bot, text: "Done. The museum moves to the afternoon.", at: ago(40),
                    files: [ChatReplyFile(n: 1, name: "Trip plan.pdf", picture: false, state: "ok", size: 1_240_000, file: readmeFile)]),
    ]

    static let readmeSession: [ChatMessage] = [
        ChatMessage(id: "c2#1", role: .user, text: "The orders page takes ages to open. Can you find out why, and fix it?", at: ago(600)),
        ChatMessage(id: "c2#2", role: .agent, text: """
        It loaded every order at once, with all of its items. Now it loads the newest 50, and the rest as you scroll.

        \(fenced("root = Card([times])\ntimes = BarChart([\"Orders\", \"Search\", \"One order\"], [Series(\"Before\", [4.2, 2.3, 1.1]), Series(\"Now\", [0.6, 0.7, 0.4])], \"Seconds to open\")"))

        The tests pass. Shall I open a pull request?
        """, at: ago(120)),
    ]

    private static let readmeFiles: [(name: String, kind: String, size: Int64, of: String, days: Int64)] = [
        ("Trip plan.pdf", "document", 1_240_000, "Juniper", 0), ("Page times.png", "picture", 184_000, "Faster orders page", 0), ("Harbour.jpg", "picture", 2_310_000, "Juniper", 1),
        ("Budget 2027.xlsx", "sheet", 91_000, "Plan the year", 2), ("Release notes.md", "document", 5_200, "Export notes as Markdown", 3), ("Walkthrough.mp4", "video", 148_000_000, "A new header", 5),
        ("Header sketches.png", "picture", 3_400_000, "A new header", 6), ("Shopping list.txt", "document", 1_100, "Juniper", 8), ("Reading list.md", "document", 4_300, "Juniper", 11),
        ("Garden beds.jpg", "picture", 2_900_000, "Juniper", 13), ("Autumn review.pptx", "slides", 6_800_000, "Plan the year", 16), ("Seed prices.csv", "sheet", 12_000, "Juniper", 20),
    ]
    static var readmeLibrary: [LibraryItem] {
        readmeFiles.enumerated().map { n, f in
            LibraryItem(id: "o.readme.\(n)", name: f.name, kind: f.kind, at: now - f.days * 86_400_000 - Int64(n) * 60_000, size: f.size, on: n % 5 == 4 ? "Laptop" : "Studio", of: f.of)
        }
    }

    static var readmeCard: Card {
        var card = accessCard(1, app: "Calendar", row: "opensky:com.example.calendar")
        let ask = "Allow Juniper to use Calendar?"
        card.session = "s_juniper"; card.bot = "juniper"
        card.fields["title"] = .text(ask)
        card.say = .init(ask: ask, labels: card.say?.labels ?? [:], always: card.say?.always, said: ["title", "computer"])
        return card
    }
}
#endif
