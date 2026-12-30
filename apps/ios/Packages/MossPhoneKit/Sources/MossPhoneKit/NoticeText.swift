import Foundation

extension ChatMessage.Warning {
    /// The engine's own word for it, which names its sentences in `NoticeCatalog`. A plan's are said as they come.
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

    /// The engine's words for a time: "tomorrow at 01:00", "1 January".
    private func timeWords(_ said: String) -> String {
        if let m = said.wholeMatch(of: #/tomorrow at (\d\d:\d\d)/#) { return text("tomorrow at {0}", [String(m.1)]) }
        let months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
        guard let m = said.wholeMatch(of: #/(\d{1,2}) ([A-Z][a-z]+)/#), let month = months.firstIndex(of: String(m.2)), let day = Int(m.1),
              let date = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2024, month: month + 1, day: day)) else { return said }
        return date.formatted(.dateTime.month(.wide).day().locale(Locale(identifier: language)))
    }
}
