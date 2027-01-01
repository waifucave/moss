import Foundation
import Observation

/// How a session row says what it is doing, in one word.
public enum SessionBadge: String, Sendable {
    case needsYou = "Needs you", running = "Running", waiting = "Waiting", stopped = "Stopped", failed = "Failed", none = ""
}

public struct SessionGroup: Identifiable, Hashable, Sendable {
    public var project: String
    public var sessions: [SessionRow]
    public var id: String { project }
}

public extension SessionRow {
    /// Needs you wins, then what the session is doing (`sessionMotion`).
    var badge: SessionBadge {
        if let n = needsYou, n.total > 0 { return .needsYou }
        if codingProject != nil && failure != nil && status == .idle { return .failed }
        switch motion {
        case .running: return .running
        case .waiting: return .waiting
        case .ended: return status == .failed ? .failed : .stopped
        case .still: return .none
        }
    }
}

/// The sessions list, grouped as the desktop's sidebar groups it: by project folder, a session's own title and mark on each row.
@MainActor @Observable
public final class SessionsListModel {
    /// The sessions, with no side chat among them: one is its session's (`sideChats`). A session whose side chat needs the person says so.
    public private(set) var sessions: [SessionRow] = []
    private(set) var beside = SideChats()
    /// As every list shows them: a chat's versions are one chat.
    var rows: [SessionRow] { ChatVersions.oneOfEach(sessions, shown: shown) }
    /// The session on the screen: of a chat's versions, that one stands in the lists.
    var shown: String?
    private(set) var removedIDs = Set<String>()
    private var deleteControls: PhoneControls?
    private(set) var deleting = Set<String>()

    func offersDeletion(_ row: SessionRow) -> Bool {
        (row.sideOf == nil ? row.canDeleteFromCode && deleteControls?.features.contains("deleteSession") == true : besideOne(row)) &&
            connection == .connected && deleteControls?.privateChats.contains(row.id) == false && !removedIDs.contains(row.id)
    }

    /// A side chat of a session that could be deleted itself, where the environment takes that from a phone.
    private func besideOne(_ row: SessionRow) -> Bool {
        row.kind == "coding" && deleteControls?.features.contains("deleteSideChats") == true && sessions.contains { $0.id == row.sideOf && $0.canDeleteFromCode }
    }

    func delete(_ row: SessionRow, confirmed: Bool) async throws -> [String] {
        guard confirmed, offersDeletion(row), let current = (row.sideOf == nil ? rows : listed).first(where: { $0.id == row.id }),
              current.computer == row.computer, current.title == row.title, offersDeletion(current),
              deleting.insert(row.id).inserted else { throw EnvironmentRefused(words: "Check the session in your list and try again.") }
        defer { deleting.remove(row.id) }
        let later = try await client.deleteCodingSession(row.id, confirmed: confirmed)
        apply(.sessionRemoved(id: row.id))
        return later
    }
    /// Every row as the environment lists it.
    @ObservationIgnored private var listed: [SessionRow] = [] {
        didSet {
            beside = SideChats(in: listed)
            sessions = beside.speakFor(listed)
        }
    }
    /// The side chat to show once its session is on the screen: a notification or a card led to it.
    var openingSideChat: String?
    /// The page to begin a side chat of this session is to show once the session is on the screen; `about`: the answer it is about.
    struct Asking: Equatable { let session: String; let about: String? }
    var askingBeside: Asking?
    /// The session whose changes `/diff` opens.
    var openingChanges: String?
    var match: (session: String, seq: Int64)?
    /// The question being written before a side chat exists, and the answer it quotes.
    @ObservationIgnored var unsent: [String: String] = [:]
    @ObservationIgnored private var broadcasts: [String: ProjectMessage] = [:]
    func projectMessage(_ id: String) -> ProjectMessage {
        if let message = broadcasts[id] { return message }
        let message = ProjectMessage()
        broadcasts[id] = message
        return message
    }
    public private(set) var loaded = false
    public private(set) var errorText: String?
    public private(set) var connection: ConnectionState = .connected
    public var loadFailed: Bool { errorText != nil }
    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private var listener: Task<Void, Never>?

    public init(client: EngineClient) { self.client = client }

    /// Groups ordered by their newest session; sessions inside newest first. Archived sessions and bots' own threads stay out (`inLists`).
    public var groups: [SessionGroup] {
        let visible = inLists
        let grouped = Dictionary(grouping: visible, by: \.project)
        return grouped.map { SessionGroup(project: $0.key.isEmpty ? "No folder" : $0.key, sessions: $0.value.sorted { $0.updatedAt > $1.updatedAt }) }
            .sorted { ($0.sessions.first?.updatedAt ?? 0, $1.project) > ($1.sessions.first?.updatedAt ?? 0, $0.project) }
    }
    /// What the lists show: the person's sessions, and one a bot started when one of theirs stands under it.
    var inLists: [SessionRow] {
        let open = rows.filter { $0.archived != true }
        let over = Set(open.filter { $0.isListed && $0.pinned != true }.compactMap(\.standsUnder))
        return open.filter { $0.isListed || ($0.isBots && over.contains($0.id)) }
    }
    /// The sessions another one started, by that one's id, newest first (a project's own members stand in their project).
    var started: [String: [SessionRow]] {
        Dictionary(grouping: rows.filter { $0.archived != true && $0.bot == nil && $0.parent != nil && $0.parent != $0.id && $0.codingProject == nil }) { $0.parent ?? "" }
            .mapValues { $0.sorted { $0.updatedAt > $1.updatedAt } }
    }
    public var needsYouCount: Int { sessions.reduce(0) { $0 + ($1.needsYou?.total ?? 0) } }

    func finishProject(_ id: String) async throws {
        try await client.finishProject(session: id)
        await load()
    }

    @ObservationIgnored private var sideDrafts: [String: ConversationModel] = [:]
    @ObservationIgnored private var firstQuestions: [String: SideAsk.Pending] = [:]

    func keepQuestion(_ question: SideAsk.Pending?, in chat: String) {
        guard let question, !removedIDs.contains(chat) else { return }
        firstQuestions[chat] = question
    }

    func keepSideDraft(_ model: ConversationModel) {
        let id = model.sessionID
        guard !removedIDs.contains(id) else { return }
        sideDrafts[id] = model.hasSideDraft ? model : nil
    }

    func conversation(with chat: SessionRow) -> ConversationModel {
        // A send may have finished with the sheet away. Never restore a snapshot from before its answer.
        sideDrafts = sideDrafts.filter { $0.value.hasSideDraft }
        if let kept = sideDrafts.removeValue(forKey: chat.id) { return kept }
        let model = ConversationModel(source: .session(chat), client: client)
        if let question = firstQuestions.removeValue(forKey: chat.id) { model.restoreQuestion(question) }
        return model
    }

    func memberActivity(session: String) async -> String? { try? await client.memberActivity(session: session) }

    func changes(session: String) async throws -> SessionChanges { try await client.changes(session: session) }
    var repository: RepositoryClient { client }
    @ObservationIgnored private var recentFiles: [String: [String]] = [:]
    func recent(in session: String) -> [String] { recentFiles[session] ?? [] }
    func openedFile(_ path: String, in session: String) {
        let earlier = recent(in: session).filter { $0 != path }
        recentFiles[session] = [path] + Array(earlier.prefix(9))
    }
    /// The files being changed here, with what isn't saved: a page that closes under them loses nothing.
    @ObservationIgnored private var edits: [String: FileEdit] = [:]
    func edit(_ path: String, in session: String) -> FileEdit? { edits[session + "\n" + path] }
    /// A file just read, to be changed: nil where it is no text, is too large, or its environment's MOSS is older.
    func beginEdit(_ path: String, in session: String, data: Data, stamp: FileStamp) async -> FileEdit? {
        guard data.count <= FileEdit.most, (try? await client.phoneControls())?.features.contains("saveFile") == true else { return nil }
        return FileEdit(client, session: session, path: path, data: data, stamp: stamp)
    }
    /// Counts how often the person asked for the card a save waits for: the panels over the session leave.
    private(set) var cardAsked = 0
    func showCard() { cardAsked += 1 }
    func keep(_ edit: FileEdit) { edits[edit.id] = edit }
    func endEdit(_ edit: FileEdit) { edits[edit.id] = nil }
    func canSearchFiles() async -> Bool { (try? await client.phoneControls())?.features.contains("fileSearch") == true }
    func findFiles(in session: String, words: String, mode: String, cursor: String?) async throws -> FolderMatches {
        try await client.findFiles(session: session, query: words, mode: mode, cursor: cursor)
    }
    func files(session: String, path: String, offset: Int) async throws -> SessionFilePage {
        try await client.files(session: session, path: path, offset: offset)
    }
    var pageClient: any EngineClient { client }
    func options(session: String) async throws -> SessionOptions { try await client.options(session: session) }
    func setOption(session: String, _ change: SessionOption) async throws { try await client.setOption(session: session, change) }
    public func organize(_ id: String, _ edit: SessionEdit) async throws {
        let before = listed.first { $0.id == id }
        try await client.organize(session: id, edit: edit)
        // The confirmation may arrive before the list event. Leave a newer row alone.
        guard var row = before, let index = listed.firstIndex(of: row) else { return }
        switch edit {
        case .title(let title): row.title = title
        case .label(let name): row.label = name
        case .unread: row.unread = true
        case .transcript(let style): row.transcript = style
        case .pinned(let pinned): row.pinned = pinned
        case .archived(let archived): row.archived = archived
        case .under(let parent):
            row.placed = true
            row.under = parent
            if parent != nil { row.pinned = false }
        }
        listed[index] = row
    }

    public func load() async {
        connection = await client.connectionState()
        do {
            let shown = try await client.sessions()
            listed = shown.filter { !removedIDs.contains($0.id) }
            errorText = nil
            deleteControls = try? await client.phoneControls()
        }
        catch { errorText = "Can't reach your environment." }
        loaded = true
    }
    public func start() {
        guard listener == nil else { return }
        listener = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            guard let self else { return }
            let stream = await client.events()
            await self.load()
            for await event in stream {
                self.apply(event)
                // Typed events carry no ordering, so after the link comes back the lists are read again rather than patched across the gap.
                if case .connection(.connected) = event { await self.load() }
            }
        }
    }
    public func stopListening() { listener?.cancel(); listener = nil }

    public func apply(_ event: EngineEvent) {
        switch event {
        case .sessionChanged(let s):
            guard !removedIDs.contains(s.id) else { return }
            if let i = listed.firstIndex(where: { $0.id == s.id }) { listed[i] = s } else { listed.append(s) }
        case .sessionRemoved(let id):
            removedIDs.insert(id)
            listed.removeAll { $0.id == id }
            recentFiles[id] = nil; unsent[id] = nil
            broadcasts[id] = nil
            sideDrafts[id] = nil; firstQuestions[id] = nil
            unsent["ask:" + id] = nil; unsent["about:" + id] = nil
            if shown == id { shown = nil }
            if match?.session == id { match = nil }
            if openingChanges == id { openingChanges = nil }
        case .connection(let c):
            connection = c
            if c != .connected { deleteControls = nil }
        default: break
        }
    }
}
