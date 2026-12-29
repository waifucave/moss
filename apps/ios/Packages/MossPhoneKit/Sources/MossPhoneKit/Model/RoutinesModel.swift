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
    /// Why a new one wasn't made whose form was closed while it was checked.
    public private(set) var notMade: String?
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
        if await change(r, { try await client.host(.runRoutine(r.id)) }) { notes[r.id] = phoneText("Running now. {0} tells you when it's done.", bot.name) }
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
        catch is HostSettingsNotOffered { asks = true; notes[r.id] = phoneText("Update MOSS on {0} to do this here. Until then, ask {1}.", place, bot.name) }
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
    func made(_ name: String, _ why: String?) { notMade = why.map { phoneText("{0}: {1}", name, phoneText($0)) } }
    var place: String { bot.computer.map(Sealed.visible) ?? phoneText("your environment") }
    static let unsure = "That didn't go through. Pull down to see how it stands, then try again."

    /// The bot is asked in its own conversation; true once the message is sent.
    public func ask(_ r: PhoneRoutine, _ what: String) async -> Bool {
        guard busy == nil, r.bot == bot.id else { return false }
        let name = String(decoding: (try? JSONEncoder().encode(Sealed.visible(r.name))) ?? Data(), as: UTF8.self)
        guard !name.isEmpty else { return false }
        busy = r.id; defer { busy = nil }
        let text = switch what { case "pause", "resume", "remove": "Please \(what) the routine named \(name)."; default: "Please run the routine named \(name) now." }
        do { try await client.send(session: bot.mainSession, text: text, clientMessageId: UUID().uuidString); notes[r.id] = phoneText("Asked {0}.", bot.name); return true }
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
    /// What can start one beside a time, where the bot runs. None where that can't be read, as from an older MOSS: a time is all there is then.
    public private(set) var starts: [RoutineStart] = []
    /// The environment they are of.
    public private(set) var startsOn: String?
    /// What starts a new one: a time, or the type of one of `starts`.
    public private(set) var kind = RoutineEditModel.time
    public static let time = "schedule"
    /// What was typed for each kind: it is there again when the person comes back to it.
    @ObservationIgnored private var drafts: [String: [String: String]] = [:]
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
        if isNew { loaded = ""; list.made(name, nil); await look(); return }
        do {
            let got = try await list.client.host(.routine(id, bot: list.bot.id))
            // The file may have changed since the list was read: what stands there now is what is edited.
            if got.routine.name != routine.name { name = got.routine.name }
            if got.routine.schedule != routine.schedule, let spec = got.routine.schedule { take(RoutineSchedule(spec)) }
            if got.routine.thread != routine.thread { thread = got.routine.thread }
            routine = got.routine; list.keep(got.routine)
            instructions = got.instructions.trimmingCharacters(in: .newlines); loaded = instructions
            webhook = got.webhook; trigger = got.trigger; values = got.trigger?.shown ?? [:]
        } catch is HostSettingsNotOffered { list.mustAsk(); why = phoneText("Update MOSS on {0} to edit a routine here. Until then, ask {1}.", list.place, list.bot.name) }
        catch let e as SettingsRefused { why = Sealed.visible(e.words) }
        catch { why = "Couldn't read this routine." }
        if loaded != nil, routine.schedule == nil { await look() }
    }

    /// Reads what can start one, and reads it again: a service may have been connected meanwhile. What can't be read leaves what was read before.
    public func look() async {
        guard let got = try? await list.client.host(.routineStarts(bot: list.bot.id)), !Task.isCancelled else { return }
        startsOn = got.computer
        if starts != got.starts { starts = got.starts }
        takeStart()
    }
    /// Another thing starts it; what was typed for the one before is kept.
    public func start(by next: String) {
        guard isNew, !saving, next != kind else { return }
        drafts[kind] = values
        kind = next; values = drafts[next] ?? [:]; why = nil
        takeStart()
    }
    private var start: RoutineStart? { starts.first { $0.type == kind } }
    private func takeStart() {
        guard isNew else { return }
        let next = start.map { RoutineTrigger(type: $0.type, title: $0.title, fields: [:], form: $0.form) }
        if trigger != next { trigger = next }
    }
    /// What was chosen can't start one there any more.
    public var missing: Bool { isNew && kind != Self.time && start == nil }
    /// The service that has to be connected first. (A routine on another environment than its bot is no matter of the bot's.)
    public var connect: RoutineStart.Connect? {
        if isNew { return start?.connect }
        guard routine.triggers.count == 1, routine.computer == nil || routine.computer == startsOn else { return nil }
        return starts.first { $0.type == routine.triggers[0].type }?.connect
    }
    /// The page it is connected on. None for one of the Mac's own apps: macOS asks at the environment.
    public func connectPlace() async -> SetUpPlace? {
        guard let connect, connect.card != true else { return nil }
        let own = (try? await list.client.settingsList(computer: nil))?.first { $0.isSelf }?.computer
        return SetUpPlace(plugin: connect.plugin, there: own == startsOn ? nil : startsOn)
    }

    public var schedule: RoutineSchedule {
        switch form {
        case .at: .at(hour: hour, minute: minute, days: days)
        case .every: .every(count, unit)
        case .once: .once(moment)
        case .written: .written(line)
        }
    }
    /// The name as one line: at the largest letters its field wraps, and Return starts another.
    private var called: String { name.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces) }
    public var patch: RoutinePatch {
        var p = RoutinePatch()
        let typed = called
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
            && !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (isNew ? !missing && connect == nil : true)
            && (routine.schedule == nil || (isNew && trigger != nil) || schedule.complete)
            && trigger?.form.contains { $0.required == true && filled($0.key).isEmpty } != true
    }
    /// The form goes while its change is still on its way or checked: that goes on, and what comes of it stands beside the routine.
    public func close() {
        guard saving, !closed else { return }
        closed = true
        if checking, !isNew { list.checks(id) }
    }
    private var unsureSave: String {
        closed ? "That may not have been saved. Pull down to see how it stands." : "That may not have been saved. Close this and look before you try again."
    }
    /// True once it is kept and the form is there to be closed.
    public func save() async -> Bool {
        guard canSave else { return false }
        saving = true; why = nil; defer { saving = false }
        if isNew {
            let called = called
            // One start: a time, or a trigger with what was filled in, which may be nothing.
            var whole = RoutinePatch(name: called, instructions: instructions.trimmingCharacters(in: .whitespacesAndNewlines), thread: thread)
            if let trigger { whole.trigger = .init(type: trigger.type, fields: Dictionary(trigger.form.map { ($0.key, filled($0.key)) }) { a, _ in a }.filter { !$0.value.isEmpty }) }
            else { whole.schedule = schedule.spec }
            // (Of a web address nobody is asked.)
            checking = trigger != nil && kind != RoutineStart.webhook
            defer { checking = false; if closed { list.made(called, why) } }
            do { list.add(try await list.client.host(.createRoutine(bot: list.bot.id, whole))); return !closed }
            catch let e as SettingsRefused { why = Sealed.visible(e.words) }
            catch is HostSettingsNotOffered { why = phoneText("Update MOSS on {0} to make a routine here. Until then, ask {1}.", list.place, list.bot.name) }
            catch { why = unsureSave }
            return false
        }
        let patch = patch
        checking = patch.trigger != nil
        defer { checking = false; if closed { list.checked(id, why) } }
        do { list.keep(try await list.client.host(.editRoutine(id, bot: list.bot.id, patch))); return !closed }
        catch let e as SettingsRefused { why = Sealed.visible(e.words) }
        catch is HostSettingsNotOffered { why = HostSettingsNotOffered.line }
        catch { why = unsureSave }
        return false
    }
}
