import Foundation

extension ChatMessage.Warning {
    /// The engine's own word for it, which names its sentences in `NoticeCatalog`.
    var code: String {
        switch self {
        case .internet: "waiting_for_internet"
        case .localModel: "local_model"
        case .allowance: "waiting_for_allowance"
        case .plan: "plan"
        case .modelEnded: "model_ended"
        }
    }
}

extension PhoneWords {
    /// What a bot can't say itself, in the person's language: the engine's sentence is known by its fixed parts, and a name or a time between them is taken over.
    /// One this build doesn't know stays as it came.
    func notice(_ code: String?, _ message: String) -> String {
        guard language == "ja", let code, let patterns = NoticeCatalog.patterns[code] else { return message }
        for pattern in patterns {
            guard let values = Self.values(of: pattern, in: message) else { continue }
            return text(pattern, values.map { timeWords($0) })
        }
        return message
    }

    /// What the engine tells by itself, by its key and the names in it. An engine that sends no key, or one this build doesn't know: by the sentence.
    func told(_ told: Told?, _ message: String, _ code: String? = nil) -> String {
        guard language == "ja", let told, let known = NoticeCatalog.told[told.key] else { return notice(code, message) }
        // What stands for a name can be a sentence too (where a file was put away from).
        return text(known.0, known.1.map { name in told.names[name].map { $0.contains(" ") ? timeWords(text($0)) : $0 } ?? "" })
    }

    /// What stands in a pattern's numbered slots, or nothing where the sentence is another one.
    static func values(of pattern: String, in said: String) -> [String]? {
        var parts = [""], rest = Substring(pattern)
        while let slot = rest.firstMatch(of: #/\{\d\}/#) {
            parts[parts.count - 1] = String(rest[..<slot.range.lowerBound])
            rest = rest[slot.range.upperBound...]
            parts.append("")
        }
        parts[parts.count - 1] = String(rest)
        guard said.hasPrefix(parts[0]) else { return nil }
        var values: [String] = [], left = said.dropFirst(parts[0].count)
        for (i, part) in parts.enumerated().dropFirst() {
            let last = i == parts.count - 1
            guard let at = last ? (left.hasSuffix(part) ? left.index(left.endIndex, offsetBy: -part.count) : nil) : left.range(of: part)?.lowerBound,
                  at > left.startIndex else { return nil }
            values.append(String(left[..<at]))
            left = left[at...].dropFirst(part.count)
        }
        return left.isEmpty ? values : nil
    }

    /// The engine's words for a time: "tomorrow at 01:00", "1 January", "Thu, 1 Jan 2026, 18:00".
    private func timeWords(_ said: String) -> String {
        if let m = said.wholeMatch(of: #/tomorrow at (\d\d:\d\d)/#) { return text("tomorrow at {0}", [String(m.1)]) }
        let months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
        func date(_ day: Substring, _ month: Int?) -> String? {
            guard let month, let day = Int(day), let date = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2024, month: month + 1, day: day)) else { return nil }
            return date.formatted(.dateTime.month(.wide).day().locale(Locale(identifier: language)))
        }
        if let m = said.wholeMatch(of: #/[A-Z][a-z]+, (\d{1,2}) ([A-Z][a-z]{2})[a-z]? \d{4}, (\d\d:\d\d)/#) {
            return date(m.1, months.firstIndex { $0.hasPrefix(m.2) }).map { "\($0) \(m.3)" } ?? said
        }
        guard let m = said.wholeMatch(of: #/(\d{1,2}) ([A-Z][a-z]+)/#) else { return said }
        return date(m.1, months.firstIndex(of: String(m.2))) ?? said
    }
}
