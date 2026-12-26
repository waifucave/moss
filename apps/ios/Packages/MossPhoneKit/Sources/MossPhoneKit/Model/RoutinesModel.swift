import Foundation
import Observation

/// A bot's routines on the phone: run now, pause, resume and edit, each the engine's own call. An environment whose MOSS doesn't take
/// them from a phone yet (`asks`) is asked through its bot instead, as an ordinary message.
@MainActor @Observable
public final class RoutinesModel {
    public private(set) var routines: [PhoneRoutine]?
    /// Which environments couldn't be asked, as the page says it.
    public private(set) var away: String?
    public private(set) var failed = false
    /// The routine a change is on its way for.
    public private(set) var busy: String?
    /// What came of the last press, beside its routine.
    public private(set) var notes: [String: String] = [:]
    public private(set) var asks = false
    public let bot: Bot
    @ObservationIgnored let client: any EngineClient

    public init(bot: Bot, client: any EngineClient) { self.bot = bot; self.client = client }

    public func load() async {
        failed = false
        do {
            let result = try await client.routines(bot: bot.id)
            guard !Task.isCancelled else { return }
            routines = result.routines.filter { $0.bot == bot.id }
            away = RoutineListing.words(result.away ?? [])
        } catch { if !Task.isCancelled { failed = true; routines = nil } }
    }

    public func run(_ r: PhoneRoutine) async {
        if await change(r, { try await client.host(.runRoutine(r.id)) }) { notes[r.id] = "Running now. \(bot.name) tells you when it's done." }
    }
    public func pause(_ r: PhoneRoutine, _ paused: Bool) async {
        await change(r) { keep(try await client.host(.editRoutine(r.id, bot: bot.id, RoutinePatch(paused: paused)))) }
    }
    /// It goes for good: its file and its list of runs.
    public func remove(_ r: PhoneRoutine) async {
        if await change(r, { try await client.host(.removeRoutine(r.id, bot: bot.id)) }) { routines?.removeAll { $0.id == r.id } }
    }

    @discardableResult
    private func change(_ r: PhoneRoutine, _ call: () async throws -> Void) async -> Bool {
        guard busy == nil else { return false }
        busy = r.id; notes[r.id] = nil
        defer { busy = nil }
        do { try await call(); return true }
        catch is HostSettingsNotOffered { asks = true; notes[r.id] = "Update MOSS on \(place) to do this here. Until then, ask \(bot.name)." }
        catch let e as SettingsRefused { notes[r.id] = Sealed.visible(e.words) }
        catch { notes[r.id] = RoutinesModel.unsure }
        return false
    }
    func keep(_ r: PhoneRoutine) {
        guard let i = routines?.firstIndex(where: { $0.id == r.id }), r.bot == bot.id else { return }
        routines?[i] = r
    }
    func add(_ r: PhoneRoutine) { if r.bot == bot.id { routines = (routines ?? []).filter { $0.id != r.id } + [r] } }
    func mustAsk() { asks = true }
    var place: String { bot.computer.map(Sealed.visible) ?? "your environment" }
    static let unsure = "That didn't go through. Pull down to see how it stands, then try again."

    /// The bot is asked in its own conversation; true once the message is sent.
    public func ask(_ r: PhoneRoutine, _ what: String) async -> Bool {
        guard busy == nil, r.bot == bot.id else { return false }
        let name = String(decoding: (try? JSONEncoder().encode(Sealed.visible(r.name))) ?? Data(), as: UTF8.self)
        guard !name.isEmpty else { return false }
        busy = r.id; defer { busy = nil }
        let text = switch what { case "pause", "resume", "remove": "Please \(what) the routine named \(name)."; default: "Please run the routine named \(name) now." }
        do { try await client.send(session: bot.mainSession, text: text, clientMessageId: UUID().uuidString); notes[r.id] = "Asked \(bot.name)."; return true }
        catch { notes[r.id] = "Couldn't send the request."; return false }
    }
}

/// One routine being edited. Its words are read from its file first, so a save never writes over what the person couldn't see, and only
/// what they changed is sent.
@MainActor @Observable
public final class RoutineEditModel: Identifiable {
    public enum Form: String, CaseIterable, Sendable { case at, every, once, written
        var title: String { switch self { case .at: "At a time"; case .every: "Every"; case .once: "Once"; case .written: "Written" } }
    }
    public let id: String
    public private(set) var routine: PhoneRoutine
    public var name: String
    public var form: Form
    public var hour = 9
    public var minute = 0
    public var days = RoutineSchedule.everyDay
    public var count = 1
    public var unit = RoutineSchedule.Unit.hours
    public var moment = Date.now.addingTimeInterval(3600)
    public var line = ""
    public var instructions = ""
    public var model: String?
    public var effort: String?
    public private(set) var loaded: String?
    public private(set) var models: [ModelChoice] = []
    public private(set) var why: String?
    public private(set) var saving = false
    /// A routine that isn't there yet.
    public let isNew: Bool
    @ObservationIgnored private let list: RoutinesModel

    public init(_ routine: PhoneRoutine, in list: RoutinesModel) {
        self.routine = routine; self.list = list; isNew = false
        id = routine.id; name = routine.name; model = routine.model; effort = routine.effort
        form = .at
        if let spec = routine.schedule { take(RoutineSchedule(spec)) }
    }
    /// A new one of that bot's: every day at nine until the person says otherwise.
    public init(newIn list: RoutinesModel) {
        routine = PhoneRoutine(id: "new", bot: list.bot.id, name: "", state: "active", triggers: [.init(summary: "0 9 * * *")])
        self.list = list; isNew = true
        id = "new-\(list.bot.id)"; name = ""; form = .at; line = "0 9 * * *"
    }
    private func take(_ s: RoutineSchedule) {
        line = s.spec
        switch s {
        case .at(let h, let m, let d): form = .at; hour = h; minute = m; days = d
        case .every(let n, let u): form = .every; count = n; unit = u
        case .once(let date): form = .once; moment = date
        case .written: form = .written
        }
    }

    public func load() async {
        why = nil
        if models.isEmpty { models = (try? await list.client.newBotOptions())?.models ?? [] }
        if isNew { loaded = ""; return }
        do {
            let got = try await list.client.host(.routine(id, bot: list.bot.id))
            // The file may have changed since the list was read: what stands there now is what is edited.
            if got.routine.name != routine.name { name = got.routine.name }
            if got.routine.schedule != routine.schedule, let spec = got.routine.schedule { take(RoutineSchedule(spec)) }
            if got.routine.model != routine.model { model = got.routine.model }
            if got.routine.effort != routine.effort { effort = got.routine.effort }
            routine = got.routine; list.keep(got.routine)
            instructions = got.instructions.trimmingCharacters(in: .newlines); loaded = instructions
        } catch is HostSettingsNotOffered { list.mustAsk(); why = "Update MOSS on \(list.place) to edit a routine here. Until then, ask \(list.bot.name)." }
        catch let e as SettingsRefused { why = Sealed.visible(e.words) }
        catch { why = "Couldn't read this routine." }
    }

    public var schedule: RoutineSchedule {
        switch form {
        case .at: .at(hour: hour, minute: minute, days: days)
        case .every: .every(count, unit)
        case .once: .once(moment)
        case .written: .written(line)
        }
    }
    /// The efforts the picked model lists.
    public var efforts: [String] { models.first { $0.id == model }?.efforts ?? [] }
    public var patch: RoutinePatch {
        var p = RoutinePatch()
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty, typed != routine.name { p.name = typed }
        if let had = routine.schedule, schedule.spec != had, schedule != RoutineSchedule(had) { p.schedule = schedule.spec }
        let said = instructions.trimmingCharacters(in: .whitespacesAndNewlines)
        if let loaded, !said.isEmpty, said != loaded.trimmingCharacters(in: .whitespacesAndNewlines) { p.instructions = said }
        if model != routine.model { p.model = model.map { .set($0) } ?? .bots }
        // An effort the picked model doesn't list goes with the model.
        let kept = effort.flatMap { models.isEmpty || efforts.contains($0) ? $0 : nil }
        if kept != routine.effort { p.effort = kept.map { .set($0) } ?? .bots }
        return p
    }
    public var canSave: Bool {
        loaded != nil && !saving && !patch.isEmpty && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (routine.schedule == nil || schedule.complete)
    }
    /// True once it is kept.
    public func save() async -> Bool {
        guard canSave else { return false }
        saving = true; why = nil; defer { saving = false }
        if isNew {
            var whole = patch
            whole.schedule = schedule.spec
            do { list.add(try await list.client.host(.createRoutine(bot: list.bot.id, whole))); return true }
            catch let e as SettingsRefused { why = Sealed.visible(e.words) }
            catch is HostSettingsNotOffered { why = "Update MOSS on \(list.place) to make a routine here. Until then, ask \(list.bot.name)." }
            catch { why = "That may not have been saved. Close this and look before you try again." }
            return false
        }
        do { list.keep(try await list.client.host(.editRoutine(id, bot: list.bot.id, patch))); return true }
        catch let e as SettingsRefused { why = Sealed.visible(e.words) }
        catch let e as HostSettingsNotOffered { why = e.localizedDescription }
        catch { why = "That may not have been saved. Close this and look before you try again." }
        return false
    }
}
