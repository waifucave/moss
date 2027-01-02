import Foundation
import Observation

/// The folders a session or chat works in beside its own: the person gives it one of its environment's, and takes it back.
@MainActor @Observable
final class FoldersModel {
    let row: SessionRow
    /// The ones it has; nil: not read yet.
    private(set) var given: [String]?
    /// Folders of that environment the person started in last.
    private(set) var recent: [String] = []
    /// Why the last press did nothing, in the environment's words.
    private(set) var refused: String?
    private(set) var busy = false
    var typed = ""
    @ObservationIgnored private let client: EngineClient

    init(row: SessionRow, client: EngineClient) { self.row = row; self.client = client }

    /// A session of the person's own takes some; a side chat only reads.
    static func can(_ row: SessionRow) -> Bool { row.kind == "coding" && row.bot == nil && row.parent == nil && row.sideOf == nil }

    private var home: String { "home/\(row.computer)/" }
    /// The ones to pick from: neither its own folder nor one it has.
    var offered: [String] { recent.filter { $0 != row.root && given?.contains($0) != true } }
    /// A folder as it is written there: its place in the home folder.
    static func words(_ path: String) -> String {
        guard path.hasPrefix("home/"), let slash = path.dropFirst(5).firstIndex(of: "/"), path.index(after: slash) < path.endIndex else { return path }
        return String(path[path.index(after: slash)...])
    }

    func load() async {
        await read()
        recent = ((try? await client.recentStart())?.roots ?? []).filter { $0.hasPrefix(home) }
    }
    private func read() async {
        do {
            let box = try await client.messageBox(session: row.id)
            if let folders = box.folders { given = folders } else { given = []; refused = row.chat ? phoneText("This chat can't be given folders.") : phoneText("This session can't be given folders.") }
        } catch {
            if given == nil { given = []; refused = phoneText("{0} can't be reached right now.", row.computer) }
        }
    }

    func add(_ path: String) async { await act(NewSessionModel.path(path.trimmingCharacters(in: .whitespacesAndNewlines), on: row.computer), on: true) }
    func addTyped() async {
        guard !busy, !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        let sent = typed
        await add(sent)
        if refused == nil, typed == sent { typed = "" }
    }
    func remove(_ path: String) async { await act(path, on: false) }

    private func act(_ path: String, on: Bool) async {
        guard !busy else { return }
        busy = true; refused = nil
        defer { busy = false }
        do {
            try await client.act(session: row.id, .folder(path, on: on))
            // The folder was confirmed even if the following read loses the link.
            given = (given ?? []).filter { $0 != path } + (on ? [path] : [])
        }
        catch let e as EnvironmentRefused { refused = Sealed.visible(e.words) } catch { refused = phoneText("That didn't work.") }
        await read()
    }
}
