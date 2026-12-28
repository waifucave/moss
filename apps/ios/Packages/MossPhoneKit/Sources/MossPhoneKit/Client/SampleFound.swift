#if DEBUG
import UIKit

/// Pictures, files and links in the sample conversations, for looking at the search's tabs.
extension SampleData {
    /// A small drawn landscape, as the engine sends a picture's preview (base64 JPEG).
    static func picture(_ hue: CGFloat, night: Bool = false, tall: Bool = false, shape: CGSize? = nil) -> String {
        let size = shape ?? (tall ? CGSize(width: 240, height: 320) : CGSize(width: 320, height: 240))
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.8) { c in
            let g = c.cgContext
            let sky = [UIColor(hue: hue, saturation: night ? 0.6 : 0.28, brightness: night ? 0.28 : 0.98, alpha: 1).cgColor,
                       UIColor(hue: hue + 0.06, saturation: 0.45, brightness: night ? 0.5 : 0.94, alpha: 1).cgColor]
            if let fill = CGGradient(colorsSpace: nil, colors: sky as CFArray, locations: [0, 1]) {
                g.drawLinearGradient(fill, start: .zero, end: CGPoint(x: 0, y: size.height), options: [])
            }
            UIColor(white: 1, alpha: 0.9).setFill()
            g.fillEllipse(in: CGRect(x: size.width * 0.64, y: size.height * 0.16, width: 44, height: 44))
            for (i, top) in [0.56, 0.7, 0.84].enumerated() {
                UIColor(hue: hue + 0.1, saturation: 0.55, brightness: (night ? 0.34 : 0.74) - CGFloat(i) * 0.12, alpha: 1).setFill()
                let hill = UIBezierPath()
                hill.move(to: CGPoint(x: 0, y: size.height))
                hill.addLine(to: CGPoint(x: 0, y: size.height * top))
                let up: CGFloat = i % 2 == 0 ? -50 : 50
                hill.addCurve(to: CGPoint(x: size.width, y: size.height * top), controlPoint1: CGPoint(x: size.width * 0.3, y: size.height * top + up),
                              controlPoint2: CGPoint(x: size.width * 0.7, y: size.height * top - up))
                hill.addLine(to: CGPoint(x: size.width, y: size.height))
                hill.fill()
            }
        }.base64EncodedString()
    }

    /// What each bot sent besides its usual sample conversation, oldest first.
    static func found(for bot: String) -> [ChatMessage] {
        func shot(_ n: Int, _ name: String, _ hue: CGFloat, night: Bool = false, tall: Bool = false) -> ChatReplyFile {
            ChatReplyFile(n: n, name: name, picture: true, state: "ok", size: 240_000 + Int64(n) * 31_000, preview: picture(hue, night: night, tall: tall))
        }
        func doc(_ name: String, _ size: Int64) -> ChatReplyFile { ChatReplyFile(n: 0, name: name, picture: false, state: "ok", size: size) }
        let day: Int64 = 86_400
        switch bot {
        case "luna": return [
            ChatMessage(id: "s_luna#1", role: .user, text: "Can you put this month's receipts in one table?", at: ago(3 * day)),
            ChatMessage(id: "s_luna#2", role: .bot, text: "Here it is, with a total for each week.", at: ago(3 * day - 60), files: [doc("Receipts December.csv", 48_200)]),
            ChatMessage(id: "s_luna#3", role: .bot, text: "The hotel sent the invoice again: https://example.com/hotel/invoice-2041", at: ago(2 * day)),
            ChatMessage(id: "s_luna#4", role: .bot, text: "I scanned the two paper ones.", at: ago(day), files: [doc("Paper receipts.pdf", 1_240_000)])]
        case "juniper": return [
            ChatMessage(id: "s_juniper#1", role: .user, text: "Find us a place by the coast for the weekend.", at: ago(5 * day)),
            ChatMessage(id: "s_juniper#2", role: .bot, text: "Three with a view of the water.", at: ago(5 * day - 90),
                        files: [shot(0, "Harbour house.jpg", 0.54), shot(1, "Dune cabin.jpg", 0.08), shot(2, "Lighthouse room.jpg", 0.62, night: true)]),
            ChatMessage(id: "s_juniper#3", role: .bot, text: "The cabin can be booked at https://example.com/stays/dune-cabin and the train leaves at 9:12, see https://example.org/timetable/coast", at: ago(4 * day)),
            ChatMessage(id: "s_juniper#4", role: .bot, text: "Your tickets for the coast.", at: ago(2 * day - 500), files: [doc("Train tickets.pdf", 310_000)])]
        case "tansy": return [
            ChatMessage(id: "s_tansy#1", role: .user, text: "Try three covers for the trip album.", at: ago(6 * day)),
            ChatMessage(id: "s_tansy#2", role: .bot, text: "The second one is my favourite.", at: ago(6 * day - 200),
                        files: [shot(0, "Cover one.png", 0.92), shot(1, "Cover two.png", 0.76, night: true, tall: true), shot(2, "Cover three.png", 0.3)])]
        default: return []
        }
    }

    /// The files' own bytes, by `session#seq#n`, so that one opens.
    static var foundBytes: [String: Data] {
        var all: [String: Data] = [:]
        for bot in ["luna", "juniper", "tansy"] {
            for message in found(for: bot) {
                for file in message.files {
                    all["\(message.id)#\(file.n)"] = file.preview.flatMap { Data(base64Encoded: $0) } ?? (file.name.hasSuffix("csv") ? table : page(file.name))
                }
            }
        }
        return all
    }
    private static let table = Data("""
    Date,Place,Kind,Amount
    02 Dec,Hotel Marlow,Travel,182.40
    03 Dec,Station cafe,Food,11.20
    05 Dec,Harbour grill,Food,46.80
    08 Dec,Parking,Travel,9.50
    09 Dec,Paper shop,Office,18.00
    11 Dec,Coast train,Travel,46.20
    14 Dec,Market,Food,32.10
    17 Dec,Printer ink,Office,25.00
    19 Dec,Bakery,Food,41.40
    ,,Total,412.60
    """.utf8)
    private static func page(_ name: String) -> Data {
        let lines = name.hasPrefix("Train") ? ["City to Harbour", "Saturday 19 December", "Leaves 9:12, arrives 11:05", "Window seat 14"]
            : ["STATION CAFE", "Coffee 3.20", "Soup 8.00", "Total 11.20", "", "HARBOUR GRILL", "Fish 28.80", "Salad 12.00", "Water 6.00", "Total 46.80"]
        return UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 420, height: 560)).pdfData { c in
            c.beginPage()
            for (i, line) in lines.enumerated() {
                (line as NSString).draw(at: CGPoint(x: 40, y: 48 + CGFloat(i) * 34), withAttributes: [.font: UIFont.systemFont(ofSize: i == 0 ? 26 : 19, weight: i == 0 ? .bold : .regular), .foregroundColor: UIColor.black])
            }
        }
    }
    static let botAgents: [SessionRow] = [
        SessionRow(id: "a1", bot: "luna", computer: computerName, title: "Read the receipts into one table", status: .prompting, startedAt: ago(1800), updatedAt: ago(20), backend: "claude-code"),
        SessionRow(id: "a2", bot: "luna", computer: computerName, title: "Check the totals against the bank", status: .idle, startedAt: ago(9000), updatedAt: ago(2400), backend: "codex"),
        SessionRow(id: "a3", bot: "juniper", computer: computerName, title: "Watch the timetable for changes", status: .prompting, startedAt: ago(5000), updatedAt: ago(60), backend: "opencode"),
        SessionRow(id: "a4", bot: "luna", computer: computerName, title: "Tidy the scans folder", status: .failed, startedAt: ago(30000), updatedAt: ago(18000), backend: "opencode"),
        SessionRow(id: "a5", bot: "wren", computer: computerName, title: "Fix the broken links in the docs", status: .idle, startedAt: ago(40000), updatedAt: ago(26000), backend: "codex"),
        SessionRow(id: "a6", bot: "luna", computer: computerName, title: "Rename the invoices by date", status: .idle, startedAt: ago(90000), updatedAt: ago(86000), backend: "claude-code"),
        SessionRow(id: "a7", bot: "luna", computer: computerName, title: "Find last year's tax folder", status: .idle, startedAt: ago(190000), updatedAt: ago(180000), backend: "codex"),
    ]

    /// What the face kit makes of the sample's names that store no look.
    private static let drawn = ["luna": ("bowl", "orchid"), "juniper": ("dome", "sky"), "tansy": ("bowl", "iris"), "ember": ("bowl", "violet"), "marlow": ("loaf", "mint"), "wren": ("cup", "sky"), "fig": ("tile", "iris")]
    /// The app's sample alone: every other bot's look and settings, with Alpha's choices, so each one's page can be tried.
    static func looks(like entries: [SettingsEntry]) -> [SettingsEntry] {
        bots.filter { $0.id != "alpha" }.flatMap { bot in
            entries.filter { $0.section == "bot:alpha" }.map { e in
                let key = String(e.id.dropFirst("bot:alpha.".count))
                let now: String? = switch key {
                case "name": bot.name
                case "shape": bot.face?.shape ?? drawn[bot.id]?.0
                case "color": bot.face?.color ?? drawn[bot.id]?.1
                case "eyes": bot.face?.eyes
                case "temper": bot.face?.temper
                default: nil
                }
                return SettingsEntry(id: "bot:\(bot.id)." + key, section: "bot:" + bot.id, title: e.title.replacingOccurrences(of: "Alpha", with: bot.name), help: e.help, apps: ["moss"],
                                     kind: e.kind, choices: e.choices, value: now.map { .text($0) } ?? e.value, belongs: .bot(bot.id), change: .yes, asOf: e.asOf)
            }
        }
    }
    /// Sessions that sessions started, and one that asks (`-scenario codeNested`).
    static let nestedSessions: [SessionRow] = [
        SessionRow(id: "n1", parent: "c1", computer: computerName, title: "Read every place the words are waited for", status: .prompting, startedAt: ago(1500), updatedAt: ago(30), backend: "claude-code", root: "home/Studio/moss"),
        SessionRow(id: "n2", parent: "c1", computer: computerName, title: "Run the test fifty times", status: .idle, startedAt: ago(1400), updatedAt: ago(300), backend: "codex", root: "home/Studio/moss"),
        SessionRow(id: "n3", parent: "n1", computer: computerName, title: "Look at the old helper", status: .idle, startedAt: ago(1200), updatedAt: ago(200), backend: "claude-code", root: "home/Studio/moss"),
        SessionRow(id: "n4", parent: "c5", computer: computerName, title: "Pick the header picture", status: .idle, startedAt: ago(80000), updatedAt: ago(31000), backend: "gemini", root: "home/Studio/website", needsYou: NeedsYou(cards: 0, questions: 1)),
    ]
    static let nestedQuestion = AskQuestion(callId: "ask_nested", questions: [
        .init(text: "The header can hold one picture or slide between three. Three load slower on a phone. Which one do you want?", options: [
            .init(label: "One picture (Recommended)", detail: "The page opens fastest, and the title always reads on it."),
            .init(label: "Three that slide", detail: "Shows more of the place. They change every six seconds."),
            .init(label: "No picture", detail: "Only the title on the page's own colour."),
        ]),
        .init(text: "Where should it also show?", options: [.init(label: "The blog"), .init(label: "The shop"), .init(label: "Mails")], multiSelect: true),
    ])
}
#endif
