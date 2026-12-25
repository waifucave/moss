import Foundation

/// How the move of a session or chat to another of the person's environments stands (`session.moveStatus`).
public struct MoveStand: Decodable, Equatable, Sendable {
    public enum State: String, Sendable { case packing, ready, moving, waiting, done, failed, stopped }
    /// One thing that may go along beside the folder and the conversation.
    public struct Thing: Decodable, Equatable, Identifiable, Sendable {
        public var id: String
        public var name: String
        public var kind: String
        public var size: Int64
        /// `agent`, `attached`, `wrote`, `read`, `guess` or `ignored`: who named it.
        public var by: String
        public var why: String?
        public var `where`: String?
        public var ticked: Bool
        /// What it only read, or a path only named in passing, is folded: it is rarely needed there.
        var folded: Bool { !ticked && ["read", "guess", "ignored"].contains(by) }
        var says: String? { why ?? (by == "guess" ? "Only named in the conversation" : `where`) }
    }
    public var state: State
    public var computer: String
    public var asking: Bool?
    /// `silent`: its agent didn't answer, so the list is from the record.
    public var agent: String?
    public var note: String?
    public var place: String?
    public var worktree: Bool?
    public var size: Int64?
    public var free: Int64?
    public var things: [Thing]?
    public var step: String?
    public var percent: Int?
    /// The session made of it meanwhile.
    public var copy: String?
    public var root: String?
    public var why: String?
    /// What its agent's own program keeps apart and can't go along, in words.
    public var left: [String]?

    private enum Key: String, CodingKey { case state, computer, asking, agent, note, place, worktree, size, free, things, step, percent, copy, root, why, left }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        func text(_ k: Key) throws -> String? { try c.decodeIfPresent(String.self, forKey: k) }
        let said = try c.decode(String.self, forKey: .state)
        guard let state = State(rawValue: said) else { throw DecodingError.dataCorruptedError(forKey: .state, in: c, debugDescription: "no such state") }
        self.init(state, try c.decode(String.self, forKey: .computer))
        asking = try c.decodeIfPresent(Bool.self, forKey: .asking); agent = try text(.agent); note = try text(.note); place = try text(.place)
        worktree = try c.decodeIfPresent(Bool.self, forKey: .worktree); size = try c.decodeIfPresent(Int64.self, forKey: .size); free = try c.decodeIfPresent(Int64.self, forKey: .free)
        things = try c.decodeIfPresent([Thing].self, forKey: .things); step = try text(.step); percent = try c.decodeIfPresent(Int.self, forKey: .percent)
        copy = try text(.copy); root = try text(.root); why = try text(.why); left = try c.decodeIfPresent([String].self, forKey: .left)
    }
    public init(_ state: State, _ computer: String) { self.state = state; self.computer = computer }

    /// It still goes on, whichever environment was picked.
    var underWay: Bool { ![.done, .failed, .stopped].contains(state) }

    /// `1.2 GB`, `340 MB`, `12 KB`.
    static func words(_ bytes: Int64) -> String {
        let units = ["B", "KB", "MB", "GB", "TB"]
        var n = Double(bytes), u = 0
        while n >= 1000, u < units.count - 1 { n /= 1000; u += 1 }
        let one = String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), n)
        return (u > 1 && n < 10 ? (one.hasSuffix(".0") ? String(one.dropLast(2)) : one) : String(Int(n.rounded()))) + " " + units[u]
    }
    /// `home/Studio/projects/shop` as the person says it: `projects/shop`.
    static func placeWords(_ path: String) -> String {
        let parts = path.split(separator: "/").dropFirst(2)
        return parts.isEmpty ? path : parts.joined(separator: "/")
    }
}

/// What the person does with a move.
public enum MoveAct: Equatable, Sendable {
    /// Get ready for it; `asks`: its agent is asked first what it still needs there. Nothing is copied.
    case begin(to: String, asks: Bool)
    /// Move it, with these things of the list.
    case go(take: [String])
    case stop
    /// A session of its own from what is known of it while its environment can't be reached; its id comes back.
    case copy
}
