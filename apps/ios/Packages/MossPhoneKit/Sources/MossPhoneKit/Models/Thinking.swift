import Foundation

/// One reasoning block of a coding session, as its quiet row reads it (the desktop's `ThinkingRow`): the engine's title
/// (the provider's own action or note, else the engine's rule-based one), "Thinking" while it runs or "Thought" once done
/// when there is none, the time it took once done, and its text behind a press. The phone never derives a title from the
/// text. A bot's conversation has no such rows.
public struct ThinkingBlock: Hashable, Sendable {
    public var blockId: String
    /// It still streams (`thinking_delta`); the closing block (`thinking_block`) replaces it.
    public var live: Bool
    public var title: String?
    /// The block's reasoning, on the closed block only.
    public var text: String
    /// The provider kept the reasoning hidden.
    public var hidden: Bool
    /// The engine kept only the start of a long block.
    public var truncated: Bool
    public var durationMs: Int64?

    public init(blockId: String, live: Bool, title: String? = nil, text: String = "", hidden: Bool = false, truncated: Bool = false, durationMs: Int64? = nil) {
        self.blockId = blockId; self.live = live; self.title = title; self.text = text; self.hidden = hidden; self.truncated = truncated; self.durationMs = durationMs
    }

    public static let running = "Thinking"
    public static let done = "Thought"
    public static let hiddenText = "The provider kept this reasoning hidden."
    public static let truncatedText = "Cut short: the rest was too long to keep."
    public static func doneFor(_ duration: String) -> String { "Thought it through · \(duration)" }

    /// A block's row is one row by its block id, live and closed, on a page and heard (a live event's seq is not its own).
    public static func messageID(session: String, block: String) -> String { "\(session)#thinking:\(block)" }

    /// Whether the row shows as running: a live block in a turn that runs. A block whose turn ended without closing reads as done.
    public func isRunning(turnRunning: Bool) -> Bool { live && turnRunning }

    /// What the row says.
    public func label(turnRunning: Bool) -> String {
        let running = isRunning(turnRunning: turnRunning)
        if let t = title?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
            return running || durationMs == nil ? t : "\(t) · \(Self.duration(durationMs!))"
        }
        if running { return Self.running }
        return durationMs.map { Self.doneFor(Self.duration($0)) } ?? Self.done
    }

    /// Whether a press opens it: done, and with text to show (or hidden, which says so).
    public func canOpen(turnRunning: Bool) -> Bool {
        !isRunning(turnRunning: turnRunning) && (hidden || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    /// What an opened row shows.
    public var body: String {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return hidden || t.isEmpty ? Self.hiddenText : t
    }

    /// What is held, with a newer event of the same block: the closing block replaces a live one (keeping the title it had
    /// when the block names none); a live event updates a live one's title (absent: unchanged) and kind; anything after
    /// the block closed changes nothing.
    public func merged(with newer: ThinkingBlock) -> ThinkingBlock {
        if !live && newer.live { return self }
        var out = newer.live ? self : newer
        out.title = newer.title ?? title
        if newer.live { out.hidden = newer.hidden }
        return out
    }

    /// "12s", "3 min", "1 h 5 min": the desktop's.
    public static func duration(_ ms: Int64) -> String {
        let minute: Int64 = 60_000, hour = 60 * minute
        if ms < minute { return "\(max(1, Int64((Double(ms) / 1000).rounded())))s" }
        if ms < hour { return "\(Int64((Double(ms) / Double(minute)).rounded())) min" }
        let h = ms / hour
        let m = Int64((Double(ms - h * hour) / Double(minute)).rounded())
        return m == 0 ? "\(h) h" : "\(h) h \(m) min"
    }
}
