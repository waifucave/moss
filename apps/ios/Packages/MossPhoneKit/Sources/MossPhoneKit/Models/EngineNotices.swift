import Foundation

/// The words of the engine's notices list: the desktop's `NOTICE_WORDS` (`apps/moss/src/shared/view.ts`), in one place.
/// A row of `NoticesTests` reads that file, so a word cannot drift. `{}` is where a count goes.
public enum NoticeWords {
    public static let row = "Notices"
    public static let title = "From MOSS"
    public static let dismiss = "Dismiss"
    public static let dismissAll = "Dismiss all"
    public static let repeatsTemplate = "said {} times"
    public static let moreTemplate = "and {} more"
    public static let unseenTemplate = "{} unseen"

    public static func repeats(_ n: Int) -> String { phoneText(repeatsTemplate.replacingOccurrences(of: "{}", with: "{0}"), n) }
    public static func more(_ n: Int) -> String { phoneText(moreTemplate.replacingOccurrences(of: "{}", with: "{0}"), n) }
    public static func unseen(_ n: Int) -> String { phoneText(unseenTemplate.replacingOccurrences(of: "{}", with: "{0}"), n) }
}

/// The most notices the engine keeps (`NOTICES_MAX`).
public let noticesMax = 200

/// One notice the engine has for the person (`notices.list`, `notice_changed`), as the desktop draws it: the engine's sentence,
/// then the names it is about (`names`: each in quotes, cut in the middle at 40, joined by " · "; the core makes it).
/// One of the engine's own sentences by its key and the names in it (`NoticeCatalog.told`).
public struct Told: Hashable, Sendable {
    public var key: String
    public var names: [String: String]
    public init(key: String, names: [String: String] = [:]) { self.key = key; self.names = names }
}

public struct EngineNotice: Identifiable, Hashable, Sendable {
    public var id: String
    public var text: String
    public var names: String?
    /// How many more of the same kind from the same computer were folded into this one.
    public var more: Int?
    public var first: Int64
    public var at: Int64
    /// How many times it was said (1 for once).
    public var count: Int
    public var seen: Bool
    /// What a bot can't say itself, a card in its chat too: `text` is its few words, `said` the sentence under them.
    public var warning: ChatMessage.Warning?
    public var said: String?
    /// The keys of `text` and `said`, where the engine sends them.
    public var told: Told?
    public var toldSaid: Told?
    public static func warning(_ warning: ChatMessage.Warning, id: String, title: String, said: String, at: Int64) -> EngineNotice {
        var n = EngineNotice(id: id, text: title, first: at, at: at)
        n.warning = warning; n.said = said
        return n
    }
    public init(id: String, text: String, names: String? = nil, more: Int? = nil, first: Int64 = 0, at: Int64 = 0, count: Int = 1, seen: Bool = false) {
        self.id = id; self.text = text; self.names = names; self.more = more; self.first = first; self.at = at; self.count = count; self.seen = seen
    }

    /// The small line under the sentence: the names, "said N times" when more than once, "and N more" when folded; nil for none.
    public var detail: String? {
        var parts: [String] = []
        if let names { parts.append(names) }
        if count > 1 { parts.append(NoticeWords.repeats(count)) }
        if let more, more > 0 { parts.append(NoticeWords.more(more)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

public extension Array where Element == EngineNotice {
    /// Warnings before what MOSS has to say otherwise.
    internal var warningsFirst: [EngineNotice] { filter { $0.warning != nil } + filter { $0.warning == nil } }
    /// The list after a `notice_changed`: `gone` removes them by id; otherwise each replaces its own or is added. Newest first.
    func applying(_ changed: [EngineNotice], gone: Bool) -> [EngineNotice] {
        let ids = Set(changed.map(\.id))
        let kept = filter { !ids.contains($0.id) }
        if gone { return kept }
        return Array((changed + kept).enumerated().sorted { ($0.element.at, $1.offset) > ($1.element.at, $0.offset) }.map(\.element).prefix(noticesMax))
    }
}
