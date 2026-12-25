/// Which rows of a list stand under which: one that stands under another of the list follows it, a step further in. A pinned one stands by itself, and one
/// whose session isn't in the list (archived, deleted, filtered away) stands at the top level, so none is out of sight.
struct SessionNest {
    private(set) var tops: [SessionRow] = []
    private var below: [String: [SessionRow]] = [:]
    private var steps: [String: Int] = [:]

    init(_ rows: [SessionRow]) {
        let byID = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        func upper(_ row: SessionRow) -> SessionRow? { row.pinned == true ? nil : row.standsUnder.flatMap { byID[$0] } }
        for row in rows {
            // Two environments can hold a round between them for a moment: whatever leads into it stands at the top.
            var seen: Set<String> = [row.id], at = upper(row), round = false
            while let next = at, !round {
                round = !seen.insert(next.id).inserted
                at = upper(next)
            }
            if let over = upper(row), !round {
                below[over.id, default: []].append(row)
                steps[row.id] = seen.count - 1
            } else { tops.append(row) }
        }
    }

    /// What stands right under a row.
    func under(_ row: SessionRow) -> [SessionRow] { below[row.id] ?? [] }
    /// `rows`, each followed by what stands under it.
    func opened(_ rows: [SessionRow]) -> [SessionRow] { rows.flatMap { [$0] + opened(below[$0.id] ?? []) } }
    /// How many steps in a row stands.
    func depth(_ row: SessionRow) -> Int { steps[row.id] ?? 0 }

    /// The one `row` stands under now, when it is there to stand under.
    static func upper(of row: SessionRow, in rows: [SessionRow]) -> SessionRow? {
        guard row.nests, row.pinned != true, let id = row.standsUnder else { return nil }
        return rows.first { $0.id == id && ($0.nests || $0.isBots && $0.archived != true) }
    }

    /// Those of the lists it can be put under, the last used first: not itself, and none that stands below it.
    static func places(for row: SessionRow, in rows: [SessionRow]) -> [SessionRow] {
        guard row.nests else { return [] }
        let byID = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        func below(_ one: SessionRow) -> Bool {
            var seen: Set<String> = [], at: SessionRow? = one
            while let next = at, seen.insert(next.id).inserted {
                if next.id == row.id { return true }
                at = next.standsUnder.flatMap { byID[$0] }
            }
            return false
        }
        return rows.filter { $0.nests && $0.isListed && !below($0) }.sorted { ($0.updatedAt, $1.id) > ($1.updatedAt, $0.id) }
    }
}

extension SessionRow {
    /// The person can put it under another one: a session in no project, and no chat.
    var nests: Bool { (kind == "coding" || kind == "agent") && bot == nil && sideOf == nil && codingProject == nil && !chat && archived != true }
}
