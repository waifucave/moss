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
