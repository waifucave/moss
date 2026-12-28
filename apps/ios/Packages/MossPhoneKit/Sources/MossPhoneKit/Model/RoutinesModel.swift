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
    /// The form of a change that is still checked was closed: its routine says so, and then what came of it.
    func checks(_ id: String) { if busy == nil { busy = id }; notes[id] = RoutinesModel.checking }
    func checked(_ id: String, _ why: String?) { if busy == id { busy = nil }; notes[id] = why }
    static let checking = "Checking the change."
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
    /// Where it runs; none where its environment has no choice of it.
    public var thread: RoutineThread?
    public private(set) var loaded: String?
    public private(set) var why: String?
    public private(set) var saving = false
    /// What starts it, where that is a plugin's trigger, and what the person has in its fields.
    public private(set) var trigger: RoutineTrigger?
    public var values: [String: String] = [:]
    /// Where a service calls to start it, for one that is started so.
    public private(set) var webhook: RoutineAddress?
    /// Its plugin looks whether the changed trigger can work, which can take two minutes.
    public private(set) var checking = false
    @ObservationIgnored private var closed = false
    /// A routine that isn't there yet.
    public let isNew: Bool
    @ObservationIgnored private let list: RoutinesModel

    public init(_ routine: PhoneRoutine, in list: RoutinesModel) {
        self.routine = routine; self.list = list; isNew = false
        id = routine.id; name = routine.name; thread = routine.thread
        form = .at
        if let spec = routine.schedule { take(RoutineSchedule(spec)) }
    }
    /// A new one of that bot's: every day at nine, on the side with what the chat says, until the person says otherwise.
    public init(newIn list: RoutinesModel) {
        // (Where its environment has no choice of where it runs, none is shown.)
        let place: RoutineThread? = list.routines?.contains { $0.thread == nil } == true ? nil : .fork
        routine = PhoneRoutine(id: "new", bot: list.bot.id, name: "", state: "active", triggers: [.init(summary: "0 9 * * *")], thread: place)
        thread = place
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
        if isNew { loaded = ""; return }
        do {
            let got = try await list.client.host(.routine(id, bot: list.bot.id))
            // The file may have changed since the list was read: what stands there now is what is edited.
            if got.routine.name != routine.name { name = got.routine.name }
            if got.routine.schedule != routine.schedule, let spec = got.routine.schedule { take(RoutineSchedule(spec)) }
            if got.routine.thread != routine.thread { thread = got.routine.thread }
            routine = got.routine; list.keep(got.routine)
            instructions = got.instructions.trimmingCharacters(in: .newlines); loaded = instructions
            webhook = got.webhook; trigger = got.trigger; values = got.trigger?.shown ?? [:]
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
    public var patch: RoutinePatch {
        var p = RoutinePatch()
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty, typed != routine.name { p.name = typed }
        if let had = routine.schedule, schedule.spec != had, schedule != RoutineSchedule(had) { p.schedule = schedule.spec }
        if thread != routine.thread { p.thread = thread }
        let said = instructions.trimmingCharacters(in: .whitespacesAndNewlines)
        if let loaded, !said.isEmpty, said != loaded.trimmingCharacters(in: .whitespacesAndNewlines) { p.instructions = said }
        if let trigger {
            let shown = trigger.shown, changed = trigger.form.filter { filled($0.key) != (shown[$0.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
            if !changed.isEmpty { p.trigger = .init(type: trigger.type, fields: Dictionary(changed.map { ($0.key, filled($0.key)) }) { a, _ in a }) }
        }
        return p
    }
    private func filled(_ key: String) -> String { (values[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
    /// The zone its hours are in, until another time is chosen: that one is in the person's own.
    public var zoneWords: String? { patch.schedule == nil ? routine.zoneWords : nil }
    public var canSave: Bool {
        loaded != nil && !saving && !patch.isEmpty && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (routine.schedule == nil || schedule.complete)
            && trigger?.form.contains { $0.required == true && filled($0.key).isEmpty } != true
    }
    /// The form goes while its change is still checked: that goes on, and what comes of it stands beside the routine.
    public func close() { if checking, !closed { closed = true; list.checks(id) } }
    /// True once it is kept and the form is there to be closed.
    public func save() async -> Bool {
        guard canSave else { return false }
        saving = true; why = nil; defer { saving = false }
        if isNew {
            var whole = patch
            whole.schedule = schedule.spec; whole.thread = thread
            do { list.add(try await list.client.host(.createRoutine(bot: list.bot.id, whole))); return true }
            catch let e as SettingsRefused { why = Sealed.visible(e.words) }
            catch is HostSettingsNotOffered { why = "Update MOSS on \(list.place) to make a routine here. Until then, ask \(list.bot.name)." }
            catch { why = "That may not have been saved. Close this and look before you try again." }
            return false
        }
        let patch = patch
        checking = patch.trigger != nil
        defer { checking = false; if closed { list.checked(id, why) } }
        do { list.keep(try await list.client.host(.editRoutine(id, bot: list.bot.id, patch))); return !closed }
        catch let e as SettingsRefused { why = Sealed.visible(e.words) }
        catch let e as HostSettingsNotOffered { why = e.localizedDescription }
        catch { why = "That may not have been saved. Close this and look before you try again." }
        return false
    }
}
