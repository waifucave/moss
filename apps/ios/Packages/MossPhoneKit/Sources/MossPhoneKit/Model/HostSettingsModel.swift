import Foundation
import Observation

/// Settings' own pages of the paired environment (plugins, tools, private files, saved secrets, providers with no key, devices): what
/// the engine holds now, one change at a time per row, and the line a change left. No typed key or secret is ever kept here.
@MainActor @Observable
public final class HostSettingsModel {
    /// The first read has ended: until then the tabs aren't drawn, so the list never moves under a finger.
    public private(set) var checked = false
    /// The environment serves these pages to a phone. An older one keeps the settings list's own tabs.
    public private(set) var offered = false
    /// The pages were asked for and never read since, by an environment that isn't too old for them: they are missing, and nothing else says so.
    private(set) var unread = false
    public private(set) var plugins: [HostPlugin] = []
    public private(set) var devices: [HostDevice] = []
    public private(set) var rules: [ReadRule] = []
    public private(set) var muted: [String]?
    public private(set) var tools: [HostToolGroup]?
    /// The connectors that list no tools until they are connected.
    public private(set) var waitingTools: [HostToolGroup] = []
    public private(set) var secrets: [SavedSecret]?
    /// The sign-ins of the connectors that have some, by plugin; read while its page is open.
    public private(set) var signIns: [String: [ServiceSignIn]] = [:]
    public private(set) var providers: [KeylessProvider]?
    public private(set) var bots: [String: String] = [:]
    private(set) var archivedBots: [ArchivedBot] = []
    /// What this environment's MOSS lets a phone do beyond the lists above (`session.phoneFeatures`).
    private(set) var features: Set<String> = []
    /// Who is signed in, by the environment's name; "" for the one this phone is with.
    private(set) var accounts: [String: HostAccount] = [:]
    /// The environments a sign-in waits for in their browsers.
    private(set) var signingIn: Set<String> = []
    private(set) var onePicks: [OnePick]?
    public private(set) var busy: Set<String> = []
    public private(set) var notes: [String: String] = [:]
    private(set) var readNotes: [String: String] = [:]
    private var providerRead = 0

    private func reason(_ error: Error) -> String {
        if let said = error as? SettingsRefused, !said.words.isEmpty { return engineWords(said.words) }
        return phoneText("Couldn’t load this list. Check the linked environment.")
    }
    /// The engine's card for the last change, until it is answered or put away.
    public var raisedCard: String?
    /// The rows whose line says to look for the card.
    @ObservationIgnored private var cardRows: Set<String> = []

    public static let cardNote = "Look for the card to confirm."
    /// (A time-out, or a link lost after sending: it may have been kept.)
    public static func notChanged(_ what: String) -> String { phoneText("{0} may not have been changed. Look before you try again.", phoneText(what)) }

    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored let app: PhoneApp
    /// The other environment whose plugins these are, by name; nil for the one this phone is with.
    let there: String?
    /// Moves when the host changes: an answer of the one before is let go.
    @ObservationIgnored private var turn = 0

    public init(client: EngineClient, app: PhoneApp, there: String? = nil) {
        self.client = client
        self.app = app
        self.there = there
    }

    func reset() {
        turn += 1
        readNotes = [:]
        checked = false; offered = false; unread = false
        features = []; accounts = [:]; signingIn = []; onePicks = nil
        plugins = []; devices = []; rules = []; bots = [:]; archivedBots = []
        muted = nil; tools = nil; waitingTools = []; secrets = nil; providers = nil; signIns = [:]
        busy = []; notes = [:]; cardRows = []; raisedCard = nil
    }

    // MARK: Reading

    /// What the first page needs, and every page that was opened, read again.
    public func refresh() async {
        let mine = turn
        if let there {
            // Of another environment only its plugins are looked at from here.
            await read(.plugins(there: there), row: "pages") { plugins = $0 }
            if mine == turn { checked = true }
            return
        }
        async let list = client.host(HostRequest.plugins)
        async let paired = client.host(HostRequest.devices)
        async let kept = client.host(HostRequest.reads)
        do {
            let read = try await (list, paired, kept)
            guard mine == turn else { return }
            (plugins, devices, rules) = read
            readNotes["pages"] = nil
            offered = true; unread = false
        } catch is HostSettingsNotOffered {
            guard mine == turn else { return }
            offered = false; unread = false
            readNotes["pages"] = phoneText(HostSettingsNotOffered.line)
        } catch {
            guard mine == turn, !Task.isCancelled else { return }
            readNotes["pages"] = reason(error)
            unread = !offered
            // Offline or reconnecting: the last read stays.
        }
        guard mine == turn else { return }
        checked = true
        guard offered else { return }
        if app == .moss { await read(.archivedBots) { archivedBots = $0 } }
        features = Set((try? await client.phoneControls())?.features ?? [])
        guard mine == turn else { return }
        if offers("account") { for environment in Set(accounts.keys).union([""]) { await loadAccount(environment) } }
        if onePicks != nil { await loadOnePicks() }
        if muted != nil { await loadMuted() }
        if tools != nil { await loadTools() }
        if secrets != nil { await loadSecrets() }
        if providers != nil { await loadProviders() }
    }

    /// Asked for in this order; an answer that comes after a later one's would put back what was changed in between.
    @ObservationIgnored private var asked = 0
    @ObservationIgnored private var kept: [String: Int] = [:]
    private func read<A>(_ request: HostRequest<A>, row: String? = nil, _ keep: (A) -> Void) async {
        let mine = turn
        asked += 1
        let order = asked
        do {
            let answer = try await client.host(request)
            guard mine == turn, !Task.isCancelled else { return }
            if let row {
                guard order > kept[row] ?? 0 else { return }
                kept[row] = order
                readNotes[row] = nil
            }
            keep(answer)
        } catch {
            guard mine == turn, !Task.isCancelled, let row, order > kept[row] ?? 0 else { return }
            readNotes[row] = reason(error)
        }
    }
    func offers(_ feature: String) -> Bool { features.contains(feature) }

    func loadAccount(_ environment: String) async {
        await read(.account(on: environment.isEmpty ? nil : environment), row: "account:" + environment) {
            accounts[environment] = $0
            if $0.signedIn { signingIn.remove(environment) }
        }
    }
    /// The page to sign in opens in that environment's browser, and its MOSS hears when it is done.
    func signIn(_ service: HostAccount.Service, _ environment: String) async {
        let done = await change("account:" + environment, "Account") { try await client.host(.signIn(service, on: environment.isEmpty ? nil : environment)); return .applied }
        if done { signingIn.insert(environment) }
        else if notes["account:" + environment] == Self.notChanged("Account") { notes["account:" + environment] = phoneText("MOSS couldn’t sign you in. Try signing in again.") }
    }
    func signOut(_ environment: String) async {
        let done = await change("account:" + environment, "Account") { try await client.host(.signOut(on: environment.isEmpty ? nil : environment)); return .applied }
        if !done, notes["account:" + environment] == Self.notChanged("Account") { notes["account:" + environment] = phoneText("MOSS couldn’t confirm sign-out. Check your account in Settings.") }
        await loadAccount(environment)
    }

    func loadOnePicks() async { await read(.onePicks) { onePicks = $0 } }
    func choose(_ filler: OnePick.Filler, for pick: OnePick) async {
        guard filler.id != pick.active else { return }
        await change("pick:" + pick.id, pick.title) { try await client.host(.setOnePick(pick.id, filler)); return .applied }
        await loadOnePicks()
    }

    public func loadMuted() async { await read(.muted, row: "muted") { muted = $0 } }
    public func loadTools() async {
        await read(.tools, row: "tools") { tools = $0.filter { !$0.waits }; waitingTools = $0.filter(\.waits) }
        // A kept rule names its bot by its id; MOSS shows the bot's name.
        if app == .moss, let list = try? await client.bots() { bots = Dictionary(list.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a }) }
    }
    public func loadSignIns(_ plugin: String) async { await read(.serviceSignIns(plugin, there: there), row: "signIn:" + plugin) { signIns[plugin] = $0 } }
    public func loadSecrets() async { if app == .moss { await read(.secrets, row: "secrets") { secrets = $0 } } }

    /// Every provider that takes a key and has none: each plugin that is on says its own sign-ins, a few at a time.
    public func loadProviders() async {
        let mine = turn
        let client = self.client
        providerRead += 1
        let read = providerRead
        let on = plugins.filter(\.enabled)
        var problem: String?
        var found: [KeylessProvider] = []
        for start in stride(from: 0, to: on.count, by: 8) {
            let some = Array(on[start..<min(start + 8, on.count)])
            await withTaskGroup(of: Result<[KeylessProvider], Error>.self) { group in
                for p in some {
                    group.addTask {
                        do {
                            let signIns = try await client.host(HostRequest.signIns(p.id))
                            return .success(signIns.filter { !$0.stored }.map { s in
                                KeylessProvider(plugin: p.id, index: s.index, name: signIns.count > 1 && s.secret != nil ? "\(p.name) · \(s.secret!)" : p.name, onComputer: s.onComputer, saved: s.saved)
                            })
                        } catch { return .failure(error) }
                    }
                }
                for await result in group {
                    switch result {
                    case .success(let rows): found += rows
                    case .failure(let error): if problem == nil { problem = reason(error) }
                    }
                }
            }
            guard mine == turn, read == providerRead, !Task.isCancelled else { return }
        }
        readNotes["providers"] = problem
        providers = found.sorted { ($0.name.lowercased(), $0.id) < ($1.name.lowercased(), $1.id) }
    }

    public func botName(_ id: String) -> String {
        if id.isEmpty { return "Coding sessions" }
        if let name = bots[id] { return name }
        let last = id.split(separator: "/").last.map(String.init) ?? id
        return last.prefix(1).uppercased() + last.dropFirst()
    }

    // MARK: Changing

    /// One change of a row: refused in the engine's words, or a plain line; a change that waits for its card says so.
    @discardableResult
    func change(_ row: String, _ what: String, _ work: () async throws -> HostOutcome) async -> Bool {
        guard !busy.contains(row) else { return false }
        let mine = turn
        busy.insert(row)
        notes[row] = nil
        cardRows.remove(row)
        do {
            let outcome = try await work()
            guard mine == turn else { return false }
            busy.remove(row)
            if case .card(let id) = outcome { notes[row] = phoneText(Self.cardNote); cardRows.insert(row); raisedCard = id }
            return true
        } catch {
            guard mine == turn else { return false }
            busy.remove(row)
            notes[row] = (error as? SettingsRefused).map { engineWords($0.words) } ?? (error is HostSettingsNotOffered ? phoneText(HostSettingsNotOffered.line) : Self.notChanged(what))
            return false
        }
    }

    public func setPlugin(_ plugin: HostPlugin, enabled: Bool) async {
        guard plugin.enabled != enabled else { return }
        let done = await change("plugin:" + plugin.id, plugin.name) { try await client.host(.setPlugin(plugin.id, enabled: enabled, there: there)) }
        if done, notes["plugin:" + plugin.id] == nil, let i = plugins.firstIndex(where: { $0.id == plugin.id }) {
            plugins[i].enabled = enabled
            plugins[i].state = enabled ? .running : .off
        }
        await read(.plugins(there: there)) { plugins = $0 }
    }
    public func setMuted(_ plugin: HostPlugin, _ mute: Bool) async {
        await change("mute:" + plugin.id, "Notifications") {
            try await client.host(.setMuted(plugin.id, mute))
            muted = (muted ?? []).filter { $0 != plugin.id } + (mute ? [plugin.id] : [])
            return .applied
        }
    }
    /// The engine asks on its own card; nothing goes before the person's answer there.
    func archive(_ bot: Bot) async -> Bool {
        let row = "archive:" + bot.id
        let sent = await change(row, bot.name) { try await client.host(.archiveBot(bot.id)) }
        return sent && notes[row] == nil
    }
    func restore(_ bot: ArchivedBot) async {
        let row = "restore:" + bot.id
        if await change(row, bot.name, { try await client.host(.restoreBot(bot.id)) }), notes[row] == nil {
            archivedBots.removeAll { $0.id == bot.id }
        }
    }

    public func remove(_ plugin: HostPlugin) async {
        if await change("remove:" + plugin.id, plugin.name, { try await client.host(.removePlugin(plugin.id)) }), notes["remove:" + plugin.id] == nil { await refresh() }
    }
    func setField(_ entry: SettingsEntry, plugin: String, key: String, value: SettingValue) async -> Bool {
        await change(entry.id, entry.title) { try await client.host(.setField(plugin: plugin, key: key, value: value)) }
    }

    private static func toolRow(_ server: String, _ tool: String?) -> String { "tool:\(server)/\(tool ?? "*")" }
    public func note(server: String, tool: String?) -> String? { notes[Self.toolRow(server, tool)] }
    private func editTools(_ server: String, _ tool: String?, _ edit: (inout HostTool) -> Void) {
        guard let g = tools?.firstIndex(where: { $0.server == server }) else { return }
        for t in tools![g].tools.indices where tool == nil || tools![g].tools[t].name == tool { edit(&tools![g].tools[t]) }
    }
    public func setTool(server: String, tool: String?, permission: ToolPermission) async {
        await change(Self.toolRow(server, tool), "The tool") {
            try await client.host(.setTool(server: server, tool: tool, permission: permission))
            editTools(server, tool) { $0.permission = permission; $0.isNew = false }
            return .applied
        }
        await loadTools()
    }
    /// Every tool of one group at once (`part`: the group, for the line its row keeps).
    public func setTools(server: String, part: HostToolPart, permission: ToolPermission) async {
        let names = part.tools.map(\.name)
        await change(Self.toolRow(server, "group:" + part.id), "The tools") {
            try await client.host(.setTools(server: server, tools: names, permission: permission))
            for n in names { editTools(server, n) { $0.permission = permission; $0.isNew = false } }
            return .applied
        }
        await loadTools()
    }
    public func note(server: String, part: HostToolPart) -> String? { note(server: server, tool: "group:" + part.id) }
    public func setTool(server: String, tool: String?, availability: ToolAvailability) async {
        await change(Self.toolRow(server, tool), "The tool") {
            try await client.host(.setTool(server: server, tool: tool, availability: availability))
            editTools(server, tool) { $0.availability = availability }
            return .applied
        }
        await loadTools()
    }
    public func takeBack(server: String, tool: String, bot: String) async {
        await change(Self.toolRow(server, tool), "The rule") {
            try await client.host(.takeBack(server: server, tool: tool, bot: bot))
            editTools(server, tool) { $0.rules.removeAll { $0.bot == bot } }
            return .applied
        }
        await loadTools()
    }

    /// Whether the place was kept; the engine makes the rule of what was typed.
    public func addPrivate(_ place: String) async -> Bool {
        let typed = place.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return false }
        return await change("reads.add", "Private files") { rules = try await client.host(.denyRead(typed)); return .applied }
    }
    public func removePrivate(_ rule: ReadRule) async {
        await change("reads:" + rule.rule, "Private files") { rules = try await client.host(.allowRead(rule.rule)); return .applied }
    }

    /// Sends a typed secret once. Neither this model nor its line ever holds it.
    public func saveSecret(name: String, purpose: String, value: String) async -> Bool {
        let done = await change("secret", "Saved secrets") { try await client.saveSecret(name: name, purpose: purpose, value: value); return .applied }
        if done { await loadSecrets() } else { unsure("secret", "Saved secrets", phoneText("The secret may not have been saved. Look before you try again.")) }
        return done
    }
    public func removeSecret(_ name: String) async -> Bool {
        await change("secret", "Saved secrets") { secrets = try await client.host(.removeSecret(name)); return .applied }
    }
    /// Sends a provider's key once.
    public func saveKey(_ provider: KeylessProvider, key: String) async -> Bool {
        var taken = false
        let done = await change("key", provider.name) { taken = try await client.saveProviderKey(plugin: provider.plugin, index: provider.index, key: key); return .applied }
        guard done else { unsure("key", provider.name, phoneText("The key may not have been saved. Look before you try again.")); return false }
        guard taken else { notes["key"] = phoneText("The key wasn't taken."); return false }
        providers?.removeAll { $0.id == provider.id }
        return true
    }
    /// Has the environment use the key it already has for another provider. The key itself never comes to this phone.
    public func useSavedKey(_ provider: KeylessProvider) async -> Bool {
        guard let saved = provider.saved else { return false }
        let done = await change("key", provider.name) { _ = try await client.providerBrowser(plugin: provider.plugin, index: saved); return .applied }
        guard done else { unsure("key", provider.name, phoneText("The key may not have been saved. Look before you try again.")); return false }
        providers?.removeAll { $0.id == provider.id }
        return true
    }
    /// A save that went unanswered is named for what was typed. A reason the environment gave, and a line that stands already, stay.
    private func unsure(_ row: String, _ what: String, _ line: String) {
        if notes[row] == Self.notChanged(what) { notes[row] = line }
    }
    func cardSettled() {
        raisedCard = nil
        for row in cardRows { notes[row] = nil }
        cardRows = []
    }
    public func clearNote(_ row: String) { notes[row] = nil }

    public func rename(_ device: HostDevice, to name: String) async -> Bool {
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty, typed != device.name else { return false }
        let done = await change("device:" + device.id, "The name") { try await client.host(.renameDevice(device.id, name: typed)) }
        await read(.devices) { devices = $0 }
        return done
    }
    /// `from`: the device whose page it was asked on.
    public func makeMain(_ device: HostDevice, from: HostDevice? = nil) async {
        await change("device:" + (from ?? device).id, "The main environment") { try await client.host(.makeMain(device.id)) }
        await read(.devices) { devices = $0 }
    }
    /// The engine asks on its own card, as it does at the environment.
    public func remove(_ device: HostDevice) async {
        await change("device:" + device.id, device.name) { try await client.host(.removeDevice(device.id)) }
        await read(.devices) { devices = $0 }
    }
    /// This phone leaves all of the person's environments; it answers the card itself.
    public func leave(_ device: HostDevice) async {
        await change("device:" + device.id, device.name) { try await client.host(.leaveDevices()) }
    }
}
