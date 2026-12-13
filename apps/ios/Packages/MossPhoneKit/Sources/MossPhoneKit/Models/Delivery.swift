import Foundation

/// What a person must see on their own message when it waits for the next turn or was dropped (the desktop's
/// `conversation/client/project.ts` and `messages/DeliveryMark.tsx`). The four words live here, in one place.
public enum DeliveryWords {
    public static let queued = "Queued"
    public static let notDelivered = "Not delivered"
    public static let notRun = "Not run"
    public static let interrupted = "Interrupted"
    /// The engine's `why` when the person's Stop dropped a queued message (`STOPPED_BEFORE_RUN_WHY`, protocol `sessions.ts`).
    public static let stoppedBeforeRunWhy = "you pressed Stop before this ran"
    /// The phone's own wording after "Not run: " for that one why.
    public static let stoppedBeforeRunText = "you pressed Stop before it ran"
    /// "Codex wasn't started: <reason>" (a bot's agent start the engine refused).
    public static func agentNotStarted(backend: String, reason: String) -> String { "\(backend) wasn't started: \(reason)" }
}

/// A mark on the person's own message: it waits for the next turn, or it was dropped. No mark: nothing is drawn.
public enum Delivery: Hashable, Sendable {
    case queued
    case notDelivered(why: String?)

    /// The words in danger tone ("Not delivered", "Not run"); `nil` for Queued.
    public var word: String? {
        switch self {
        case .queued: return nil
        case .notDelivered(let why): return why == DeliveryWords.stoppedBeforeRunWhy ? DeliveryWords.notRun : DeliveryWords.notDelivered
        }
    }
    /// What follows the word, after ": ".
    public var detail: String? {
        switch self {
        case .queued: return nil
        case .notDelivered(let why):
            if why == DeliveryWords.stoppedBeforeRunWhy { return DeliveryWords.stoppedBeforeRunText }
            return why.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        }
    }
    /// The whole line, as it is read aloud.
    public var label: String {
        switch self {
        case .queued: return DeliveryWords.queued
        case .notDelivered: return [word, detail].compactMap { $0 }.joined(separator: ": ")
        }
    }
}

/// How `message_delivery` says messages stand now.
public enum DeliveryChange: Sendable { case taken, waiting, notDelivered }

/// A mark that changed on a message already shown: its seq, and its mark now (`nil`: none).
public struct MarkChange: Hashable, Sendable {
    public var seq: UInt64
    public var mark: Delivery?
    public init(seq: UInt64, mark: Delivery?) { self.seq = seq; self.mark = mark }
}

/// The marks of one conversation's messages over the log's events, in the desktop's rules (`project.ts`): a message that
/// arrived `queued` is Queued; `taken` and a `turn_started` naming it clear a Queued mark; `waiting` makes it Queued;
/// `not_delivered` drops it with the engine's why. Messages are named by the seq of the event they were first shown as.
/// A change that names a message not shown yet is kept (bounded) and applies when it is: pages are read newest first.
public struct DeliveryTracker: Sendable {
    private let cap: Int
    private var marks: [UInt64: Delivery?] = [:]
    private var markOrder: [UInt64] = []
    private var early: [UInt64: Delivery?] = [:]
    private var earlyOrder: [UInt64] = []

    public init(cap: Int = 2000) { self.cap = cap }

    /// A message was shown: its mark now (a change read before it, else from how it arrived).
    @discardableResult
    public mutating func message(seq: UInt64, queued: Bool) -> Delivery? {
        let m: Delivery?
        if let e = early.removeValue(forKey: seq) { m = e; earlyOrder.removeAll { $0 == seq } }
        else { m = queued ? .queued : nil }
        if marks.updateValue(m, forKey: seq) == nil { markOrder.append(seq) }
        if markOrder.count > cap { marks[markOrder.removeFirst()] = nil }
        return m
    }

    public func mark(_ seq: UInt64) -> Delivery? { marks[seq] ?? nil }

    /// A turn started with these messages: no longer queued.
    public mutating func turnStarted(_ seqs: [UInt64], history: Bool = false) -> [MarkChange] {
        seqs.compactMap { clear($0, history) }
    }

    public mutating func delivery(_ seqs: [UInt64], _ change: DeliveryChange, why: String?, history: Bool = false) -> [MarkChange] {
        seqs.compactMap { (s: UInt64) -> MarkChange? in
            switch change {
            case .taken: return clear(s, history)
            case .waiting: return set(s, .queued, history)
            case .notDelivered:
                let w = why.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
                return set(s, .notDelivered(why: w), history)
            }
        }
    }

    private mutating func clear(_ seq: UInt64, _ history: Bool) -> MarkChange? {
        if marks[seq] != nil { return mark(seq) == .queued ? set(seq, nil, history) : nil }
        return set(seq, nil, history)
    }

    private mutating func set(_ seq: UInt64, _ mark: Delivery?, _ history: Bool) -> MarkChange? {
        if marks[seq] != nil {
            if self.mark(seq) == mark { return nil }
            marks[seq] = .some(mark)
            return MarkChange(seq: seq, mark: mark)
        }
        // Not shown yet: a page read newest first holds the newer change; an older page's must not override it.
        if !(history && early[seq] != nil) {
            if early.updateValue(mark, forKey: seq) == nil { earlyOrder.append(seq) }
            if earlyOrder.count > cap { early[earlyOrder.removeFirst()] = nil }
        }
        return nil
    }
}
