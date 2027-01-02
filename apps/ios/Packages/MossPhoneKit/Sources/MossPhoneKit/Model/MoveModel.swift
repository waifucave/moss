import Foundation
import Observation

/// Moves a session or chat to another of the person's environments. The engine does it and says how it stands; every step is the person's own
/// press, and closing the page stops nothing.
@MainActor @Observable
final class MoveModel {
    let row: SessionRow
    /// The other environments, by name.
    private(set) var others: [CodeEnvironment] = []
    /// The chat's own environment can't be reached: only a copy of what was said can go on.
    private(set) var isOff = false
    private(set) var loaded = false
    /// The environment picked.
    private(set) var to: String?
    private(set) var stand: MoveStand?
    /// Why the last press did nothing, in the environment's words.
    private(set) var refused: String?
    private(set) var busy = false
    /// The folders the person added to a chat: they stay where they are.
    private(set) var stays: [String] = []
    /// What goes along.
    var taken: Set<String> = []
    @ObservationIgnored private let client: EngineClient

    init(row: SessionRow, client: EngineClient) { self.row = row; self.client = client }

    var computer: String { stand?.computer ?? to ?? "" }
    /// It can be moved: a session of the person's own that works by itself.
    static func can(_ row: SessionRow) -> Bool { row.kind == "coding" && row.bot == nil && row.parent == nil && row.sideOf == nil && row.codingProject == nil }

    func load() async {
        let all = (try? await client.environmentStates()) ?? []
        others = all.filter { $0.name != row.computer }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        isOff = row.chat && all.contains { $0.name == row.computer && $0.state != nil && $0.state != "online" }
        // What an earlier move ended with is not this one's: the page starts anew unless one still goes on.
        if let now = try? await client.moveStand(session: row.id), now.underWay { take(now) }
        if row.chat, !isOff { stays = (try? await client.messageBox(session: row.id))?.folders ?? [] }
        loaded = true
    }
    /// A chat's agent isn't asked anything: the press itself has it looked at, how large it is.
    func pick(_ name: String) async {
        to = name; refused = nil; stand = nil
        if row.chat { await begin(asks: false) }
    }
    func begin(asks: Bool) async {
        guard !computer.isEmpty else { return }
        await act(.begin(to: computer, asks: asks))
    }
    func go() async { await act(.go(take: (stand?.things ?? []).map(\.id).filter(taken.contains))) }
    func stop() async { await act(.stop) }
    /// The new session's id.
    func copy() async -> String? { await act(.copy) }

    /// Asked about once a second while the page is open and it goes on.
    func follow() async {
        while !Task.isCancelled, stand?.underWay == true {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            await read()
        }
    }
    func read() async { if let now = try? await client.moveStand(session: row.id) { take(now) } }

    private func take(_ now: MoveStand) {
        if now.things?.map(\.id) != stand?.things?.map(\.id) { taken = Set((now.things ?? []).filter(\.ticked).map(\.id)) }
        stand = now
    }
    @discardableResult private func act(_ act: MoveAct) async -> String? {
        guard !busy else { return nil }
        busy = true; refused = nil
        defer { busy = false }
        do {
            let made = try await client.move(session: row.id, act)
            if act != .copy { await read() }
            return made
        } catch let e as EnvironmentRefused { refused = e.words } catch { refused = phoneText("That didn't work.") }
        return nil
    }
}
