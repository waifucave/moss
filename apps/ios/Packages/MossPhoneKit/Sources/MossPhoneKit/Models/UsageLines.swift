import Foundation

// What was used, on the Usage page in the desktop's words and by its rules (plugins/moss/plugins/usage/src/model/usage.ts), as Android's
// `UsageLines.kt`: over a period, all together and by what it was for.

/// What the page adds up by. The desktop's four first; a day's and a session's are the phones' own.
enum UsageSplit: String, CaseIterable, Sendable {
    case source, model, bot, computer, day, session
    var title: String { self == .computer ? phoneText("Environment") : phoneText(rawValue.capitalized) }
}

/// The periods, in days; 0 is all there is.
enum UsagePeriod {
    static let all = [1, 7, 30, 0]
    /// Each by its own words: "{0} days" is a date's day in Japanese.
    static func title(_ days: Int) -> String { days == 0 ? phoneText("All time") : days == 1 ? phoneText("24 hours") : days == 7 ? phoneText("7 days") : phoneText("30 days") }
    static func from(_ days: Int, until: Int64) -> Int64 { days == 0 ? 0 : max(0, until - Int64(days) * 86_400_000) }
}

/// What the bars and the shares count.
enum UsageMeasure: String, CaseIterable, Sendable {
    case cost, tokens
    var title: String { phoneText(rawValue.capitalized) }
    /// Over the bars. `basis`: whose figure their costs are.
    func perDay(_ basis: CostBasis?) -> String { self == .tokens ? phoneText("Tokens per day") : basis == .estimated ? phoneText("Estimated cost per day") : phoneText("Cost per day") }
}

/// Whose figure a cost is: MOSS's own, reckoned from a price list, the provider's, or some of each. None where nothing was paid, or nobody knows.
enum CostBasis: Sendable {
    case estimated, partly, reported
    var title: String { self == .estimated ? phoneText("Estimated cost") : self == .partly ? phoneText("Partly estimated") : phoneText("Cost") }
}

/// A day of the person's own, for its bar.
struct UsageDay: Identifiable, Equatable, Sendable {
    /// `2026-11-25`.
    var key: String
    /// "Nov 25".
    var date: String
    var value: Double
    /// "$1.20", "34k tokens".
    var amount: String
    var id: String { key }
    var words: String { phoneText("{0}: {1}", date, amount) }
}

/// One line of it.
struct UsageLine: Identifiable, Equatable, Sendable {
    var id: String
    var title: String
    var words: String
    /// Its part of all of it, in percent.
    var share: Int
    /// What a bot did by itself, under the bot's own line.
    var own = false
    var service = false
    /// How fast a model answers.
    var speed: String?
}

extension UsageTotals.Speed {
    /// "62 tokens a second · first word after 1.4 s · 120 answers"; without a speed, or a wait, what there is.
    var words: String {
        // One digit after the point where the figure is small, none where it is worth nothing.
        func amount(_ n: Double) -> String { n.formatted(.number.locale(Locale(identifier: "en_US")).precision(.fractionLength(0...(n < 9.95 ? 1 : 0)))) }
        var parts: [String] = []
        if let tokensPerSecond {
            let speed = amount(tokensPerSecond)
            parts.append(speed == "1" ? phoneText("1 token a second") : phoneText("{0} tokens a second", speed))
        }
        if let firstWordMs { parts.append(phoneText("first word after {0} s", amount(Double(max(100, firstWordMs)) / 1000))) }
        parts.append(answers == 1 ? phoneText("1 answer") : phoneText("{0} answers", amount(Double(answers))))
        return parts.joined(separator: " · ")
    }
}

extension UsageTotals.Total {
    fileprivate var tokens: Int64 { inputTokens + outputTokens }
    /// "1.2M in · 34k out".
    var tokenWords: String { phoneText("{0} in · {1} out", UsageWords.compact(inputTokens), UsageWords.compact(outputTokens)) }
    /// A sum, that it was free, that it comes with a plan, or that nobody knows its price.
    var costWords: String { costUsd == 0 && tokens > 0 ? phoneText("Free of charge") : costUsd.map(UsageWords.money) ?? (inPlan == true ? phoneText("In your plan") : phoneText("Not priced")) }
    var basis: CostBasis? {
        guard let costUsd, costUsd > 0 else { return nil }
        let told = reportedUsd ?? 0
        return told >= costUsd - 1e-9 ? .reported : told > 0 ? .partly : .estimated
    }
    /// The cost with its name, where it stands without one: "Estimated cost $3.10", "$3.10, partly estimated"; a reported one is the sum.
    var namedCost: String {
        switch basis {
        case .estimated: phoneText("Estimated cost {0}", costWords)
        case .partly: phoneText("{0}, partly estimated", costWords)
        default: costWords
        }
    }
    var words: String { tokenWords + " · " + namedCost }
    fileprivate func value(_ by: UsageMeasure) -> Double { by == .cost ? costUsd ?? 0 : Double(tokens) }
    fileprivate func amount(_ by: UsageMeasure) -> String { by == .tokens ? phoneText("{0} tokens", UsageWords.compact(tokens)) : costWords }
}

extension UsageTotals {
    /// All together. `partly`: some of it has no known price, so the cost is at least this.
    var sum: (total: Total, partly: Bool) { Self.together(groups, key: "") }

    /// Where all of it was free, or came with a plan, the cost draws no bars and shares of 0: how much was used says something. `models`: the same use by model.
    func drawn(_ by: UsageMeasure, models: UsageTotals? = nil) -> UsageMeasure {
        let all = (models ?? self).sum.total
        return by == .cost && (all.costUsd == 0 || all.inPlan == true) ? .tokens : by
    }

    /// All together in the words of what is asked for: large, beside it, and what the cost leaves out. Told from `models`, the same use by model,
    /// whatever the lines are by: a model has a price or none, so only these say whether the sum is all of it.
    func headline(_ by: UsageMeasure) -> (large: String, beside: String, note: String?) {
        headline(by, models: self)
    }

    func headline(_ by: UsageMeasure, models: UsageTotals?) -> (large: String, beside: String, note: String?) {
        let missing = !groups.isEmpty && models?.groups.isEmpty != false
        let (amount, partly) = (missing ? self : (models ?? self)).sum
        let total = missing && (amount.costUsd == 0 || amount.inPlan == true) ? Total(key: amount.key, inputTokens: amount.inputTokens, outputTokens: amount.outputTokens, costUsd: nil) : amount
        let note = missing ? phoneText("Cost is incomplete. Usage by model couldn’t be loaded.") : partly ? phoneText("Some of it is not priced: the cost is at least this") : nil
        guard by == .tokens else { return (total.costWords, total.basis.map { $0.title + " · " + total.tokenWords } ?? total.tokenWords, note) }
        return (total.amount(.tokens), total.costUsd == nil && total.inPlan != true ? total.tokenWords : total.words, note)
    }

    /// Of totals by day: every day of the person's own (`zone`, the one they were asked for) from `from` to `to`, one without use at 0, oldest first; the
    /// latest sixty at most, so that all time still draws bars one can tell apart.
    func days(from: Int64, to: Int64, by measure: UsageMeasure, zone: TimeZone = .current, most: Int = 60) -> [UsageDay] {
        let used = Dictionary(groups.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = zone
        let words = Date.FormatStyle(locale: PhoneWords.current.locale, timeZone: zone).month(.abbreviated).day()
        let first = calendar.startOfDay(for: Date(timeIntervalSince1970: Double(from) / 1000))
        var day = calendar.startOfDay(for: Date(timeIntervalSince1970: Double(to) / 1000)), found: [UsageDay] = []
        // One name over the bars says it for all of them, or each says its own.
        let mixed = sum.total.basis == .partly
        while day >= first, found.count < most {
            let part = calendar.dateComponents([.year, .month, .day], from: day)
            let key = String(format: "%04d-%02d-%02d", part.year ?? 0, part.month ?? 0, part.day ?? 0)
            let total = used[key] ?? Total(key: key, inputTokens: 0, outputTokens: 0, costUsd: 0)
            found.append(UsageDay(key: key, date: day.formatted(words), value: total.value(measure), amount: measure == .cost && mixed ? total.namedCost : total.amount(measure)))
            guard let before = calendar.date(byAdding: .day, value: -1, to: day) else { break }
            day = calendar.startOfDay(for: before)
        }
        return found.reversed()
    }

    private static func together(_ groups: [Total], key: String) -> (total: Total, partly: Bool) {
        let priced = groups.compactMap(\.costUsd)
        let unpriced = groups.contains { $0.costUsd == nil && $0.inPlan != true }, planned = groups.contains { $0.costUsd == nil && $0.inPlan == true }
        var cost: Double? = priced.isEmpty ? nil : priced.reduce(0, +)
        // Free use beside use without a price: 0 would say it was all free.
        if cost == 0, unpriced || planned { cost = nil }
        return (Total(key: key, inputTokens: groups.reduce(0) { $0 + $1.inputTokens }, outputTokens: groups.reduce(0) { $0 + $1.outputTokens }, costUsd: cost,
                      reportedUsd: cost == nil || !groups.contains { $0.reportedUsd != nil } ? nil : groups.reduce(0) { $0 + ($1.reportedUsd ?? 0) },
                      inPlan: cost == nil && planned && !unpriced ? true : nil), cost != nil && unpriced)
    }

    /// The largest first by `drawn`, a day's latest first; the rest past the limit as one line. `names`: the bots' or the
    /// sessions' names by their ids. `own`: what each bot did by itself.
    func lines(by split: UsageSplit, drawn: UsageMeasure = .cost, names: [String: String] = [:], own: [String: Total] = [:], services: [String: [Total]] = [:]) -> [UsageLine] {
        let limit = split == .day ? 60 : 8
        let sorted = groups.sorted { a, b in
            split == .day ? a.key > b.key : (b.value(drawn), b.tokens, a.key) < (a.value(drawn), a.tokens, b.key)
        }
        let all = groups.reduce(0) { $0 + $1.value(drawn) }
        func share(_ value: Double) -> Int { all > 0 ? Int((value / all * 100).rounded()) : 0 }
        let shown = sorted.count > limit ? Array(sorted[..<(limit - 1)]) : sorted
        var lines = shown.flatMap { total -> [UsageLine] in
            let line = UsageLine(id: total.key, title: Self.title(total.key, split, names), words: total.words, share: share(total.value(drawn)), speed: split == .model ? total.speed?.words : nil)
            var rows = [line]
            if split == .bot, let mine = own[total.key] {
                rows.append(UsageLine(id: total.key + "\u{0}own", title: phoneText("On its own"), words: mine.words, share: share(mine.value(drawn)), own: true))
            }
            if split == .bot || split == .session {
                let parts = (services[total.key] ?? []).filter { $0.key.hasPrefix("service:") || $0.key.hasPrefix("unpriced:") }
                let charges = Dictionary(grouping: parts) { String($0.key.drop(while: { $0 != ":" })) }
                for key in charges.keys.sorted() {
                    let part = Self.together(charges[key] ?? [], key: key)
                    rows.append(UsageLine(id: total.key + "\u{0}" + key, title: Self.title("service" + key, .model, names), words: part.total.namedCost + (part.partly ? " + ?" : ""), share: share(part.total.value(drawn)), service: true))
                }
            }
            return rows
        }
        if sorted.count > limit {
            let rest = Array(sorted[(limit - 1)...])
            lines.append(UsageLine(id: "\u{0}rest", title: phoneText("{0} others", rest.count), words: Self.together(rest, key: "").total.words, share: share(rest.reduce(0) { $0 + $1.value(drawn) })))
        }
        return lines
    }

    private static func title(_ key: String, _ split: UsageSplit, _ names: [String: String]) -> String {
        switch split {
        case .source: return PlanWords.source(key)
        case .model where key.hasPrefix("service:") || key.hasPrefix("unpriced:"):
            let label = String(key.drop(while: { $0 != ":" }).dropFirst())
            return label == "Voice" ? phoneText("Voice") : Sealed.visible(label)
        case .bot: return key == "-" ? phoneText("No bot") : Sealed.visible(names[key] ?? key)
        case .session: return key == "-" ? phoneText("No session") : key == "private-chats" ? phoneText("Private chats") : Sealed.visible(names[key] ?? key)
        default: return key == "-" || key == "unknown" ? phoneText("Unknown") : Sealed.visible(key)
        }
    }
}

enum UsageWords {
    /// 950, 1.2k, 34k, 1.2M; in Japanese by ten thousands. Cut down, never up.
    static func compact(_ n: Int64, language: String = PhoneWords.current.language) -> String {
        let units: [(Double, String)] = language == "ja" ? [(1e12, "兆"), (1e8, "億"), (1e4, "万")] : [(1e9, "B"), (1e6, "M"), (1e3, "k")]
        let v = Double(max(0, n))
        guard let (size, unit) = units.first(where: { v >= $0.0 }) else { return String(max(0, n)) }
        let tenths = Int((v / size * 10).rounded(.down))
        return (tenths >= 100 || tenths % 10 == 0 ? String(tenths / 10) : "\(tenths / 10).\(tenths % 10)") + unit
    }

    /// $0.42, <$0.01, $1,234: US dollars, which is what the providers price in.
    static func money(_ usd: Double) -> String {
        if usd == 0 { return "$0" }
        if usd < 0.01 { return "<$0.01" }
        return "$" + usd.formatted(.number.locale(Locale(identifier: "en_US")).precision(.fractionLength(usd < 1000 ? 2 : 0)))
    }
}
