#if DEBUG
import Foundation

/// The world of the README's iPhone pictures (`-scenario readme`, `readmeCard`; assets/readme/): a trip planned with a bot, the session the desktop's
/// picture shows too, and a library with a few weeks in it.
extension SampleData {
    static let readmeFile = "file_" + String(repeating: "f", count: 32)

    /// The bot the app comes with (core's `default-bot.ts`): its name and its face; its id is the sample's `alpha`, as in the engine.
    static let readmeName = "MOSS"
    static let readmeFace = BotFaceSpec(shape: "tile", color: "coral", eyes: "round")

    static let readmeChat: [ChatMessage] = [
        ChatMessage(id: "s_alpha#1", role: .user, text: "Can you plan a weekend in Porto?", at: ago(900), delivery: .taken),
        ChatMessage(id: "s_alpha#2", role: .bot, text: "Yes: two nights, the museum on Saturday and dinner by the river.", at: ago(860)),
        ChatMessage(id: "s_alpha#3", role: .user, text: "Which train should I take on Friday?", at: ago(600), delivery: .taken),
        ChatMessage(id: "s_alpha#4", role: .bot, text: """
        There are three direct ones.

        | Leaves | Arrives | Price |
        |---|---|---|
        | 8:05 | 11:10 | €24 |
        | 9:35 | 12:40 | €31 |
        | 12:05 | 15:10 | €19 |

        I'd take the 9:35. You arrive in time for lunch.
        """, at: ago(560)),
        ChatMessage(id: "s_alpha#5", role: .user, text: "Good. Put it in the trip plan", at: ago(90), device: "Laptop", delivery: .taken),
        ChatMessage(id: "s_alpha#6", role: .bot, text: "Done. The museum moves to the afternoon.", at: ago(40),
                    files: [ChatReplyFile(n: 1, name: "Trip plan.pdf", picture: false, state: "ok", size: 1_240_000, file: readmeFile)]),
    ]

    static let readmeSession: [ChatMessage] = [
        ChatMessage(id: "c2#1", role: .user, text: "The orders page takes ages to open. Can you find out why, and fix it?", at: ago(600)),
        ChatMessage(id: "c2#n", role: .note, text: "Edited 3 files", at: ago(200)),
        ChatMessage(id: "c2#2", role: .agent, text: """
        It loaded every order at once, with all of its items. Now it loads the newest 50, and the rest as you scroll.

        \(fenced("root = Card([times])\ntimes = BarChart([\"Before\", \"Without items\", \"First 50\"], [Series(\"Seconds\", [4.2, 1.9, 0.6])], \"Seconds to open the page\")"))

        The tests pass. Shall I open a pull request?
        """, at: ago(120)),
    ]

    private static let readmeFiles: [(name: String, kind: String, size: Int64, of: String, days: Int64)] = [
        ("Trip plan.pdf", "document", 1_240_000, readmeName, 0), ("Page times.png", "picture", 184_000, "Faster orders page", 0), ("Harbour.jpg", "picture", 2_310_000, readmeName, 1),
        ("Budget 2027.xlsx", "sheet", 91_000, "Plan the year", 2), ("Release notes.md", "document", 5_200, "Export notes as Markdown", 3), ("Walkthrough.mp4", "video", 148_000_000, "A new header", 5),
        ("Header sketches.png", "picture", 3_400_000, "A new header", 6), ("Reading list.md", "document", 4_300, readmeName, 11),
        ("Garden beds.jpg", "picture", 2_900_000, readmeName, 13), ("Autumn review.pptx", "slides", 6_800_000, "Plan the year", 16),
    ]
    static var readmeLibrary: [LibraryItem] {
        readmeFiles.enumerated().map { n, f in
            LibraryItem(id: "o.readme.\(n)", name: f.name, kind: f.kind, at: now - f.days * 86_400_000 - Int64(n) * 60_000, size: f.size, on: n % 5 == 4 ? "Laptop" : "Studio", of: f.of)
        }
    }

    /// Whether the bot may use an app, as the engine sends it (`approvals/app-access.ts`).
    static var readmeCard: Card {
        Card.read(json: """
            {"id":"card_readme0001","kind":"tool","computer":"Studio","session":"s_alpha","bot":"alpha","origin":"bot","issuedAt":1,"expiresAt":null,"hash":"\(String(repeating: "1", count: 64))",
             "access":"app","accessRow":"opensky:com.example.calendar",
             "fields":{"title":{"type":"text","text":"Allow MOSS to use Calendar?"},"computer":{"type":"text","text":"Studio"}},
             "options":[{"id":"always","kind":"approve","label":"Always allow"},{"id":"session","kind":"approve","label":"Allow until MOSS restarts","more":true},{"id":"once","kind":"approve","label":"Allow once","more":true},{"id":"refuse","kind":"deny","label":"Deny","more":true}],
             "say":{"ask":"Allow MOSS to use Calendar?","title":"Use Calendar?","line":"MOSS wants to use this app on Studio.","labels":{"title":"Request","computer":"Environment"},"always":"Always allow counts for all bots and agents.","said":["computer","title"]}}
            """)!
    }
}
#endif
