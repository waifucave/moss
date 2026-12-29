import Foundation
import Observation

/// A coding routine being made or changed, with what the desktop's form offers: its name, what it should do, when it runs, the folder on one of the
/// person's environments, the agent, its model and how much it thinks. One that exists stays on its environment, since that one runs it.
@MainActor @Observable
final class CodeRoutineForm {
    /// The plain choices of the desktop's form; any other line is the person's own.
    enum Every: String, CaseIterable { case hour = "Every hour", day = "Every day", weekdays = "Weekdays", week = "Every week", own = "Own schedule" }

    let original: CodeSchedulePage?
    var draft: CodeScheduleDraft
    private(set) var every = Every.own
    private(set) var hour = 9
    private(set) var minute = 0
    /// 0 is Sunday.
    private(set) var day = 1
    private(set) var own = ""

    private(set) var environments: [String] = []
    private(set) var agents: [AgentBackend]?
    private(set) var options: BackendOptions?
    private(set) var failed = false
    private(set) var saving = false
    /// Why it wasn't saved.
    private(set) var problem: String?
    /// The folders this environment's sessions and starts are in, the newest first.
    private(set) var folders: [String] = []

    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private let used: [String]
    @ObservationIgnored private var recent = RecentStart()
    /// The environment this phone is linked to, by name.
    @ObservationIgnored private var linked: String?

    /// `used`: the folders of the sessions the phone lists.
    init(_ client: EngineClient, original: CodeSchedulePage?, used: [String] = []) {
        self.client = client; self.original = original; self.used = used
        draft = original.map(CodeScheduleDraft.init) ?? CodeScheduleDraft()
        if original == nil { draft.backend = "" }
        let line = draft.schedule.trimmingCharacters(in: .whitespacesAndNewlines)
        own = line
        switch RoutineSchedule(line) {
        case .every(1, .hours): every = .hour
        case .at(let h, let m, let days):
            if days == RoutineSchedule.everyDay { every = .day } else if days == RoutineSchedule.weekdays { every = .weekdays } else if days.count == 1 { every = .week; day = days.first ?? 1 }
            if every != .own { hour = h; minute = m }
        default: if line == "0 * * * *" { every = .hour }
        }
    }

    // MARK: When

    /// The line the engine keeps. Untouched, it stays as it was written.
    private var schedule: String {
        switch every {
        case .hour: "0 * * * *"
        case .day: RoutineSchedule.at(hour: hour, minute: minute, days: RoutineSchedule.everyDay).spec
        case .weekdays: RoutineSchedule.at(hour: hour, minute: minute, days: RoutineSchedule.weekdays).spec
        case .week: RoutineSchedule.at(hour: hour, minute: minute, days: [day]).spec
        case .own: own.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }
    func choose(_ kind: Every) {
        guard kind != every else { return }
        if kind == .own { own = schedule }
        every = kind; draft.schedule = schedule
    }
    func at(_ hour: Int, _ minute: Int) { self.hour = hour; self.minute = minute; draft.schedule = schedule }
    func on(_ day: Int) { self.day = day; draft.schedule = schedule }
    func write(_ line: String) { own = line; draft.schedule = schedule }

    // MARK: Where, and with what

    var groups: [ModelGroup] { ModelGroup.groups((options?.models ?? []).map(\.choice)) }
    /// What stands for a model that is none of the list: its own name, or the agent's usual one where the routine names none.
    var unlisted: String { draft.model.isEmpty ? phoneText("Default") : Sealed.visible(draft.model) }
    var efforts: [String] { options?.models.first { $0.id == draft.model }?.efforts ?? [] }
    private var there: String? { draft.computer == linked ? nil : draft.computer }

    /// The environments, and the agents of the one the routine is on.
    func load() async {
        failed = false
        if environments.isEmpty {
            environments = await EnvironmentScreenModel.names(client)
            linked = await client.hosts().first(where: \.isActive)?.name ?? environments.first
            recent = (try? await client.recentStart()) ?? RecentStart()
        }
        if draft.computer.isEmpty { draft.computer = linked ?? "" }
        settleFolder()
        await loadAgents()
    }
    private func settleFolder() {
        var seen = Set<String>()
        folders = Array((recent.roots + used).filter { $0.hasPrefix("home/\(draft.computer)/") && seen.insert($0).inserted }.prefix(8))
        if original == nil, draft.root.isEmpty { draft.root = folders.first ?? "" }
    }
    private func loadAgents() async {
        let computer = draft.computer
        do {
            let all = try await client.backends(on: there)
            guard draft.computer == computer else { return }
            agents = all
            if original == nil, !all.contains(where: { $0.id == draft.backend }) {
                draft.backend = (all.first { $0.id == recent.last?.backend } ?? all.first)?.id ?? ""
                draft.model = ""; draft.effort = ""
            }
            try await loadModels()
        } catch { if draft.computer == computer { failed = true } }
    }
    private func loadModels() async throws {
        let computer = draft.computer, agent = draft.backend
        guard !agent.isEmpty else { return }
        let got = try await client.startOptions(backend: agent, on: there)
        guard draft.computer == computer, draft.backend == agent else { return }
        options = got
        // A new one, or another agent, begins with what the person last used there; one that exists keeps what it has, also where it isn't in the list.
        guard draft.model.isEmpty, original?.routine.backend != agent else { return }
        let last = recent.byBackend.first { $0.backend == agent }
        let model = last?.model.flatMap { m in got.models.contains { $0.id == m } ? m : nil }
        choose(model: model ?? got.defaultModel ?? got.models.first?.id ?? "", usual: model == nil ? got.defaultEffort : last?.effort)
    }
    /// Another environment, for a new one: its own folders and agents.
    func move(to computer: String) async {
        guard original == nil, computer != draft.computer else { return }
        draft.computer = computer; draft.root = ""; draft.model = ""; draft.effort = ""
        agents = nil; options = nil; failed = false
        settleFolder()
        await loadAgents()
    }
    func choose(agent: String) async {
        guard agent != draft.backend else { return }
        draft.backend = agent; draft.model = ""; draft.effort = ""
        // Back at the agent it has: its own model again.
        if let was = original?.routine, was.backend == agent { draft.model = was.model ?? ""; draft.effort = was.effort ?? "" }
        options = nil; failed = false
        do { try await loadModels() } catch { if draft.backend == agent { failed = true } }
    }
    /// The model, with the thinking it had where the model has that too.
    func choose(model: String, usual: String? = nil) {
        let found = options?.models.first { $0.id == model }
        draft.effort = [draft.effort, usual ?? "", found?.defaultEffort ?? ""].first { found?.efforts.contains($0) == true } ?? found?.efforts.first ?? ""
        draft.model = model
    }

    var canSave: Bool { draft.valid && !saving && original.map(CodeScheduleDraft.init) != draft }
    func save() async -> Bool {
        guard canSave else { return false }
        saving = true; problem = nil
        defer { saving = false }
        do { _ = try await client.saveSchedule(draft, editing: original); return true }
        catch let refused as EnvironmentRefused { problem = Sealed.visible(routineWords(refused.words)) }
        catch { problem = phoneText("Couldn’t save. Check the environment, folder, agent and schedule.") }
        return false
    }
}
