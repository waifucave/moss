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
    /// Whether the words are in danger tone: a message dropped by a fault. One the person stopped ("Not run") is wholly muted.
    public var danger: Bool {
        if case .notDelivered(let why) = self { return why != DeliveryWords.stoppedBeforeRunWhy }
        return false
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

/// The marks of one conversation's messages over the log's events, in the desktop's rules (`DeliveryLog`, `apps/moss/src/main/engine.ts`):
/// a message that arrived `queued` is Queued; `taken` and a `turn_started` naming it lift a Queued mark (a turn's start only lifts:
/// it never puts a mark back or says a message was dropped); `waiting` makes it Queued; `not_delivered` drops it with the engine's
/// why. Messages are named by the seq of the event they were first shown as. The latest event by its own seq wins, whichever page of
/// the log it was read with: a later-read older event never overrides a newer one. A change naming a message not shown yet is kept
/// (bounded) and applies when it is: pages are read newest first.
public struct DeliveryTracker: Sendable {
    private struct State: Sendable { var mark: Delivery?; var at: UInt64 }
    /// What an event said: the mark it sets, or (`lift`) only that a Queued mark goes.
    private struct Said: Sendable { var at: UInt64; var mark: Delivery?; var lift: Bool }

    private let cap: Int
    private var marks: [UInt64: State] = [:]
    private var markOrder: [UInt64] = []
    private var early: [UInt64: Said] = [:]
    private var earlyOrder: [UInt64] = []

    public init(cap: Int = 2000) { self.cap = cap }

    /// A message was shown: its mark now (a change read before it, else from how it arrived).
    @discardableResult
    public mutating func message(seq: UInt64, queued: Bool) -> Delivery? {
        if marks.updateValue(State(mark: queued ? .queued : nil, at: seq), forKey: seq) == nil { markOrder.append(seq) }
        if markOrder.count > cap { marks[markOrder.removeFirst()] = nil }
        if let said = early.removeValue(forKey: seq) { earlyOrder.removeAll { $0 == seq }; _ = apply(seq, said) }
        return marks[seq]?.mark
    }

    public func mark(_ seq: UInt64) -> Delivery? { marks[seq]?.mark }

    /// A turn started (event `at`) with these messages: a Queued mark on each goes.
    public mutating func turnStarted(_ seqs: [UInt64], at: UInt64) -> [MarkChange] {
        seqs.compactMap { (s: UInt64) -> MarkChange? in apply(s, Said(at: at, mark: nil, lift: true)) }
    }

    public mutating func delivery(_ seqs: [UInt64], _ change: DeliveryChange, why: String?, at: UInt64) -> [MarkChange] {
        seqs.compactMap { (s: UInt64) -> MarkChange? in
            switch change {
            case .taken: return apply(s, Said(at: at, mark: nil, lift: true))
            case .waiting: return apply(s, Said(at: at, mark: .queued, lift: false))
            case .notDelivered:
                let w = why.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
                return apply(s, Said(at: at, mark: .notDelivered(why: w), lift: false))
            }
        }
    }

    private mutating func apply(_ seq: UInt64, _ said: Said) -> MarkChange? {
        guard let now = marks[seq] else {
            // Not shown yet: keep the latest by seq.
            if early[seq].map({ $0.at <= said.at }) ?? true {
                if early.updateValue(said, forKey: seq) == nil { earlyOrder.append(seq) }
                if earlyOrder.count > cap { early[earlyOrder.removeFirst()] = nil }
            }
            return nil
        }
        if said.at < now.at { return nil }
        let next: Delivery? = said.lift ? (now.mark == .queued ? nil : now.mark) : said.mark
        if said.lift && next == now.mark { return nil }
        marks[seq] = State(mark: next, at: said.at)
        return next == now.mark ? nil : MarkChange(seq: seq, mark: next)
    }
}
