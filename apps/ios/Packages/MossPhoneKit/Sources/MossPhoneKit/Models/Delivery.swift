import Foundation

/// Wording for the engine’s delivery events.
public enum DeliveryWords {
    public static let seen = "Seen"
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

/// A missing mark is unknown. Only an explicit acknowledgement means taken.
public enum Delivery: Hashable, Sendable {
    case queued
    case taken
    case notDelivered(why: String?)
    /// The person took it back before the agent had it: it is no message any more, and is not drawn.
    case takenBack

    /// Keep queued and failure information on its original row, even after another send.
    func visible(in kind: ConversationKind, newest: Bool) -> Delivery? {
        if self == .taken && (kind != .bot || !newest) { return nil }
        return self
    }

    /// The person's own Stop dropped it (the engine's `why`, trimmed, is `STOPPED_BEFORE_RUN_WHY`).
    private var stopped: Bool {
        if case .notDelivered(let why) = self { return why?.trimmingCharacters(in: .whitespacesAndNewlines) == DeliveryWords.stoppedBeforeRunWhy }
        return false
    }

    /// The leading words: "Not delivered", or "Not run" for a Stop; `nil` for Queued. Only "Not delivered" is in danger tone (`danger`).
    public var word: String? {
        switch self {
        case .queued, .taken, .takenBack: return nil
        case .notDelivered: return stopped ? DeliveryWords.notRun : DeliveryWords.notDelivered
        }
    }
    /// What follows the word, after ": ".
    public var detail: String? {
        switch self {
        case .queued, .taken, .takenBack: return nil
        case .notDelivered(let why):
            if stopped { return DeliveryWords.stoppedBeforeRunText }
            return why.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        }
    }
    /// Whether the words are in danger tone: a message dropped by a fault. One the person stopped ("Not run") is wholly muted.
    public var danger: Bool {
        if case .notDelivered = self { return !stopped }
        return false
    }
    /// The whole line, as it is read aloud.
    public var label: String {
        switch self {
        case .taken: return DeliveryWords.seen
        case .queued: return DeliveryWords.queued
        case .takenBack: return ""
        case .notDelivered: return [word, detail].compactMap { $0 }.joined(separator: ": ")
        }
    }
}

/// How `message_delivery` says messages stand now.
public enum DeliveryChange: Sendable { case taken, waiting, notDelivered, takenBack }

/// A mark that changed on a message already shown: its seq, and its mark now (`nil`: none).
public struct MarkChange: Hashable, Sendable {
    public var seq: UInt64
    public var mark: Delivery?
    public init(seq: UInt64, mark: Delivery?) { self.seq = seq; self.mark = mark }
}

/// The marks of one conversation's messages over the log's events, in the desktop's rules (`DeliveryLog`, `apps/moss/src/main/engine.ts`):
/// a message that arrived `queued` is Queued; `taken` is the explicit acknowledgement, and replaces earlier marks; a `turn_started` naming it is the same
/// from an environment or a log that doesn't tell the two apart, else it only ends the waiting; `waiting` makes it Queued;
/// `not_delivered` drops it with the engine's why. Messages are named by the seq of the event they were first shown as. What each event
/// said is kept, by message, whether or not the message is shown: the latest event by its own seq wins, whichever page of the log it was
/// read with, and a message read again from an older page never gets back a mark a newer event settled.
public struct DeliveryTracker: Sendable {
    private struct Said: Sendable { var at: UInt64; var mark: Delivery? }

    private let cap: Int
    /// Each shown message's mark as it arrived.
    private var shown: [UInt64: Delivery?] = [:]
    private var shownOrder: [UInt64] = []
    private var said: [UInt64: Said] = [:]
    private var saidOrder: [UInt64] = []

    public init(cap: Int = 4000) { self.cap = cap }

    /// A message was shown (again): its mark now, from what the events said, else from how it arrived.
    @discardableResult
    public mutating func message(seq: UInt64, queued: Bool) -> Delivery? {
        if shown.updateValue(queued ? .queued : nil, forKey: seq) == nil { shownOrder.append(seq) }
        if shownOrder.count > cap { shown[shownOrder.removeFirst()] = nil }
        return mark(seq)
    }

    public func mark(_ seq: UInt64) -> Delivery? {
        if let s = said[seq] { return s.mark }
        return shown[seq] ?? nil
    }

    /// A turn started (event `at`) with exactly these messages. An empty list acknowledges nothing. `tellsSent`: they wait no longer, and a
    /// `taken` comes once their request went out to the model; none for one that never did.
    public mutating func turnStarted(_ seqs: [UInt64], at: UInt64, tellsSent: Bool = false) -> [MarkChange] {
        seqs.compactMap { (s: UInt64) -> MarkChange? in apply(s, at: at, mark: tellsSent ? nil : .taken) }
    }

    public mutating func delivery(_ seqs: [UInt64], _ change: DeliveryChange, why: String?, at: UInt64) -> [MarkChange] {
        seqs.compactMap { (s: UInt64) -> MarkChange? in
            switch change {
            case .taken: return apply(s, at: at, mark: .taken)
            case .waiting: return apply(s, at: at, mark: .queued)
            case .takenBack: return apply(s, at: at, mark: .takenBack)
            case .notDelivered:
                let w = why.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
                return apply(s, at: at, mark: .notDelivered(why: w))
            }
        }
    }

    private mutating func apply(_ seq: UInt64, at: UInt64, mark newMark: Delivery?) -> MarkChange? {
        if let before = said[seq], before.at > at { return nil }
        let was = mark(seq)
        if said.updateValue(Said(at: at, mark: newMark), forKey: seq) == nil { saidOrder.append(seq) }
        if saidOrder.count > cap { said[saidOrder.removeFirst()] = nil }
        return shown[seq] != nil && newMark != was ? MarkChange(seq: seq, mark: newMark) : nil
    }
}
