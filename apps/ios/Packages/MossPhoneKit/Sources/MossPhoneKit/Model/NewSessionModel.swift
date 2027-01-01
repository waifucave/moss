import Foundation
import Observation

/// Starting a coding session from the phone: the agent (the last used preselected), its model and effort (defaults
/// preselected) and the folder (folders of existing sessions first, or any path typed or pasted).
@MainActor @Observable
public final class NewSessionModel {
    public private(set) var backends: [AgentBackend] = []
    public private(set) var options: BackendOptions?
    public private(set) var folders: [String] = []
    public private(set) var loading = true
    public private(set) var loadFailed = false
    public private(set) var errorText: String?
    public private(set) var starting = false
    public let creatingProject: Bool
    public var projectName = ""
    var cleanName: String { projectName.trimmingCharacters(in: .whitespacesAndNewlines) }
    var leadHint: String {
        backend == "moss-code"
            ? "It hands out the work and checks it. Your plugins still work."
            : "It keeps its own tools and is asked to hand out the work."
    }
    var hostName: String { computer }

    public var backend: String = "" {
        didSet {
            guard !internalChange, oldValue != backend, !backend.isEmpty else { return }
            chosen = backend
            loading = true
            let requested = backend
            Task {
                await loadOptions()
                if backend == requested { loading = false }
            }
        }
    }
    public var model: String? { didSet { applyEffortDefault() } }
    public var effort: String?
    var firstMessage = ""
    /// Another environment than the one this phone is linked to: it starts what is begun, with its own agents, models and folders.
    var environment: String?
    /// The one it starts on, by name.
    private var place: String { environment ?? (computer.isEmpty ? "your environment" : computer) }
    /// The person chose the environment.
    func move(to name: String?) async {
        let next = name == computer ? nil : name
        guard next != environment, !starting, pendingID == nil else { return }
        environment = next
        errorText = nil; typedFolder = ""; pickedFolder = nil
        // The one before's folders are not this one's, also while it is being read.
        folders = []
        await load()
    }
    /// A new session in this one's folder, on its environment, or a new chat there.
    func beside(_ row: SessionRow, linked: String?) async {
        begin(chat: row.chat)
        environment = row.computer == linked ? nil : row.computer
        folders = []
        if !row.chat { typedFolder = ""; pickedFolder = row.root }
        await load()
    }
    /// A chat is begun, with MOSS's own agent, not a session in a folder.
    public private(set) var chat = false
    /// The agent chosen before the chat, for a session again.
    @ObservationIgnored private var agentBefore: String?
    @ObservationIgnored private let places: BarStore?
    /// An environment without MOSS's own agent has no chats.
    var canChat: Bool { !creatingProject && backends.contains { $0.id == AgentLook.mossCode } }

    /// The person chose a chat, or a session in its place.
    func begin(chat on: Bool) {
        places?.chatLast = on
        guard on != chat, !starting, pendingID == nil else { return }
        resetCheckout()
        // Before the agents are there, `load` settles the agent.
        guard !backends.isEmpty else { chat = on; return }
        guard !on || canChat else { return }
        chat = on
        let ids = backends.map(\.id)
        if on { agentBefore = backend; backend = AgentLook.mossCode }
        else { backend = agentBefore?.nilIfMissing(in: ids) ?? recent.last?.backend.nilIfMissing(in: ids) ?? ids[0] }
        errorText = nil
    }
    /// The person opened this one: a new one begins as what they were in last. Words already written stay for what they were for.
    func opened(_ row: SessionRow) {
        if firstMessage.isEmpty { begin(chat: row.chat) } else { places?.chatLast = row.chat }
    }
    var permission: PermissionLevel?
    var pendingID: String?
    /// It was started on an environment that can't be reached now: what the person is told. It opens once it is in the list.
    public private(set) var note: String?
    /// The person has read it: what they wrote stays.
    func noted() { note = nil; pendingID = nil }
    var opening = false
    /// What was made isn't in the list. Said when the list couldn't be read; where it could and the person asked for it themselves, the box is theirs again.
    func missing(listRead: Bool, asked: Bool) {
        if !listRead { errorText = "Can't reach your environment." }
        else if asked { pendingID = nil; errorText = "That session isn't there any more." }
    }
    func found() { errorText = nil }
    /// The row of the one just made, in the list just read; none: it is said why.
    func listed(_ id: String, in sessions: SessionsListModel, asked: Bool) -> SessionRow? {
        let row = sessions.sessions.first { $0.id == id }
        if row == nil { missing(listRead: !sessions.loadFailed, asked: asked) } else { found() }
        return row
    }
    func levelFailed(_ error: Error? = nil) {
        let why = (error as? EnvironmentRefused)?.words ?? (error as? LevelNotOffered)?.errorDescription
        let status = phoneText("The session was created, but its permission mode couldn’t be set. Your message wasn’t sent.")
        errorText = why.map { $0 + " " + status } ?? status
    }

    /// An explicit path takes precedence over a previously selected folder.
    public var typedFolder = "" { didSet { if oldValue != typedFolder { resetCheckout() } } }
    public var pickedFolder: String? { didSet { if oldValue != pickedFolder { resetCheckout() } } }
    private(set) var worktree = false
    private(set) var base: String?
    func resetCheckout() { worktree = false; base = nil }
    func choose(_ directory: StartDirectory, worktree: Bool, base: String?) {
        guard !starting, pendingID == nil, directory.parent != nil else { return }
        begin(chat: false)
        typedFolder = ""; pickedFolder = directory.root
        self.worktree = !creatingProject && worktree && directory.git != nil
        self.base = self.worktree ? base : nil
    }

    @ObservationIgnored let client: EngineClient
    @ObservationIgnored private let computer: String
    @ObservationIgnored private var recent = RecentStart()
    @ObservationIgnored private var internalChange = false
    /// The agent the person picked on this opening of the screen: a reload of the list keeps it while it is listed.
    @ObservationIgnored private var chosen: String?

    public init(client: EngineClient, computer: String, creatingProject: Bool = false, places: BarStore? = nil) {
        self.places = places
        chat = places?.chatLast == true
        self.client = client
        self.computer = computer
        self.creatingProject = creatingProject
    }

    public var folder: String { let t = typedFolder.trimmingCharacters(in: .whitespacesAndNewlines); return t.isEmpty ? (pickedFolder ?? "") : t }
    public var canStart: Bool {
        guard !backend.isEmpty && (chat ? backend == AgentLook.mossCode : !folder.isEmpty) && !starting && !loading && !loadFailed else { return false }
        if !creatingProject { return true }
        return !cleanName.isEmpty && cleanName.utf16.count <= 120 && !cleanName.contains(where: { $0.isNewline })
            && backends.contains { $0.id == backend && $0.canOrchestrate }
    }
    public var efforts: [String] { options?.models.first { $0.id == model }?.efforts ?? [] }
    public var modelChoices: [ModelOption] { options?.models ?? [] }
    /// Each base model once, with its faster modes (`variantOf`) as choices inside it.
    public var modelGroups: [ModelGroup] { ModelGroup.groups(modelChoices.map(\.choice)) }

    /// The screen opens afresh: an earlier pick is forgotten, so it starts on the last used agent.
    public func open() async {
        chosen = nil
        chat = false
        pickedFolder = nil
        model = nil
        effort = nil
        await load()
    }

    public func load() async {
        loading = true
        let there = environment
        do {
            let listed = try await client.backends(on: there)
            let all = creatingProject ? listed.filter(\.canOrchestrate) : listed
            let last = try await client.recentStart()
            // Another environment was chosen meanwhile: its own reading goes on.
            guard there == environment else { return }
            recent = last
            backends = all
            let own = creatingProject ? (there ?? computer) : there
            folders = own.map { own in recent.roots.filter { $0.hasPrefix("home/\(own)/") } } ?? recent.roots
            pickedFolder = pickedFolder ?? folders.first
            // The person's pick while it is listed, else the last used agent, else the first one.
            let ids = all.map(\.id)
            if chat, !all.contains(where: { $0.id == AgentLook.mossCode }) { chat = false }
            let start = chat ? AgentLook.mossCode : chosen?.nilIfMissing(in: ids) ?? recent.last?.backend.nilIfMissing(in: ids) ?? all.first?.id ?? ""
            loadFailed = false
            let keep = start == backend
            internalChange = true; backend = start; internalChange = false
            if !start.isEmpty { await loadOptions(keep: keep) }
        } catch { if there == environment { loadFailed = true } }
        if there == environment { loading = false }
    }

    private func loadOptions(keep: Bool = false) async {
        let requested = backend, there = environment
        if !keep { options = nil; model = nil; effort = nil }
        do {
            let o = try await client.startOptions(backend: backend, on: there)
            guard requested == backend, there == environment else { return }
            let picked = model.flatMap { id in o.models.first { $0.id == id } }
            let previous = effort
            options = o
            let mine = recent.byBackend.first { $0.backend == backend }
            model = picked?.id ?? mine?.model.flatMap { m in o.models.contains { $0.id == m } ? m : nil } ?? o.defaultModel ?? o.models.first?.id
            let candidate = picked != nil ? previous : mine?.effort ?? o.defaultEffort
            effort = candidate.flatMap { e in efforts.contains(e) ? e : nil } ?? options?.models.first { $0.id == model }?.defaultEffort
        } catch { if requested == backend, there == environment { loadFailed = true } }
    }

    private func applyEffortDefault() {
        guard let m = options?.models.first(where: { $0.id == model }) else { return }
        if let e = effort, m.efforts.contains(e) { return }
        effort = m.defaultEffort ?? m.efforts.first
    }

    /// Starts it; returns the new session's id, or nil with `errorText` set.
    public func start() async -> String? {
        guard canStart else { return nil }
        starting = true; defer { starting = false }
        do {
            if chat {
                let id = try await client.startSession(StartRequest(backend: backend, computer: environment ?? computer, root: "", model: model, effort: effort, chat: true))
                errorText = nil
                return id
            }
            let path = Self.path(folder, on: creatingProject ? (environment ?? computer) : environment)
            var request = StartRequest(backend: backend, computer: environment ?? computer,
                                       root: path, model: model, effort: effort, projectName: creatingProject ? cleanName : nil)
            request.worktree = worktree
            request.base = base
            let id = try await client.startSession(request)
            errorText = nil
            resetCheckout()
            return id
        } catch StartError.folderRefused {
            errorText = chat ? phoneText("That didn't work.") : creatingProject ? phoneText("Choose a folder inside your home on {0}.", place) : "That folder can't be used. Choose one of your own, not MOSS's."
        } catch is MayHaveReached {
            errorText = creatingProject ? "Your environment didn't answer, so the project may have started. Check Projects before trying again."
                : chat ? "Your environment didn't answer, so the chat may have started. Check your chats before trying again."
                : "Your environment didn't answer, so the session may have started. Check your sessions before trying again."
        } catch StartError.notInstalled {
            errorText = phoneText("That agent isn't installed on {0}.", place)
        } catch let refused as EnvironmentRefused {
            errorText = refused.words
        } catch let made as StartedElsewhere {
            errorText = nil; note = made.words; pendingID = made.session
        } catch {
            errorText = creatingProject ? "Couldn’t start the project. Check the folder and the connected environment."
                : phoneText("Can't reach {0}. Nothing was started.", place)
        }
        return nil
    }

    /// The folder as the environment names it: one typed without its place is in that environment's home.
    static func path(_ folder: String, on place: String?) -> String {
        guard let place, !folder.hasPrefix("home/"), !folder.hasPrefix("/") else { return folder }
        return "home/\(place)/" + (folder.hasPrefix("~/") ? String(folder.dropFirst(2)) : folder)
    }
}

private extension String {
    func nilIfMissing(in list: [String]) -> String? { list.contains(self) ? self : nil }
}
