import Foundation

/// The side chats of an environment's sessions. A side chat stands beside a coding session: the person asks there while the session's
/// agent works on, and it only reads. It is its session's, never one of its own.
struct SideChats: Equatable, Sendable {
    private var bySession: [String: [SessionRow]] = [:]

    init() {}
    init(in rows: [SessionRow]) {
        for row in rows { if let of = row.sideOf { bySession[of, default: []].append(row) } }
        for of in bySession.keys { bySession[of]?.sort { ($0.updatedAt, $1.id) > ($1.updatedAt, $0.id) } }
    }

    /// A session's side chats, the one last used first.
    func of(_ session: String) -> [SessionRow] { bySession[session] ?? [] }
    /// The ones that need the person.
    func waiting(_ session: String) -> [SessionRow] { of(session).filter { ($0.needsYou?.total ?? 0) > 0 } }
    /// The session a side chat stands beside; `nil` for a row that is no side chat.
    func session(of chat: String) -> String? { bySession.first { $0.value.contains { $0.id == chat } }?.key }

    /// The sessions themselves, each saying what its side chats need of the person too.
    func speakFor(_ rows: [SessionRow]) -> [SessionRow] {
        rows.filter { $0.sideOf == nil }.map { row in
            let asks = waiting(row.id).compactMap(\.needsYou)
            guard !asks.isEmpty else { return row }
            var row = row
            row.needsYou = NeedsYou(cards: asks.reduce(row.needsYou?.cards ?? 0) { $0 + $1.cards }, questions: asks.reduce(row.needsYou?.questions ?? 0) { $0 + $1.questions })
            return row
        }
    }
}

extension SessionRow {
    /// A side chat's name: what it was asked, once the environment has named it.
    var sideTitle: String {
        guard let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else { return "Side chat" }
        return title
    }
}

extension ConversationModel {
    /// A side chat only reads: it has no approval level to choose.
    /// A chat: no work is done in a folder of the person's, so its box names no environment.
    var isChat: Bool { if case .session(let s) = source { return s.chat } else { return false } }
    var isSideChat: Bool { if case .session(let s) = source { return s.sideOf != nil } else { return false } }
}
