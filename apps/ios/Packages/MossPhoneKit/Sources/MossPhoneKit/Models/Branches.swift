import Foundation

/// Where a new session can go on from: any finished answer, or the last one only (`agent.backends`' `branches`; an agent that can't copy its
/// conversation says nothing).
public enum BranchesFrom: String, Hashable, Sendable { case answer, end }

/// Where a session that goes on from an answer works.
public enum BranchPlace: String, CaseIterable, Identifiable, Sendable {
    case folder, worktree
    public var id: String { rawValue }
    var name: String { self == .folder ? "In the same folder" : "In a worktree of its own" }
    var about: String { self == .folder ? "Both sessions work on the same files." : "A folder and a branch of its own, from the last commit." }
    var icon: MossIcon { self == .folder ? .folder : .worktree }
}

/// Going on from an answer in a new session: the desktop's rules (`beside.tsx`, `Shell.tsx`) and its words.
enum Branches {
    static let title = "Go on from here in a new session"
    static let menu = "Branch off"
    static func off(_ agent: String) -> String { "\(agent) can't copy its conversation, so a new session can't go on from here." }
    static let failed = "That didn't work. Try again."
    static let older = "Update MOSS on your environment to go on in a new session from here."

    /// There is a choice where the session has a branch and its agent copies the conversation up to any answer.
    static func places(_ row: SessionRow, from: BranchesFrom) -> [BranchPlace] { row.branch != nil && from == .answer ? [.folder, .worktree] : [.folder] }

    /// A new session goes on from the last words of a turn that has ended: the engine refuses every other reply. `messages` is all that is
    /// held, with the line that says a turn began. An agent that copies its conversation only as it stands goes on from the last reply, once
    /// it is at rest.
    /// All of them at once, in one way through: every answer on the page asks.
    static func places(in messages: [ChatMessage], running: Bool, from: BranchesFrom, seq: (ChatMessage) -> Int64?) -> Set<String> {
        // (Another agent's report, and the block of one it opened, wear the reply's role and are not its words.)
        func said(_ m: ChatMessage) -> Bool { (m.role == .agent || m.role == .bot) && m.title == nil && m.opened == nil && !m.text.isEmpty }
        if from == .end { return running ? [] : Set(messages.last(where: said).flatMap { seq($0) == nil ? nil : $0.id }.map { [$0] } ?? []) }
        // `ended`: another turn began after this one. `more`: the turn said something after this.
        var out: Set<String> = [], ended = !running, more = false
        for m in messages.reversed() {
            if m.quiet == .began { ended = true; more = false }
            else if said(m) {
                if ended, !more, seq(m) != nil { out.insert(m.id) }
                more = true
            }
        }
        return out
    }
}

/// A new session on its way: where it is made, and why not when it wasn't.
@MainActor @Observable
final class BranchModel: Identifiable {
    let session: String
    /// The answer it goes on from; the last one without it.
    let seq: Int64?
    let places: [BranchPlace]
    private(set) var going: BranchPlace?
    private(set) var note: String?
    @ObservationIgnored private let client: any EngineClient

    init(session: String, seq: Int64?, places: [BranchPlace], client: any EngineClient) {
        self.session = session; self.seq = seq; self.places = places; self.client = client
    }

    /// The new session's id; `nil`: it wasn't made, and `note` says why.
    func go(_ place: BranchPlace) async -> String? {
        guard going == nil else { return nil }
        going = place
        note = nil
        defer { going = nil }
        do {
            guard let id = try await client.act(session: session, .branch(seq, place)) else { throw MessageBoxNotOffered() }
            return id
        } catch let e as EnvironmentRefused { note = e.words }
        catch is MessageBoxNotOffered { note = Branches.older }
        catch { note = Branches.failed }
        return nil
    }
}
