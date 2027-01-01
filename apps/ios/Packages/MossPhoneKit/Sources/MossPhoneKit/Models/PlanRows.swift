import Foundation

// The plans on the Usage page in the desktop's words and by its rules (plugins/moss/plugins/usage/src/model/usage.ts): the windows running
// now with their bars, the last known one with its age; a window that is over as it was read; an app never read.

/// One line of the plans. Without a part it has no bar: a window that is over, or an app never read.
struct PlanRow: Identifiable, Equatable, Sendable {
    var id: String
    var title: String
    var part: Double?
    var status: String
    var detail = ""
    var note: String?
    var quiet = false
}

extension PlanUsage {
    /// A reading older than this is the last known one, and says its age.
    private static let aged: Int64 = 3_600_000
    /// From here on it is quieter, and only its age is said.
    private static let stale: Int64 = 6 * 3_600_000

    /// The fullest window first, a stale one after the fresh ones, what everybody together uses after the person's own; then the windows
    /// that are over, the latest read first; then the apps that wait for something and those never read. None when nothing was read of any app and none waits.
    func rows(now: Int64, calendar: Calendar = .current) -> [PlanRow] {
        let over = last ?? []
        let waiting = (waits ?? []).compactMap { w in
            w.words(now: now).map { (source: w.source, row: PlanRow(id: "waits-" + w.source, title: PlanWords.source(w.source), status: $0, quiet: true)) }
        }
        if readings.isEmpty && over.isEmpty && waiting.isEmpty { return [] }
        let running = readings.enumerated().filter { $0.element.usedPercent.isFinite }.map { i, r -> (row: PlanRow, everyone: Bool) in
            let age = r.readAt.map { now - $0 } ?? 0, stale = age > Self.stale
            let resets = r.resetsAt.flatMap { !stale && $0 > now ? phoneText("Resets {0}", PlanWords.relative($0, now: now)) : nil }
            let read = age > Self.aged ? r.readAt.map { phoneText("Read {0}", PlanWords.relative($0, now: now)) } : nil
            return (PlanRow(id: "\(i)", title: r.title, part: min(1, max(0, r.usedPercent / 100)),
                            status: r.usedPercent >= 100 ? phoneText("Limit reached") : phoneText("{0}% used", Int(r.usedPercent.rounded())),
                            detail: [resets, read].compactMap { $0 }.joined(separator: " · "), note: stale ? nil : r.note.map(Sealed.visible), quiet: stale),
                    r.window.hasPrefix("other:everyone"))
        }.sorted { a, b in
            if a.row.quiet != b.row.quiet { return !a.row.quiet }
            if a.everyone != b.everyone { return !a.everyone }
            return (a.row.part ?? 0) > (b.row.part ?? 0)
        }.map(\.row)
        // One that was read nobody knows when has no age to give: it is left out.
        let ended = over.filter { $0.readAt != nil && $0.usedPercent.isFinite }.sorted { $0.readAt! > $1.readAt! }.enumerated().map { i, r -> PlanRow in
            let percent = Int(r.usedPercent.rounded()), time = TimeText.divider(at: r.readAt!, now: now, calendar: calendar)
            let today = calendar.isDate(Date(timeIntervalSince1970: Double(r.readAt!) / 1000), inSameDayAs: Date(timeIntervalSince1970: Double(now) / 1000))
            return PlanRow(id: "last\(i)", title: r.title, status: today ? phoneText("{0}% at {1}", percent, time) : "\(percent)% · \(time)", quiet: true)
        }
        let never = (unread ?? []).filter { id in !waiting.contains { $0.source == id } }
        return running + ended + waiting.map(\.row) + never.map { PlanRow(id: "unread-" + $0, title: PlanWords.source($0), status: phoneText("Not read yet"), quiet: true) }
    }
}

extension PlanUsage.Wait {
    /// As a sentence; none for a reason this app doesn't know.
    func words(now: Int64) -> String? {
        if why == "not-opened" { return phoneText("macOS asks about {0} before its first start. Open it once on {1}, then its usage shows here.", PlanWords.source(source), Sealed.visible(computer)) }
        guard why == "slow", let nextAt else { return nil }
        return phoneText("{0} didn’t answer in time. MOSS asks it again {1}.", PlanWords.source(source), PlanWords.relative(max(nextAt, now + 60_000), now: now))
    }
}

extension PlanUsage.Reading {
    /// "Codex · Pro · 5-hour"; without the plan where the app names none (the engine then gives the app's own id).
    var title: String {
        let named = plan.isEmpty || plan.lowercased() == source.lowercased() ? nil : PlanWords.large(plan)
        return [PlanWords.source(source), named, PlanWords.window(window)].compactMap { $0 }.map(Sealed.visible).joined(separator: " · ")
    }
}

enum PlanWords {
    static func source(_ id: String) -> String {
        if id == "private-chats" { return phoneText("Private chats") }
        return ["moss": "MOSS", "moss-cloud": "MOSS Cloud", "codex": "Codex", "claude-code": "Claude Code", "opencode": "OpenCode", "antigravity": "Antigravity"][id] ?? Sealed.visible(id)
    }
    static func large(_ words: String) -> String { words.prefix(1).uppercased() + words.dropFirst() }

    /// A window by the engine's name for it: `five_hour`, `weekly_scoped:opus`, `other@1440`, `other:everyone, this month`.
    static func window(_ name: String) -> String {
        let parts = name.lowercased().split(separator: ":", maxSplits: 1).map(String.init), kind = parts.first ?? ""
        let scope = parts.count > 1 ? large(parts[1]) : nil
        let title: String
        switch kind {
        case "five_hour", "5h": title = phoneText("{0}-hour", 5)
        case "weekly", "weekly_scoped", "7d", "week": title = phoneText("Weekly")
        case "other@1440", "daily", "1d", "day": title = phoneText("Daily")
        case "monthly", "30d", "month": title = phoneText("Monthly")
        case "other": return scope ?? name
        default: return name
        }
        return scope.map { title + " · " + $0 } ?? title
    }

    static func relative(_ at: Int64, now: Int64) -> String {
        let f = RelativeDateTimeFormatter(); f.locale = PhoneWords.current.locale; f.unitsStyle = .full
        return f.localizedString(fromTimeInterval: Double(at - now) / 1000)
    }
}
