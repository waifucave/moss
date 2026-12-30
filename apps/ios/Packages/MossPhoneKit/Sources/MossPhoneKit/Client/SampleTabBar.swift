import Foundation

// Debug only: a Release build carries no fake and no sample data (see Roots.swift `Fake`).
#if DEBUG
extension SampleData {
    /// The sample sessions with four of them running (newest first: c1, c2, c3, c4) and two with an icon of their own.
    public static var tabBarSessions: [SessionRow] {
        var rows = sessions
        let icons: [String: String] = ["c1": "bug", "c2": "rocket", "c4": "flask", "c5": "leaf", "c6": "moon"]
        for i in rows.indices {
            if ["c1", "c2", "c3", "c4"].contains(rows[i].id) { rows[i].status = .prompting }
            rows[i].icon = icons[rows[i].id]
        }
        return rows
    }

    /// Names too long for their rows (`-scenario longNames`): two bots and three sessions.
    public static let longNameBots: [Bot] = [
        Bot(id: "longbot", name: "Quarterly Receipts And Travel Planning Helper", model: "fireworks/kimi-k3", face: BotFaceSpec(color: "sky"), state: .idle, computer: computerName, mainSession: "s_longbot"),
        Bot(id: "longbot2", name: "Marlowe The Keeper Of Every Archive", face: nil, state: .idle, computer: computerName, mainSession: "s_longbot2"),
    ]
    public static let longNameSummaries: [BotSummary] = [
        BotSummary(id: "longbot", last: .init(text: "Three receipts are still missing a date.", from: .bot, at: ago(300)), unread: true),
        BotSummary(id: "longbot2", last: .init(text: "Filed.", from: .bot, at: ago(900)), unread: false),
    ]
    public static let longNameSessions: [SessionRow] = [
        SessionRow(id: "ln1", computer: computerName, title: "Move the whole settings page to the new form component and delete the old form folder afterwards", status: .prompting,
                   startedAt: ago(1500), updatedAt: ago(30), backend: "claude-code", model: "claude-opus", root: "home/Studio/moss", branch: "lane/settings-form-with-a-long-branch-name", icon: "bug"),
        SessionRow(id: "ln2", computer: computerName, title: "Why does the pairing test fail one run in five on a busy runner", status: .prompting,
                   startedAt: ago(1400), updatedAt: ago(60), backend: "codex", model: "gpt-5-codex", root: "home/Studio/moss", icon: "rocket"),
        SessionRow(id: "ln-ar", computer: computerName, title: "مراجعة التغييرات في الملفات وإعداد تقرير مفصل عن نتائج الاختبارات في كل بيئة قبل نشر الإصدار الجديد", status: .idle, startedAt: ago(1600), updatedAt: ago(1200), backend: "codex", model: "gpt-5-codex", root: "home/Studio/moss"),
        SessionRow(id: "ln3", computer: "Mac mini", title: "A short one", status: .idle, startedAt: ago(5000), updatedAt: ago(4000), backend: "gemini", model: "gemini-pro", root: "home/Mac mini/tools"),
    ]
    /// The bar the person made for the long-names picture.
    static let longNameBar = ["ln1", "ln2", "ln3", "c1"]

    static let otherComputers = ["Studio", "Laptop", "Mac mini"]
    private static let titleWords = ["Fix the flaky test", "Move the settings page", "Read the failing build log", "Rename the helper", "Trim the install script",
                                     "Add a test for pairing", "Check the release notes", "Rebuild the header", "Look into the slow start", "Tidy the docs"]
    private static let projects = ["moss", "website", "tools", "docs", "phone", "engine"]

    /// Many sessions on three computers (ids m1, m2, ...): a few running, the rest idle, spread over the last days.
    public static func manySessions(_ count: Int) -> [SessionRow] {
        (1...max(1, count)).map { i in
            let computer = otherComputers[i % otherComputers.count]
            let project = projects[i % projects.count]
            return SessionRow(id: "m\(i)", computer: computer, title: "\(titleWords[i % titleWords.count]) in \(project)",
                              status: i % 13 == 0 ? .prompting : .idle, startedAt: ago(Int64(40_000 + i * 3_000)), updatedAt: ago(Int64(8_000 + i * 2_500)),
                              backend: ["claude-code", "codex", "gemini", "opencode"][i % 4], model: "kimi-k3", root: "home/\(computer)/\(project)", branch: i % 3 == 0 ? "lane/\(project)-\(i)" : nil, icon: i == 1 ? "chart" : nil)
        }
    }
}
#endif
