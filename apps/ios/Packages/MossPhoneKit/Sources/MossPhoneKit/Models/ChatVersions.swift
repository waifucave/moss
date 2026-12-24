import Foundation

/// A chat goes on from a message the person wrote anew. All versions of a chat are one chat to them, with `root` in common, the first one.
public struct ChatVersion: Codable, Hashable, Sendable {
    public var root: String
    /// The version whose message was written anew.
    public var from: String
    /// How many records the two share: in each, the person's first message at that place or later is the one with two versions.
    public var at: Int64
    /// The files of the chat were changed after that message, and are as they are now.
    public var files: Bool
    public init(root: String, from: String, at: Int64, files: Bool = false) { self.root = root; self.from = from; self.at = at; self.files = files }
}

extension SessionRow {
    /// What a chat's versions have in common; a session's own id otherwise.
    var chatRoot: String { version?.root ?? id }
}

/// The versions of a chat as every list and the chat itself show them (the desktop's `chat-versions.ts`).
enum ChatVersions {
    /// The sessions with one of each chat's versions: the one shown, else one that waits for the person, else the one last spoken in.
    /// A version that has no name yet has the chat's.
    static func oneOfEach(_ rows: [SessionRow], shown: String?) -> [SessionRow] {
        guard rows.contains(where: { $0.version != nil }) else { return rows }
        let all = Dictionary(grouping: rows, by: \.chatRoot)
        return rows.compactMap { row in
            guard let versions = all[row.chatRoot], versions.count > 1 else { return row }
            let one = versions.first { $0.id == shown } ?? versions.first { ($0.needsYou?.total ?? 0) > 0 } ?? versions.reduce(versions[0]) { $1.updatedAt > $0.updatedAt ? $1 : $0 }
            guard one.id == row.id else { return nil }
            var row = row
            if !named(row) { row.title = versions.first(where: named)?.title ?? row.title }
            return row
        }
    }
    private static func named(_ row: SessionRow) -> Bool { row.title?.contains { !$0.isWhitespace } == true }

    /// A message with versions: the person's first at `at` or later. `ids`: the sessions that hold them, the oldest first; `now`: the one shown.
    struct Place: Hashable, Sendable {
        var at: Int64
        var ids: [String]
        var now: Int
        /// The chat's files were changed after the message this one was written in place of, and stayed so.
        var files = false
    }

    /// Where the shown chat has versions.
    static func places(in shown: String, _ rows: [SessionRow]) -> [Place] {
        let byID = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var out: [Place] = [], seen = Set<String>()
        var row = byID[shown], end = Int64.max, taken: String?
        while let of = row, seen.insert(of.id).inserted {
            let made = rows.filter { $0.version?.from == of.id }.sorted { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) }
            for at in Set(made.compactMap { $0.version?.at }) where at < end || (at == end && taken != nil) {
                let ids = [of.id] + made.filter { $0.version?.at == at }.map(\.id)
                let now = at == end ? taken.flatMap(ids.firstIndex) ?? 0 : 0
                out.append(Place(at: at, ids: ids, now: now, files: now > 0 && byID[ids[now]]?.version?.files == true))
            }
            // What stands before the message this version was made at is the other one's.
            end = min(end, of.version?.at ?? 0)
            taken = of.id
            row = of.version.flatMap { byID[$0.from] }
        }
        return out.sorted { $0.at < $1.at }
    }
}
