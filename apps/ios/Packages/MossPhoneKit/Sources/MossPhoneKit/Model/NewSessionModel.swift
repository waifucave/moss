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
            ? "MOSS limits built-in tools to coordination and checks. Plugins stay available."
            : "This agent keeps its own tools and delegates by instruction."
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
    var environment: String?
    var permission: PermissionLevel?
    var pendingID: String?
    var opening = false
    func levelFailed() {
        errorText = "The session was created but the level couldn’t be applied. Your message hasn’t been sent."
    }

    /// An explicit path takes precedence over a previously selected folder.
    public var typedFolder = ""
    public var pickedFolder: String?

    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private let computer: String
    @ObservationIgnored private var recent = RecentStart()
    @ObservationIgnored private var internalChange = false
    /// The agent the person picked on this opening of the screen: a reload of the list keeps it while it is listed.
    @ObservationIgnored private var chosen: String?

    public init(client: EngineClient, computer: String, creatingProject: Bool = false) {
        self.client = client
        self.computer = computer
        self.creatingProject = creatingProject
    }

    public var folder: String { let t = typedFolder.trimmingCharacters(in: .whitespacesAndNewlines); return t.isEmpty ? (pickedFolder ?? "") : t }
    public var canStart: Bool {
        guard !backend.isEmpty && !folder.isEmpty && !starting && !loading && !loadFailed else { return false }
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
        pickedFolder = nil
        model = nil
        effort = nil
        await load()
    }

    public func load() async {
        loading = true
        do {
            let listed = try await client.backends()
            let all = creatingProject ? listed.filter(\.canOrchestrate) : listed
            recent = try await client.recentStart()
            backends = all
            folders = creatingProject ? recent.roots.filter { $0.hasPrefix("home/\(computer)/") } : recent.roots
            pickedFolder = pickedFolder ?? folders.first
            // The person's pick while it is listed, else the last used agent, else the first one.
            let ids = all.map(\.id)
            let start = chosen?.nilIfMissing(in: ids) ?? recent.last?.backend.nilIfMissing(in: ids) ?? all.first?.id ?? ""
            loadFailed = false
            let keep = start == backend
            internalChange = true; backend = start; internalChange = false
            if !start.isEmpty { await loadOptions(keep: keep) }
        } catch { loadFailed = true }
        loading = false
    }

    private func loadOptions(keep: Bool = false) async {
        let requested = backend
        if !keep { options = nil; model = nil; effort = nil }
        do {
            let o = try await client.startOptions(backend: backend)
            guard requested == backend else { return }
            let picked = model.flatMap { id in o.models.first { $0.id == id } }
            let previous = effort
            options = o
            let mine = recent.byBackend.first { $0.backend == backend }
            model = picked?.id ?? mine?.model.flatMap { m in o.models.contains { $0.id == m } ? m : nil } ?? o.defaultModel ?? o.models.first?.id
            let candidate = picked != nil ? previous : mine?.effort ?? o.defaultEffort
            effort = candidate.flatMap { e in efforts.contains(e) ? e : nil } ?? options?.models.first { $0.id == model }?.defaultEffort
        } catch { if requested == backend { loadFailed = true } }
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
            let path = creatingProject && !folder.hasPrefix("home/") ? "home/\(computer)/" + folder : folder
            let id = try await client.startSession(StartRequest(backend: backend, computer: creatingProject ? computer : (environment ?? computer),
                                                            root: path, model: model, effort: effort, projectName: creatingProject ? cleanName : nil))
            errorText = nil
            return id
        } catch StartError.folderRefused {
            errorText = creatingProject ? "Choose a folder inside your home on \(computer)." : "That folder can't be used. Pick a folder of your environment's, not MOSS's own."
        } catch is MayHaveReached {
            errorText = creatingProject ? "Check Projects before trying again. The environment did not confirm the start." : "Your environment didn't answer, so the session may have started. Check your sessions before trying again."
        } catch StartError.notInstalled {
            errorText = "That agent isn't installed on \(computer)."
        } catch {
            errorText = creatingProject ? "Couldn’t start the project. Check the folder and the connected environment." : "Can't reach your environment. Nothing was started."
        }
        return nil
    }
}

private extension String {
    func nilIfMissing(in list: [String]) -> String? { list.contains(self) ? self : nil }
}
