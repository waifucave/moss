import Foundation
import Observation

/// What is new to the person in a coding session, as on the desktop (`fresh.tsx`): the line "New" stands before the first thing that came
/// since they last saw the end, and the way down counts the answers they haven't read. How far they have seen the session is the
/// session's own (`SessionRow.seen`), so every device agrees; what they read past that is this visit's.
struct FreshMarks {
    /// A row of the conversation. `seq`: its place in the log; `nil` for one that has none of its own (a thinking block).
    struct Row {
        var id: String
        var seq: Int64?
        var mine = false
        var reply = false
    }
    struct Shown: Equatable {
        /// The row the line stands before.
        var line: String?
        /// The answers not read yet, and the first new row.
        var count = 0
        var next: String?
    }

    private var opened = false
    /// Seen to here: the end as it was when they last looked at it.
    private(set) var end: Int64 = -1
    /// Read to here since: the last row that came into view.
    private var read: Int64 = -1
    /// The person's own last message.
    private var wrote: Int64 = -1
    /// What `end` was as something new came: the line stands after it.
    private var line: Int64?
    /// What they looked at the end of here, and what of it was told.
    private var looked: Int64 = -1
    private var told: Int64 = -1

    mutating func settle(_ rows: [Row], seen: Int64?, atEnd: Bool) {
        guard let newest = rows.compactMap(\.seq).max() else { return }
        let own = rows.compactMap { $0.mine ? $0.seq : nil }.max() ?? -1
        let known = max(seen ?? -1, told)
        if !opened {
            opened = true
            // Opened for the first time (or an older environment, which doesn't keep it): nothing is marked.
            end = known < 0 ? newest : known
            read = end; wrote = own
            line = Self.first(rows, after: end) == nil ? nil : end
        }
        // They wrote, or saw more of it on another device: what was marked is behind them.
        let beyond = max(known, own > wrote ? own : -1)
        wrote = max(wrote, own)
        if beyond > end { end = beyond; read = max(read, beyond); line = nil }
        if atEnd { end = newest; read = newest; looked = newest }
        else if Self.first(rows, after: end) != nil { line = end }
    }

    /// A row came into view.
    mutating func sees(_ seq: Int64) { if opened { read = max(read, seq) } }

    /// What is to be told now, once.
    mutating func tells(seen: Int64?) -> Int64? {
        guard looked > max(told, seen ?? -1) else { return nil }
        told = looked
        return looked
    }
    /// It didn't go: it is told again.
    mutating func untold(_ upTo: Int64) { if told == upTo { told = -1 } }
    /// The visit is over: the next one begins from what was seen.
    mutating func leaves() { opened = false; line = nil; looked = -1 }

    func shown(_ rows: [Row], hasEarlier: Bool) -> Shown {
        guard opened else { return Shown() }
        var out = Shown(count: rows.count(where: { $0.reply && ($0.seq ?? -1) > read }), next: Self.first(rows, after: read).map { rows[$0].id })
        // With the pages before it not read yet, the line's place isn't known.
        if let line, !hasEarlier || rows.contains(where: { ($0.seq ?? .max) <= line }) { out.line = Self.first(rows, after: line).map { rows[$0].id } }
        return out
    }

    /// The first row that came after `seq`, never the person's own; one with no place of its own that stands right before it came with it.
    private static func first(_ rows: [Row], after seq: Int64) -> Int? {
        guard var i = rows.firstIndex(where: { !$0.mine && ($0.seq ?? -1) > seq }) else { return nil }
        while i > 0, rows[i - 1].seq == nil, !rows[i - 1].mine { i -= 1 }
        return i
    }
}

extension FreshMarks.Row {
    init(_ m: ChatMessage) {
        id = m.rowID
        seq = EarlierShown.seq(ofMessage: m.id).flatMap { EarlierShown.isShown($0) ? nil : $0 }
        mine = m.role == .user
        // The session's own answers: another agent's report has a title.
        reply = m.role == .agent && m.title == nil && (!m.files.isEmpty || !m.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
}

/// The marks of one open coding session, and the telling of what was seen.
@MainActor @Observable
final class SessionFresh {
    private(set) var shown = FreshMarks.Shown()
    /// Rows past this place may be new: only they are watched for coming into view.
    private(set) var floor = Int64.max
    /// How far the person has seen the session, as the environment says it.
    @ObservationIgnored private(set) var seen: Int64?
    @ObservationIgnored private var marks = FreshMarks()
    @ObservationIgnored private var rows: [FreshMarks.Row] = []
    @ObservationIgnored private var hasEarlier = false
    @ObservationIgnored private var here = false
    /// The places of the rows in view that may be new: read once the person has the conversation before them.
    @ObservationIgnored private var inView: Set<Int64> = []
    @ObservationIgnored private let tell: (Int64) async throws -> Void

    init(seen: Int64?, tell: @escaping (Int64) async throws -> Void) { self.seen = seen; self.tell = tell }

    /// The conversation as it stands: `here`, the person has it before them; `atEnd`, at its end. What they saw is told once the work is done.
    func look(_ messages: [ChatMessage], hasEarlier: Bool, running: Bool, here: Bool, atEnd: Bool) {
        rows = messages.map(FreshMarks.Row.init)
        self.hasEarlier = hasEarlier
        self.here = here
        marks.settle(rows, seen: seen, atEnd: here && atEnd)
        if here, let last = inView.max() { marks.sees(last) }
        draw()
        // Away: what they saw is said now, not only once the work is done.
        if !running || !here { say() }
    }
    /// The environment says how far it was seen, on any device.
    func saw(_ upTo: Int64?) {
        guard let upTo, upTo > seen ?? -1 else { return }
        seen = upTo
        guard !rows.isEmpty else { return }
        marks.settle(rows, seen: seen, atEnd: false)
        draw()
    }
    /// A row came into view, or went out of it.
    func sees(_ seq: Int64, inView now: Bool = true) {
        if now { inView.insert(seq) } else { inView.remove(seq) }
        guard here, now else { return }
        marks.sees(seq)
        draw()
    }
    /// The conversation is left.
    func leaves() { say(); marks.leaves(); rows = []; inView = []; draw() }

    private func draw() {
        let now = marks.shown(rows, hasEarlier: hasEarlier)
        if now != shown { shown = now }
        if floor == .max, marks.end >= 0 { floor = marks.end }
    }
    private func say() {
        guard let upTo = marks.tells(seen: seen) else { return }
        Task { do { try await tell(upTo) } catch { marks.untold(upTo) } }
    }
}
