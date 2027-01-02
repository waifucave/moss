import Foundation
import Observation

/// One ordered section of the selected environment's settings list.
public struct SettingsSectionGroup: Identifiable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var entries: [SettingsEntry]
    public init(id: String, title: String, entries: [SettingsEntry]) {
        self.id = id
        self.title = title
        self.entries = entries
    }
}

/// A choice marked `confirm` waiting for the person's one plain confirmation alert before `settings.set` is sent.
public struct PendingSettingConfirmation: Identifiable, Hashable, Sendable {
    public var id: String { "\(computer)|\(entry.id)|\(choice.id)" }
    public var computer: String
    public var entry: SettingsEntry
    public var choice: SettingChoice
    public init(computer: String, entry: SettingsEntry, choice: SettingChoice) {
        self.computer = computer
        self.entry = entry
        self.choice = choice
    }
}

/// The Settings screen: every environment's settings from the engine's one settings list, plus this phone's pairing and about rows.
@MainActor @Observable
public final class SettingsModel {
    public private(set) var hosts: [PairedHost] = []
    public private(set) var computer: PairedComputer?
    public private(set) var connection: ConnectionState = .connected
    public private(set) var environments: [SettingsComputerList] = []
    public var selectedEnvironment: String = ""
    public private(set) var olderMoss = false
    public private(set) var loadedSettings = false
    /// The last read of the list came to nothing.
    private var listFailed = false
    private var listRefusal: String?
    @ObservationIgnored private var readNumber = 0
    private var savingKeys: Set<String> = []
    /// The rows that carry the card's line, copied from the environment's own pages.
    private var cardKeys: Set<String> = []
    public private(set) var pendingConfirmation: PendingSettingConfirmation?
    public private(set) var rowErrors: [String: String] = [:]
    /// Editable drafts for `number` and `text` fields only; secrets are never stored in this model.
    public var drafts: [String: String] = [:]
    public private(set) var remoteChoices: [String: [SettingChoice]] = [:]
    /// The lists that aren't all there is.
    private var openLists: Set<String> = []
    public private(set) var loadingChoices: Set<String> = []
    public private(set) var choicesErrors: [String: String] = [:]
    public var confirmingUnpair = false
    public var confirmingRemoveHost: PairedHost?
    public private(set) var switchingHost = false
    public private(set) var hostError: String?
    public let app: PhoneApp
    public let version: String
    /// When this app was built and from which commit; nil for a build that wasn't stamped.
    public let built: String?
    @ObservationIgnored public private(set) var reloadTask: Task<Void, Never>?
    @ObservationIgnored let client: EngineClient
    /// The pages of settings on the screen that are drawn from this (`settingsPage`). The Code app follows some settings while none is.
    @ObservationIgnored var openPages = 0
    /// The paired environment's own pages beside the list; `hostRevision` moves when they are to be read again.
    public let host: HostSettingsModel
    public private(set) var hostRevision = 0
    /// The icons of the apps in OpenSky's list.
    public let icons: AppIcons

    public let olderMossLine = "Update MOSS on this environment to view and change its settings here."

    /// Another environment this model is about, by name, for a connector's page of its own; nil for Settings.
    public let there: String?

    public init(client: EngineClient, app: PhoneApp = .moss, version: String = SettingsModel.bundleVersion(), built: String? = SettingsModel.bundleBuilt(), there: String? = nil) {
        self.there = there
        self.built = built
        self.client = client
        self.app = app
        self.version = version
        host = HostSettingsModel(client: client, app: app, there: there)
        icons = AppIcons(client: client)
    }

    /// What one bot should do, for the Instructions tab of its settings.
    func instructions(of bot: String) -> BotInstructionsModel { BotInstructionsModel(bot: bot, client: client) }

    nonisolated public static func bundleVersion(_ bundle: Bundle = .main) -> String {
        let v = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        let b = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        return "\(v) (\(b))"
    }
    nonisolated public static func bundleBuilt(_ bundle: Bundle = .main) -> String? {
        builtLine(at: bundle.object(forInfoDictionaryKey: "MossBuiltAt") as? String, commit: bundle.object(forInfoDictionaryKey: "MossCommit") as? String)
    }
    /// "23 Dec 2026 at 00:48 · 83e38dfb".
    nonisolated static func builtLine(at: String?, commit: String?) -> String? {
        let date = at.flatMap(TimeInterval.init).map { Date(timeIntervalSince1970: $0).formatted(date: .abbreviated, time: .shortened) }
        let parts = [date, commit].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    public var selectedList: SettingsComputerList? {
        // Never another one's in its place: what is entered goes to the environment that was named.
        if let there { return environments.first { $0.computer == there } }
        if let found = environments.first(where: { $0.computer == selectedEnvironment }) { return found }
        return environments.first(where: \.isSelf) ?? environments.first
    }

    /// Sections in the list's order, filtered to this app and known kinds; empty sections are omitted.
    public var sections: [SettingsSectionGroup] {
        guard let list = selectedList else { return [] }
        var order: [String] = []
        var grouped: [String: [SettingsEntry]] = [:]
        for entry in list.entries {
            guard entry.shown(in: app), entry.knownKind != nil else { continue }
            if grouped[entry.section] == nil { order.append(entry.section) }
            grouped[entry.section, default: []].append(entry)
        }
        return order.compactMap { sectionId in
            guard let items = grouped[sectionId], !items.isEmpty else { return nil }
            return SettingsSectionGroup(id: sectionId, title: Self.sectionTitle(for: sectionId, entries: items), entries: items)
        }
    }

    private var shardOwner: SettingsComputerList? {
        guard app == .code else { return nil }
        return environments.first(where: \.isSelf)
    }

    private var shardEntry: SettingsEntry? {
        shardOwner?.entries.first {
            $0.id == ShardDesign.setting && $0.belongs == .person && $0.knownKind == .text && $0.shown(in: .code)
        }
    }

    var shardDesign: ShardDesign {
        guard case .text(let raw)? = shardEntry?.value else { return .standard }
        return ShardDesign.read(raw)
    }

    var canSaveShard: Bool {
        guard let owner = shardOwner, owner.online, !owner.older else { return false }
        return shardEntry?.change == .yes
    }

    private(set) var shardRefusal: String?
    func saveShard(_ design: ShardDesign) async -> Bool {
        shardRefusal = nil
        guard canSaveShard, let owner = shardOwner, let text = design.wire else { return false }
        do {
            let saved = try await client.settingsSet(computer: owner.computer, id: ShardDesign.setting, value: .text(text), confirmed: false)
            guard shardOwner?.device == owner.device, saved.id == ShardDesign.setting, saved.belongs == .person,
                  case .text(let raw)? = saved.value, ShardDesign.read(raw) == design else { return false }
            replace(saved, in: owner.computer)
            return true
        } catch let refusal as SettingsRefused {
            if shardOwner?.device == owner.device { shardRefusal = refusal.words }
            return false
        } catch { return false }
    }

    public func entry(id: String) -> SettingsEntry? {
        selectedList?.entries.first { $0.id == id }
    }

    public func canEdit(_ entry: SettingsEntry) -> Bool {
        guard let list = selectedList, list.online, !list.older else { return false }
        guard let kind = entry.knownKind, kind != .state else { return false }
        return entry.change == .yes || entry.change == .confirm || askingField(entry) != nil
    }

    /// The card a press here raised was answered: what it changed is read again.
    func cardSettled() async {
        host.cardSettled()
        for key in cardKeys { rowErrors[key] = nil }
        cardKeys = []
        await reloadSettings()
    }

    /// The pages of the paired environment itself: never of another one the list also shows.
    public var hostHere: Bool { host.offered && selectedList.map { $0.isSelf && $0.online && !$0.older } == true }
    /// The paired environment's own pages are missing because they couldn't be read: the first page says so, with "Try again".
    var pagesMissing: Bool { there == nil && host.unread && selectedList.map { $0.isSelf && $0.online && !$0.older } == true }
    /// Whether the tabs may be drawn: the paired environment's pages have been asked for once.
    public var tabsReady: Bool { host.checked || (there == nil && selectedList?.isSelf != true) }
    /// The environment these settings are of, by the name the person knows it by.
    var named: String? { there ?? computer?.name }
    /// "On Studio", where the person has more than one: said by the fields, so it is clear where a key goes.
    var place: String? { environments.count > 1 ? selectedList.map { "On " + $0.computer } : nil }

    /// A plugin's field that decides what the plugin runs or reaches: the list says it can't be changed there, and the plugin's own call
    /// asks on the engine's card. A key never goes this way.
    func askingField(_ entry: SettingsEntry) -> (plugin: String, key: String)? {
        guard hostHere, entry.change == .no, entry.id.hasPrefix("plugin:"), let kind = entry.knownKind, kind != .state, kind != .secret else { return nil }
        let rest = entry.id.dropFirst("plugin:".count)
        guard let dot = rest.firstIndex(of: ".") else { return nil }
        return (String(rest[..<dot]), String(rest[rest.index(after: dot)...]))
    }

    public func load() async {
        hosts = await client.hosts()
        computer = await client.pairedComputer
        connection = await client.connectionState()
        if computer == nil {
            resetHostSettings()
            loadedSettings = true
            return
        }
        await reloadSettings()
    }

    private func resetHostSettings() {
        readNumber += 1
        listRefusal = nil
        shardRefusal = nil
        listFailed = false
        host.reset()
        environments = []
        selectedEnvironment = ""
        olderMoss = false
        pendingConfirmation = nil
        rowErrors = [:]
        cardKeys = []
        drafts = [:]
        remoteChoices = [:]
        loadingChoices = []
        choicesErrors = [:]
    }

    public func switchHost(id: String) async -> PairedComputer? {
        guard !switchingHost, let target = hosts.first(where: { $0.id == id }) else { return nil }
        if target.isActive { return computer }
        switchingHost = true
        hostError = nil
        defer { switchingHost = false }
        do {
            let next = try await client.selectHost(id: id)
            resetHostSettings()
            await load()
            return next
        } catch {
            hostError = await HostSwitch.words(for: error, to: id, client, app: app)
            return nil
        }
    }

    public func requestRemoveHost(_ host: PairedHost) {
        confirmingRemoveHost = host
    }

    public func cancelRemoveHost() {
        confirmingRemoveHost = nil
    }

    public func confirmRemoveHost(id: String? = nil) async -> (removedID: String, nextActive: PairedComputer?, switched: Bool)? {
        guard let id = id ?? confirmingRemoveHost?.id,
              let target = hosts.first(where: { $0.id == id }), !target.joined else { return nil }
        if confirmingRemoveHost?.id == id { confirmingRemoveHost = nil }
        hostError = nil
        let wasActive = target.isActive
        let next = await client.removeHost(id: target.id)
        if wasActive { resetHostSettings() }
        await load()
        return (target.id, next, wasActive)
    }

    public func hostAdded(_ next: PairedComputer) async {
        hostError = nil
        resetHostSettings()
        await load()
    }

    public func pairingModelForAddHost() -> PairingModel {
        PairingModel(client: client, app: app)
    }

    /// Loads and listens to live events while the Settings screen is open (cancelled automatically when the sheet closes).
    public func run() async {
        let stream = await client.events()
        await load()
        await withTaskExecutorPreference(OwnQueue.link) {
            for await event in stream {
                if Task.isCancelled { break }
                apply(event)
            }
        }
    }

    public func reloadSettings() async {
        readNumber += 1
        let read = readNumber
        do {
            let list = try await openPages > 0 ? client.settingsLook() : client.settingsList(computer: nil)
            guard read == readNumber, !Task.isCancelled else { return }
            olderMoss = false
            listRefusal = nil
            listFailed = list.isEmpty
            environments = list.map { environment in
                var shown = environment
                shown.entries = environment.entries.map(\.forBotSettings)
                return shown
            }
            if selectedEnvironment.isEmpty || !list.contains(where: { $0.computer == selectedEnvironment }) {
                selectedEnvironment = list.first(where: \.isSelf)?.computer ?? list.first?.computer ?? ""
            }
        } catch is SettingsNotOffered {
            guard read == readNumber, !Task.isCancelled else { return }
            olderMoss = true
            listRefusal = nil
            environments = []
        } catch {
            guard read == readNumber, !Task.isCancelled else { return }
            olderMoss = false
            listRefusal = (error as? SettingsRefused)?.words
            listFailed = true
            // Keep the last list shown if a refresh fails while offline or reconnecting.
        }
        loadedSettings = true
        hostRevision += 1
    }

    public func apply(_ event: EngineEvent) {
        switch event {
        case .hostChanged(let active):
            computer = active
            hostError = nil
            resetHostSettings()
            reloadTask?.cancel()
            reloadTask = Task { await self.load() }
        case .hostsChanged:
            Task { hosts = await client.hosts() }
        case .settingsChanged:
            reloadTask?.cancel()
            reloadTask = Task { await self.reloadSettings() }
        case .eventsMissed:
            reloadTask?.cancel()
            reloadTask = Task { await self.reloadSettings() }
        case .connection(let state):
            connection = state
            if case .connected = state {
                reloadTask?.cancel()
                reloadTask = Task { await self.reloadSettings() }
            }
        default:
            break
        }
    }

    // MARK: Row errors, drafts, and choices

    private func rowKey(computer: String, id: String) -> String { "\(computer)|\(id)" }

    private func choicesKey(computer: String, list: String) -> String { "\(computer)|\(list)" }

    public func error(for entry: SettingsEntry) -> String? {
        guard let env = selectedList?.computer else { return nil }
        return rowErrors[rowKey(computer: env, id: entry.id)]
    }

    public func draft(for entry: SettingsEntry) -> String {
        guard let env = selectedList?.computer else { return entry.value?.editableText ?? "" }
        return drafts[rowKey(computer: env, id: entry.id)] ?? (entry.value?.editableText ?? "")
    }

    public func setDraft(_ text: String, for entry: SettingsEntry) {
        guard entry.knownKind == .text || entry.knownKind == .number, let env = selectedList?.computer else { return }
        drafts[rowKey(computer: env, id: entry.id)] = text
    }

    public func choices(for entry: SettingsEntry) -> [SettingChoice] {
        if let inline = entry.choices { return inline }
        if let list = entry.choicesFrom, let env = selectedList?.computer {
            return remoteChoices[choicesKey(computer: env, list: list)] ?? []
        }
        return []
    }

    /// What the person typed, where it may be set as it stands: the list isn't all there is, and nothing on it is called that.
    public func typedChoice(_ text: String, for entry: SettingsEntry) -> String? {
        guard let list = entry.choicesFrom, let env = selectedList?.computer, openLists.contains(choicesKey(computer: env, list: list)) else { return nil }
        let own = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !own.isEmpty, !choices(for: entry).contains(where: { $0.value == .text(own) || $0.title == own }) else { return nil }
        return own
    }

    public func isLoadingChoices(for entry: SettingsEntry) -> Bool {
        guard let list = entry.choicesFrom, let env = selectedList?.computer else { return false }
        return loadingChoices.contains(choicesKey(computer: env, list: list))
    }

    public func choicesError(for entry: SettingsEntry) -> String? {
        guard let list = entry.choicesFrom, let env = selectedList?.computer else { return nil }
        return choicesErrors[choicesKey(computer: env, list: list)]
    }

    public func isCurrent(_ choice: SettingChoice, for entry: SettingsEntry) -> Bool {
        if choice.value == .null { return (entry.value?.editableText ?? "").isEmpty }
        return choice.value == entry.value
    }

    public func displayTitle(forChoice entry: SettingsEntry) -> String {
        if let match = choices(for: entry).first(where: { isCurrent($0, for: entry) }) {
            return match.value == .null ? phoneText("Default") : match.title
        }
        guard let current = entry.value, current != .null else { return "None" }
        return current.displayText
    }

    public func loadChoices(for entry: SettingsEntry) async {
        guard let list = entry.choicesFrom, let env = selectedList?.computer else { return }
        let key = choicesKey(computer: env, list: list)
        loadingChoices.insert(key)
        choicesErrors[key] = nil
        defer { loadingChoices.remove(key) }
        do {
            let loaded = try await client.settingsChoices(computer: env, list: list)
            remoteChoices[key] = loaded.choices
            if loaded.more { openLists.insert(key) } else { openLists.remove(key) }
        } catch let refused as SettingsRefused {
            choicesErrors[key] = refused.words
        } catch {
            // (A lost link's error has no words of its own.)
            choicesErrors[key] = phoneText("Couldn’t load this list. Check the linked environment.")
        }
    }

    // MARK: Edits

    /// One listed trait per edit. A rejected or superseded edit cannot be
    /// presented as a successful local save.
    func saveLook(bot: String, key: String, value: String) async -> Bool {
        let id = "bot:" + bot + "." + key
        guard let environment = selectedList, let field = entry(id: id),
              field.section == "bot:" + bot, field.belongs == .bot(bot),
              field.shown(in: .moss), field.change == .yes, canEdit(field) else { return false }
        if key == "name" {
            guard field.knownKind == .text, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  value.utf16.count <= 80 else { return false }
        } else {
            guard ["shape", "color", "eyes", "temper", "material"].contains(key), field.knownKind == .choice,
                  field.choices?.contains(where: { $0.value == .text(value) && !$0.confirm }) == true else { return false }
        }
        let row = rowKey(computer: environment.computer, id: id)
        rowErrors[row] = nil
        guard field.value != .text(value) else { return true }
        do {
            let saved = try await client.settingsSet(computer: environment.computer, id: id, value: .text(value), confirmed: false)
            guard saved.id == id, saved.belongs == field.belongs, saved.value == .text(value),
                  selectedList?.device == environment.device else { return false }
            replace(saved, in: environment.computer)
            return true
        } catch let refusal as SettingsRefused {
            rowErrors[row] = refusal.words
        } catch is SettingsNotOffered {
            rowErrors[row] = phoneText("Update MOSS on this environment to change this here.")
        } catch {
            rowErrors[row] = phoneText("That may not have been saved. Look before you try again.")
        }
        return false
    }

    public func setToggle(_ entry: SettingsEntry, to value: Bool) async {
        guard canEdit(entry), entry.knownKind == .toggle else { return }
        if entry.id == "model.local", value, entry.downloadBytes != nil, let env = selectedList?.computer {
            pendingConfirmation = PendingSettingConfirmation(computer: env, entry: entry, choice: SettingChoice(value: .bool(true), title: entry.title))
            return
        }
        await sendSet(entry, value: .bool(value), confirmed: false)
    }

    public func choose(_ entry: SettingsEntry, value: SettingValue, choice: SettingChoice? = nil) async {
        guard canEdit(entry), entry.knownKind == .choice else { return }
        if entry.value == value { return }
        let matched = choice ?? choices(for: entry).first(where: { $0.value == value })
        if matched?.off != nil { return }
        let download = entry.id == "model.localFiles" && (value == .text("on") || value == .text("again"))
        if download && entry.downloadBytes == nil, let env = selectedList?.computer {
            rowErrors[rowKey(computer: env, id: entry.id)] = phoneText("Update MOSS on this environment to change this here.")
            return
        }
        if let matched, download || (entry.change == .confirm && matched.confirm) {
            guard let env = selectedList?.computer else { return }
            pendingConfirmation = PendingSettingConfirmation(computer: env, entry: entry, choice: matched)
            return
        }
        await sendSet(entry, value: value, confirmed: false)
    }

    /// The person's yes to what was asked. The question hands over what it asked about: iOS takes the question away, and with it `pendingConfirmation`, before
    /// the button's task runs.
    public func confirm(_ pending: PendingSettingConfirmation) async {
        pendingConfirmation = nil
        await sendSet(pending.entry, computer: pending.computer, value: pending.choice.value, confirmed: true)
    }

    public func cancelConfirmation() {
        pendingConfirmation = nil
    }

    public func setNumber(_ entry: SettingsEntry, text: String) async {
        guard canEdit(entry), entry.knownKind == .number, let env = selectedList?.computer else { return }
        let key = rowKey(computer: env, id: entry.id)
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let number = Double(trimmed), number.isFinite else {
            rowErrors[key] = phoneText("{0} takes a number", phoneText(entry.title))
            return
        }
        await sendSet(entry, computer: env, value: .number(number), confirmed: false)
    }

    public func setText(_ entry: SettingsEntry, text: String) async {
        guard canEdit(entry), entry.knownKind == .text else { return }
        await sendSet(entry, value: .text(text), confirmed: false)
    }

    /// Sends a key once to the environment's secret store (or `nil` to remove it), the way of an entry card's answer. Neither this model nor a line it
    /// leaves ever holds it.
    @discardableResult
    public func setSecret(_ entry: SettingsEntry, value: String?) async -> Bool {
        guard canEdit(entry), entry.knownKind == .secret, let env = selectedList?.computer else { return false }
        let key = rowKey(computer: env, id: entry.id)
        guard !savingKeys.contains(key) else { return false }
        let typed = value?.trimmingCharacters(in: .whitespacesAndNewlines)
        if typed?.isEmpty == true { return false }
        savingKeys.insert(key)
        rowErrors[key] = nil
        defer { savingKeys.remove(key) }
        do {
            replace(try await client.saveSettingKey(computer: env, id: entry.id, value: typed), in: env)
            return true
        } catch is KeyNeedsUpdate {
            rowErrors[key] = phoneText("Update MOSS on {0} first: it is too old to take a key from this phone.", env)
        } catch {
            rowErrors[key] = typed == nil ? phoneText("That may not have been removed. Look before you try again.") : phoneText("That may not have been saved. Look before you try again.")
        }
        return false
    }
    /// Whether a key of this row is on its way.
    func saving(_ entry: SettingsEntry) -> Bool { selectedList.map { savingKeys.contains(rowKey(computer: $0.computer, id: entry.id)) } == true }

    // MARK: Before the environment has answered

    /// Why Settings has nothing of the environment yet; nil once its tabs are there, or when there is nothing to wait for.
    public enum Waiting: Equatable, Sendable { case loading, away, failed }
    public var waiting: Waiting? {
        if olderMoss || (loadedSettings && computer == nil) || (!environments.isEmpty && tabsReady) { return nil }
        if case .unreachable = connection, computer != nil { return .away }
        return environments.isEmpty && loadedSettings && listFailed ? .failed : .loading
    }
    public var waitingText: String? {
        let name = named
        switch waiting {
        case nil: return nil
        case .loading: return name.map { phoneText("Loading {0}'s settings", $0) } ?? phoneText("Loading your environment's settings")
        case .away: return phoneText("{0} is off or can't be reached. Its settings show here once it's back.", name ?? phoneText("Your environment"))
        case .failed: return listRefusal ?? name.map { phoneText("{0}'s settings didn't load.", $0) } ?? phoneText("Your environment's settings didn't load.")
        }
    }

    private func sendSet(_ entry: SettingsEntry, computer givenComputer: String? = nil, value: SettingValue, confirmed: Bool) async {
        guard let env = givenComputer ?? selectedList?.computer else { return }
        let key = rowKey(computer: env, id: entry.id)
        rowErrors[key] = nil
        let sentDraft = drafts[key]
        cardKeys.remove(key)
        if let field = askingField(entry) {
            if await host.setField(entry, plugin: field.plugin, key: field.key, value: value), host.notes[entry.id] == nil {
                if drafts[key] == sentDraft { drafts[key] = nil }
                await reloadSettings()
            }
            rowErrors[key] = host.notes[entry.id]
            if rowErrors[key] == phoneText(HostSettingsModel.cardNote) { cardKeys.insert(key) }
            return
        }
        do {
            let updated = try await client.settingsSet(computer: env, id: entry.id, value: value, confirmed: confirmed)
            replace(updated, in: env)
            if drafts[key] == sentDraft { drafts[key] = nil }
        } catch let refused as SettingsRefused {
            rowErrors[key] = refused.words
        } catch is SettingsNotOffered {
            rowErrors[key] = phoneText("Update MOSS on this environment to change this here.")
        } catch {
            rowErrors[key] = phoneText("That may not have been saved. Look before you try again.")
        }
    }

    private func replace(_ entry: SettingsEntry, in computer: String) {
        guard let ci = environments.firstIndex(where: { $0.computer == computer }),
              let ei = environments[ci].entries.firstIndex(where: { $0.id == entry.id }) else { return }
        environments[ci].entries[ei] = entry.forBotSettings
        environments[ci].asOf = max(environments[ci].asOf ?? 0, entry.asOf)
    }

    // MARK: Formatting

    /// Offline banner line for the selected environment: `"Offline · as of <time>"`, or `nil` when online.
    public func offlineAsOfText(now: Int64) -> String? {
        guard let list = selectedList, !list.online else { return nil }
        if let asOf = list.asOf {
            return phoneText("Offline · as of {0}", TimeText.divider(at: asOf, now: now))
        }
        return phoneText("Offline")
    }

    /// Older-MOSS line for a remote environment in the picker, or `nil` when current.
    public func olderEnvironmentText() -> String? {
        guard let list = selectedList, list.older else { return nil }
        return phoneText("Update MOSS on {0} to change its settings here.", list.computer)
    }

    public static func sectionTitle(for sectionId: String, entries: [SettingsEntry] = []) -> String {
        switch sectionId {
        case "account": return "Account"
        case "coding": return "Coding agent"
        case "keys": return "Keys and sign-ins"
        case "models": return "Models"
        case "devices": return "Devices"
        case "appearance": return "Appearance"
        case "notifications": return "Notifications"
        case "plugins": return "Plugins"
        case "tools": return "Tools"
        case "opensky": return "OpenSky"
        case "privacy": return "Private files"
        case "telemetry": return "Telemetry"
        case "levels": return "Approval level"
        default:
            if sectionId.hasPrefix("bot:") {
                if let first = entries.first?.title, let colon = first.range(of: ": ") {
                    let prefix = String(first[..<colon.lowerBound])
                    if !prefix.isEmpty { return prefix }
                }
                let raw = String(sectionId.dropFirst(4))
                return raw.prefix(1).uppercased() + raw.dropFirst()
            }
            if sectionId.hasPrefix("plugin:") {
                var raw = String(sectionId.dropFirst(7))
                if raw.hasPrefix("moss/") { raw = String(raw.dropFirst(5)) }
                return raw.prefix(1).uppercased() + raw.dropFirst()
            }
            return sectionId.prefix(1).uppercased() + sectionId.dropFirst()
        }
    }

    /// "Connected now", "Last seen 2 hours ago": when the link last carried anything.
    public func lastSeenText(now: Int64) -> String {
        if case .connected = connection { return phoneText("Connected now") }
        let at: Int64? = { if case .unreachable(let s) = connection { return s ?? computer?.lastSeen } else { return nil } }()
        guard let at else { return phoneText("Not reachable now") }
        let f = RelativeDateTimeFormatter(); f.locale = PhoneWords.current.locale; f.unitsStyle = .full
        let s = f.localizedString(for: Date(timeIntervalSince1970: Double(at) / 1000), relativeTo: Date(timeIntervalSince1970: Double(now) / 1000))
        return phoneText("Last seen {0}", s)
    }

    /// The paired environment's displays, to watch and drive one (Screen).
    public func displaysModel() -> ScreenDisplaysModel { ScreenDisplaysModel(client: client) }

    /// This phone has the environment by one pairing with all of them: it leaves them all, never one.
    public var leavesAll: Bool { hosts.first(where: \.isActive)?.joined == true }
    /// The environment asks with its own card; while it can't be reached, the phone asks and forgets them by itself.
    public func leave() async {
        let up = hosts.first(where: \.isActive)?.reachable != false
        if up, host.devices.isEmpty { await host.refresh() }
        guard up, let me = host.devices.first(where: \.isCaller) else { confirmingUnpair = true; return }
        await host.leave(me)
    }

    /// The person confirmed. Forgets the active host; switches to another host if one remains, or back to the pairing screen.
    public func unpair() async {
        await client.unpair()
        resetHostSettings()
        await load()
        confirmingUnpair = false
    }
}
