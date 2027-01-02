import SwiftUI
import UIKit

/// Settings, as on the desktop: a first page of tabs (this phone's own at the top, then one per section of the environment's
/// settings list, in its order), each pushing its own page; a search over every setting names the tab each is in.
public struct SettingsScreen: View {
    @Environment(\.dynamicTypeSize) private var letters
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var model: SettingsModel
    let appName: String
    let bot: Bot?
    /// With a bot: its look and its name alone.
    let botLook: Bool
    let onLookSaved: (String, String) -> Void
    let simulatedCamera: Bool
    /// The app's pending cards: the one a press here raises is shown over Settings, as on the desktop.
    let cards: CardsModel?
    let onHostChanged: ((PairedComputer?, String?) -> Void)?
    let onUnpaired: () -> Void
    let onDone: () -> Void
    @Environment(\.nowMs) private var nowOverride
    @State private var helpEntry: SettingsEntry?
    @Environment(\.demoExamples) private var examples
    @State private var addHostModel: PairingModel?
    @Environment(\.codePages) private var historyPages
    @State private var path: [SettingsPage] = []
    @State private var query = ""
    @State private var showsScreen = false
    /// A raised card the person put away without answering.
    @State private var setAside: String?
    @Environment(\.settingsOpensAt) private var opensAt
    @Environment(\.codeSetting) private var codeSetting
    @Environment(\.openURL) private var openURL
    @Environment(SessionsListModel.self) private var sessions: SessionsListModel?
    @Environment(\.startsSession) private var startsSession

    public init(
        model: SettingsModel,
        appName: String,
        bot: Bot? = nil,
        botLook: Bool = false,
        onLookSaved: @escaping (String, String) -> Void = { _, _ in },
        simulatedCamera: Bool = false,
        cards: CardsModel? = nil,
        onHostChanged: ((PairedComputer?, String?) -> Void)? = nil,
        onUnpaired: @escaping () -> Void,
        onDone: @escaping () -> Void
    ) {
        self.model = model
        self.appName = appName
        self.bot = bot
        self.botLook = botLook
        self.onLookSaved = onLookSaved
        self.simulatedCamera = simulatedCamera
        self.cards = cards
        self.onHostChanged = onHostChanged
        self.onUnpaired = onUnpaired
        self.onDone = onDone
    }

    /// The guide is through: a new session, where the app starts one.
    private func onStart() { onDone(); startsSession?() }
    private var nowMs: Int64 { nowOverride ?? Int64(Date().timeIntervalSince1970 * 1000) }

    public var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let bot, let engine = model.client as? DemoEngineClient {
                    DemoBotTask(bot: bot, engine: engine, close: onDone)
                } else if let bot {
                    BotLookEditor(bot: bot, only: botLook, model: model, onChange: onLookSaved,
                                  onHelp: { helpEntry = $0 }, onDone: onDone)
                } else { firstPage }
            }
                .navigationDestination(for: SettingsPage.self) { page in
                    switch page {
                    case .phone: phonePage
                    case .about: aboutPage
                    case .licences: LicencesPage(appName: appName)
                    case .licence(let part): LicencePage(part: part)
                    case .shard: ShardCreator(model: model)
                    case .tab(let id, let focus): tabPage(id, focus: focus)
                    case .plugin(let id, let focus): PluginPage(model: model, id: id, onHelp: { helpEntry = $0 }).id(focus)
                    case .modelPlugins: ModelPluginsPage(model: model)
                    case .tools(let server): PluginToolsPage(model: model, server: server)
                    case .tool(let server, let name): ToolPage(model: model, server: server, name: name)
                    case .provider(nil): AddProviderPage(model: model)
                    case .provider(let id?): ProviderKeyPage(model: model, id: id, onSaved: { path.removeLast(min(2, path.count)) })
                    case .secret(let name): SecretPage(model: model, name: name, onDone: { if !path.isEmpty { path.removeLast() } })
                    case .device(let id): DevicePage(model: model, id: id, now: nowMs)
                    case .setup: SetupPage(model: model) { onStart() }
                    case .settingsFile: if let list = model.selectedList { SettingsFilePage(client: model.client, environment: list.computer) }
                    case .usage: if let sessions { UsageList(client: model.client, sessions: sessions).navigationTitle(phoneText("Usage")).navigationBarTitleDisplayMode(.inline) }
                    case .otherAgents: OtherAgentsPage(model: model)
                    case .choices(let id): if let entry = model.entry(id: id) { SettingsChoicePickerScreen(model: model, entry: entry) }
                    }
                }
        }
        .onChange(of: path) { _, next in if model.app == .code { historyPages?.settings = next } }
        .onAppear {
            if model.app == .code, let saved = historyPages?.settings, !saved.isEmpty, path.isEmpty { path = saved; return }
            if model.app == .code, let codeSetting, path.isEmpty { path = [codeSetting]; return }
            // For pictures and tests (Debug): open at one tab.
            if model.app == .code, opensAt == "shard", path.isEmpty { path = [.shard]; return }
            if bot == nil, let opensAt, !opensAt.hasPrefix("bot:"), path.isEmpty { path = Self.place(opensAt) }
        }
        .task(id: model.hostRevision) {
            guard bot == nil, model.hostRevision > 0, !model.olderMoss else { return }
            await model.host.refresh()
            #if DEBUG
            // For pictures: `plugins|weather|remove` presses that page's Remove once.
            if let part = opensAt?.split(separator: "|"), part.count == 3, part[0] == "plugins", part[2] == "remove", model.host.raisedCard == nil, setAside == nil,
               let plugin = model.host.plugins.first(where: { $0.id == part[1] }) { await model.host.remove(plugin) }
            #endif
        }
        .sheet(isPresented: Binding(get: { raised != nil && raised != setAside }, set: { if !$0 { setAside = raised } })) {
            if let cards, let raised {
                NeedsYouSheet(cards: cards, who: { _ in model.computer?.name ?? phoneText("Your environment") }, only: raised, onDone: { setAside = raised })
            }
        }
        // Answered, here or anywhere else: read what it changed.
        .onChange(of: raised) { before, now in
            guard before != nil, now == nil else { return }
            Task { await model.cardSettled() }
        }
        .confirmationDialog(model.leavesAll ? phoneText("Leave your devices?") : phoneText("Unpair from {0}?", model.computer?.shown ?? phoneText("this environment")), isPresented: $model.confirmingUnpair, titleVisibility: .visible) {
            Button(model.leavesAll ? phoneText("Leave") : phoneText("Unpair"), role: .destructive) {
                let removedID = model.computer?.id
                Task {
                    await model.unpair()
                    if let next = model.computer {
                        onHostChanged?(next, removedID)
                    } else {
                        onUnpaired()
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text(model.leavesAll ? phoneText("This phone forgets all of your environments. Remove it there too, in Settings, Devices.") : phoneText("You will have to scan the code on your environment again.")) }
        .confirmationDialog(
            phoneText("Remove {0}?", model.confirmingRemoveHost?.name ?? phoneText("this environment")),
            isPresented: Binding(get: { model.confirmingRemoveHost != nil }, set: { if !$0 { model.cancelRemoveHost() } }),
            titleVisibility: .visible,
            presenting: model.confirmingRemoveHost
        ) { target in
            Button("Remove", role: .destructive) {
                // SwiftUI clears the presentation binding before the task can read it.
                Task {
                    guard let res = await model.confirmRemoveHost(id: target.id) else { return }
                    if res.switched {
                        if let next = res.nextActive {
                            onHostChanged?(next, res.removedID)
                        } else {
                            onUnpaired()
                        }
                    } else {
                        onHostChanged?(res.nextActive, res.removedID)
                    }
                }
            }
            Button("Cancel", role: .cancel) { model.cancelRemoveHost() }
        } message: { target in
            if target.isActive && model.hosts.count > 1 {
                Text(phoneText("This phone will forget {0} and switch to another environment. You will have to scan its code again to reconnect.", target.name))
            } else if model.hosts.count <= 1 {
                Text(phoneText("This phone will forget {0}. You will have to scan the code on your environment again.", target.name))
            } else {
                Text(phoneText("This phone will forget {0}. The environment in use will stay connected.", target.name))
            }
        }
        // By the model itself: with a flag beside it, the first press drew the sheet before the model was there, and it came up empty.
        .sheet(item: $addHostModel) { pairing in
            PairingScreen(
                model: pairing,
                appName: appName,
                simulatedCamera: simulatedCamera,
                onCancel: { addHostModel = nil },
                onPaired: { added in
                    addHostModel = nil
                    Task {
                        await model.hostAdded(added)
                        onHostChanged?(added, nil)
                    }
                }
            )
        }
        .alert(
            phoneText(helpEntry?.title ?? ""),
            isPresented: Binding(get: { helpEntry != nil }, set: { if !$0 { helpEntry = nil } }),
            presenting: helpEntry
        ) { _ in
            Button("OK", role: .cancel) { helpEntry = nil }
        } message: { entry in
            Text(unlockRows.contains(entry.id) ? unlockWords(entry.help ?? "") : phoneText(entry.help ?? ""))
        }
        .alert(
            phoneText(model.pendingConfirmation?.entry.title ?? ""),
            isPresented: Binding(get: { model.pendingConfirmation != nil }, set: { if !$0 { model.cancelConfirmation() } }),
            presenting: model.pendingConfirmation
        ) { pending in
            Button("Cancel", role: .cancel) { model.cancelConfirmation() }
            Button("Confirm") { Task { await model.confirm(pending) } }
        } message: { pending in
            if let bytes = pending.entry.downloadBytes, pending.choice.confirm {
                Text(phoneText("There is no room for both. MOSS removes the local model on {1}, then downloads it again ({0}).", ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file), pending.computer))
            } else if let bytes = pending.entry.downloadBytes {
                Text(phoneText("Download the local model ({0}) on {1}?", ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file), pending.computer))
            } else {
                Text(phoneText("Change {0} to {1}?", phoneText(pending.entry.title), choiceWords(pending.entry.id, pending.choice.title)))
            }
        }
        .settingsPage(model)
        .task {
            // Code observes the account setting while its main window is open.
            if model.app == .code { await model.load() } else { await model.run() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && model.loadedSettings { Task { await model.reloadSettings() } }
        }
        .tint(Theme.accent)
    }

    /// The card the last press raised, while it waits.
    private var raised: String? { model.host.raisedCard.flatMap { id in cards?.cards.contains { $0.id == id } == true ? id : nil } }

    /// For pictures and tests (Debug): the pages a `-settingsTab` name opens, from the tab down (`plugins/weather`).
    static func place(_ name: String) -> [SettingsPage] {
        if name == "phone" { return [.phone] }
        if name == "about" { return [.about] }
        if name == "licences" { return [.about, .licences] }
        if name == "licence" { return [.about, .licences] + Licences.kept.parts.prefix(1).map(SettingsPage.licence) }
        let part = name.split(separator: "|").map(String.init)
        guard let tab = part.first else { return [] }
        let first = SettingsPage.tab(tab, focus: nil)
        guard part.count > 1 else { return [first] }
        switch tab {
        case "plugins": return [first, part[1] == "models" ? .modelPlugins : .plugin(part[1], focus: nil)]
        case "tools": return [first, .tools(server: part[1])] + (part.count > 2 ? [.tool(server: part[1], name: part[2])] : [])
        case "keys" where part[1] == "models": return [first, .choices("model.default")]
        case "keys": return [first] + (part[1] == "provider" ? [.provider(nil)] + part.dropFirst(2).map { .provider($0) } : [.secret(part[1] == "new" ? nil : part[1])])
        case "devices": return [first, .device(part[1])]
        case "account": return [first] + [["setup": SettingsPage.setup, "file": .settingsFile, "usage": .usage][part[1]]].compactMap { $0 }
        case "coding" where part[1] == "others": return [first, .otherAgents]
        default: return [first]
        }
    }

    private var shardRow: some View {
        NavigationLink(value: SettingsPage.shard) {
            HStack(spacing: 14) {
                ShardFrame(size: 28, time: nil).environment(\.personalShard, model.shardDesign)
                Text("Shard")
            }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel("Shard")
        .containerValue(\.wordsBegin, 60)
        .accessibilityIdentifier("settings-shard")
    }

    /// The first page: this phone's tab, then the engine's tabs in its list's order; the search covers every setting.
    private var firstPage: some View {
        CardList {
            if query.trimmingCharacters(in: .whitespaces).isEmpty {
                Section {
                    tabLink(.phone, symbol: pad ? .tablet : .phone, title: thisDevice, line: model.phoneLine, id: "settings-tab-phone")
                    if examples == nil, model.app == .code { shardRow }
                    if !model.olderMoss, model.environments.count > 1 { environmentPicker }
                }
                if model.app == .moss, !model.host.archivedBots.isEmpty {
                    Section {
                        ForEach(model.host.archivedBots) { bot in
                            VStack(alignment: .leading) {
                                Text(verbatim: bot.name)
                                Button(phoneText("Bring back")) { Task { await model.host.restore(bot) } }
                                    .disabled(model.host.busy.contains("restore:" + bot.id))
                                if let note = model.host.notes["restore:" + bot.id] { Text(phoneText(note)).cardNote() }
                            }
                        }
                    } header: { FormHeader(phoneText("Archived bots")) }
                }
                if model.app == .moss, model.hosts.count > 1 {
                    Section {
                        ForEach(model.hosts) { host in hostButton(host, closeAfterSwitch: true) }
                        if let error = model.hostError { Text(phoneText(error)).foregroundStyle(Theme.subtle) }
                    } header: { FormHeader(phoneText("Environments")) }
                }
                if model.olderMoss {
                    Section { Text(phoneText(model.olderMossLine)).font(.subheadline).foregroundStyle(Theme.subtle) }
                } else if model.waiting != nil {
                    Section { Waits(model: model) }
                } else if !model.environments.isEmpty {
                    if let line = model.offlineAsOfText(now: nowMs) ?? model.olderEnvironmentText() { Section { Text(line).font(.subheadline).foregroundStyle(Theme.subtle) } }
                    if model.tabsReady {
                        ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                            Section {
                                ForEach(group) { section in
                                    tabLink(.tab(section.id, focus: nil), symbol: SettingsModel.tabSymbol(for: section.id), title: phoneText(section.title),
                                            line: value(of: section), id: "settings-tab-\(section.id)")
                                }
                            }
                        }
                    }
                }
            } else {
                let hits = model.search(query).filter { hit in
                    examples == nil || ["Environment", "This phone", "Status", "Screen", "About", "Version", "Built"].contains(hit.title) || hit.entryID == "computer.level"
                }
                if hits.isEmpty {
                    ContentUnavailableView.search(text: query)
                } else {
                    ForEach(hits) { hit in
                        NavigationLink(value: hit.page) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(hit.entryID?.hasPrefix("host.") == true ? hit.title : phoneText(hit.title)).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: 2)
                                Text(phoneText(hit.tabTitle)).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
                            }
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(hit.entryID?.hasPrefix("host.") == true ? hit.title : phoneText(hit.title))
                        .accessibilityValue(phoneText("in {0}", phoneText(hit.tabTitle)))
                        .accessibilityAddTraits(.isButton)
                        .accessibilityIdentifier("settings-hit-\(hit.entryID ?? hit.title)")
                    }
                }
            }
        }
        .modifier(FootSearch(words: $query, own: model.app == .moss))
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(action: onDone) { MossGlyph(.close, size: 22) }.accessibilityLabel("Close") }
            ToolbarItem(placement: .topBarTrailing) { NavigationLink(value: SettingsPage.about) { MossGlyph(.info, size: 22) }.accessibilityLabel(phoneText("About {0}", appName)) }
        }
    }

    /// The tabs as cards: what is the person's, how it looks and tells, what bots can use, what they may do; then what plugins add.
    private var groups: [[SettingsSectionGroup]] {
        let known = [["account", "keys", "models", "devices"], ["appearance", "notifications"], ["plugins", "tools", "opensky"], ["privacy", "telemetry", "levels"]]
        let rest = model.tabs.filter { tab in !known.contains { $0.contains(tab.id) } }
        return (known.map { ids in model.tabs.filter { ids.contains($0.id) } } + [rest]).filter { !$0.isEmpty }
    }
    /// A short value at the row's end, where one says something.
    private func value(of section: SettingsSectionGroup) -> String {
        switch section.id {
        case "plugins": return model.host.plugins.isEmpty ? "" : phoneText("{0} added", model.host.plugins.count)
        case "appearance", "levels": return section.entries.first.map { phoneText(model.valueText($0)) } ?? ""
        default: return ""
        }
    }
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private var thisDevice: String { phoneText(pad ? "This iPad" : SettingsModel.phoneTabTitle) }

    private var languagePicker: some View {
        let words = PhoneWords.current
        let label = phoneText("Language")
        let choices = [
            MenuOption(id: "system", title: phoneText("Use system language"), selected: words.choice == "system"),
            MenuOption(id: "en", title: "English", selected: words.choice == "en"),
            MenuOption(id: "ja", title: "日本語", selected: words.choice == "ja")
        ]
        return FadingLabeledControl(label: label) {
            FadingMenuPicker(accessibilityLabel: label, currentTitle: choices.first(where: { $0.selected })?.title ?? choices[0].title,
                             options: choices, onSelect: { words.choose($0) })
        }
        .accessibilityIdentifier("settings-language")
    }
    private var environmentPicker: some View {
        HStack(spacing: 14) {
            MossGlyph(.laptop, size: 24).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 28).accessibilityHidden(true)
            FadingLabeledControl(label: phoneText("Environment")) {
                FadingMenuPicker(accessibilityLabel: phoneText("Environment"), currentTitle: model.selectedList?.computer ?? "",
                                 options: model.environments.map { .init(id: $0.computer, title: $0.online ? $0.computer : phoneText("{0} (Offline)", $0.computer), selected: $0.computer == model.selectedList?.computer) },
                                 onSelect: { model.selectedEnvironment = $0 })
            }
        }
        .containerValue(\.wordsBegin, 60)
    }

    /// A tab's row on the first page: its symbol, its name and one quiet line, read by VoiceOver as the name and that line.
    private func tabLink(_ page: SettingsPage, symbol: MossIcon, title: String, line: String, id: String) -> some View {
        NavigationLink(value: page) {
            HStack(spacing: 14) {
                MossGlyph(symbol, size: 24).foregroundStyle(Color.primary).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 28).accessibilityHidden(true)
                if letters.isAccessibilitySize {
                    // Under each other: beside each other both would be cut.
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title).foregroundStyle(Color.primary)
                        if !line.isEmpty { Text(line).foregroundStyle(Theme.subtle) }
                    }
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                } else {
                    Text(title).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: 2)
                    Spacer(minLength: 8)
                    if !line.isEmpty { Text(line).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1) }
                }
            }
            .frame(minHeight: 44)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(line)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier(id)
        .containerValue(\.wordsBegin, 60)
    }

    /// This phone's tab: the hosts, this phone's pairing, Screen, Unpair and About.
    private var phonePage: some View {
        CardList {
            if examples == nil { Section { languagePicker }; hostsSection }

            Section {
                if let c = model.computer {
                    FadingDetailRow(label: phoneText("Environment"), value: c.name)
                    FadingDetailRow(label: thisDevice, value: c.deviceName)
                    FadingDetailRow(label: phoneText("Status"), value: model.lastSeenText(now: nowMs))
                } else {
                    Text("Not paired").foregroundStyle(Theme.subtle)
                }
            } header: { FormHeader(thisDevice) }

            if let c = model.computer {
                Section {
                    Button { showsScreen = true } label: {
                        // Plain text like the other rows: the tinted icon of a Label failed the contrast audit (and clipped).
                        Text("Screen").foregroundStyle(Color.primary).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }
                    // Longer than 15 bytes on purpose: a shorter literal is stored inline in the x86_64 code, where its last
                    // eight bytes ("-screen") read as the launch argument the Release check looks for.
                    .accessibilityIdentifier("settings-screen-watch")
                } footer: { Text(phoneText("Watch and control {0}'s screen from this phone.", c.name)).foregroundStyle(Theme.subtle).cardNote() }
            }

            if examples == nil {
            if model.app == .moss { MossFolderSection() }

            Section {
                if model.leavesAll {
                    Button("Leave your devices", role: .destructive) { Task { await model.leave() } }.accessibilityIdentifier("settings-leave")
                    // (Asked here, it is said here: the same row stands on this phone's page under Devices.)
                    if let me = model.host.devices.first(where: \.isCaller) { HostNote(text: model.host.notes["device:" + me.id]) }
                }
                else {
                    Button(phoneText("Unpair {0}", model.computer?.shown ?? phoneText("environment")), role: .destructive) { model.confirmingUnpair = true }
                        .disabled(model.computer == nil)
                }
            } footer: { Text(model.leavesAll ? phoneText("This phone leaves all of your environments. To use {0} here again, pair it with any one of them.", appName) : phoneText("This phone forgets the environment. To use {0} again, pair it once more. To cut off a lost phone, remove it in the environment's Settings; unpairing here only affects this phone.", appName)).foregroundStyle(Theme.subtle).cardNote() }
            }
        }
        .contentMargins(.top, 8, for: .scrollContent)
        // Over the whole app, as from everywhere else.
        .fullScreenCover(isPresented: $showsScreen) {
            NavigationStack { ScreenDisplaysScreen(model: model.displaysModel(), computerName: model.computer?.name ?? "") }
        }
        .navigationTitle(thisDevice)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var aboutPage: some View {
        CardList {
            Section {
                FadingDetailRow(label: phoneText("Version"), value: model.version)
                if let built = model.built { FadingDetailRow(label: phoneText("Built"), value: built) }
            }
            Section {
                PressRow(title: phoneText("Help"), id: "settings-help") { openURL(URL(string: "https://moss.waifucave.com/docs/")!) }
                PressRow(title: phoneText("Give feedback"), id: "settings-feedback") { openURL(URL(string: "https://github.com/waifucave/moss/issues")!) }
            }
            Section { PrivacyPolicyRow() }
            Section { NavigationLink(phoneText("Licences"), value: SettingsPage.licences).accessibilityIdentifier("settings-licences") }
        }
        .contentMargins(.top, 8, for: .scrollContent)
        .navigationTitle("About")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// One of the engine's tabs: its settings, each changed on the environment as before; opened from a search, at that setting.
    private func tabPage(_ id: String, focus: String?) -> some View {
        let section = model.tabs.first { $0.id == id }
        let host = model.hostHere
        return ScrollViewReader { proxy in
            CardList {
                if id == "account", model.offersAccount { AccountTab(model: model) }
                if host, id == "plugins" { PluginsTab(model: model); OnePicksSection(model: model) }
                else if host, id == "tools" {
                    ToolsTab(model: model)
                    ForEach((section?.entries ?? []).filter { !$0.id.hasPrefix("tools:") }) { entry in SettingEntryRow(model: model, entry: entry, onHelp: { helpEntry = entry }).id(entry.id) }
                }
                else if host, id == "privacy" { PrivateFilesTab(model: model) }
                else if id == "opensky", section?.entries.isEmpty != false {
                    Text("The apps your bots ask to use show up here.").foregroundStyle(Theme.subtle)
                }
                else if let section {
                    if host, id == "devices" { DevicesTab(model: model, now: nowMs) }
                    Section {
                        ForEach(section.entries) { entry in
                            SettingEntryRow(model: model, entry: entry, onHelp: { helpEntry = entry })
                                .id(entry.id)
                        }
                        if id == "appearance", model.app == .code { shardRow }
                        if id == "appearance", appName == "MOSS" {
                            AppIconPickerRow()
                        }
                    } header: {
                        if host, id == "devices", !section.entries.isEmpty { FormHeader(phoneText("Connections")) }
                    } footer: {
                        Group {
                        if id == "opensky" {
                            Text(phoneText("Always allow and Refuse count for all bots and agents{0}. Ask shows you a card.", model.environments.count > 1 ? model.selectedList.map { phoneText(" on {0}", $0.computer) } ?? "" : "")).foregroundStyle(Theme.subtle)
                        } else if model.environments.count > 1, let env = model.selectedList?.computer, !section.entries.contains(where: { $0.change == .here && $0.hereLine?.contains(env) == true }) {
                            // Said once: a setting that is changed there says it itself.
                            Text(phoneText("On {0}", env)).foregroundStyle(Theme.subtle)
                        }
                        }.cardNote()
                    }
                    if host, id == "coding", model.host.offers("otherAgents") { Section { PageRow(page: .otherAgents, title: phoneText("From other agents"), id: "settings-others") } }
                    if host, id == "keys" { KeysTabMore(model: model) }
                } else {
                    Text("Nothing to set here.").foregroundStyle(Theme.subtle)
                }
            }
            .contentMargins(.top, 8, for: .scrollContent)
            // CardList lays out a section as separate rows. Fetch once for the page, including when it opens before the host is ready.
            .task(id: host && id == "tools") {
                if host && id == "tools" { await model.host.loadTools() }
            }
            .task(id: focus) {
                guard let focus else { return }
                try? await Task.sleep(for: .milliseconds(350))
                withAnimation { proxy.scrollTo(focus, anchor: .center) }
            }
            // One that is typed in and grows keeps its end over the keys.
            .environment(\.settingGrew) { id in Task { @MainActor in withAnimation { proxy.scrollTo(id, anchor: .bottom) } } }
        }
        .navigationTitle(phoneText(section?.title ?? SettingsModel.sectionTitle(for: id)))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func hostButton(_ host: PairedHost, closeAfterSwitch: Bool) -> some View {
        Button {
            guard !host.isActive else { return }
            Task {
                if let next = await model.switchHost(id: host.id) {
                    onHostChanged?(next, nil)
                    if closeAfterSwitch { onDone() }
                }
            }
        } label: {
            HStack(spacing: 8) {
                HostMark(host: host, size: 32).accessibilityHidden(true)
                Text(host.shown).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: 2)
                Spacer(minLength: 8)
                if host.isActive { MossGlyph(.check, size: 18).accessibilityHidden(true) }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(model.switchingHost)
        .accessibilityLabel(host.shown)
        .accessibilityValue([host.isActive ? phoneText("Active") : nil, host.reachable == false ? phoneText("Can't be reached") : nil].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(host.isActive ? .isSelected : [])
        .accessibilityIdentifier("settings-host-" + host.id)
    }

    @ViewBuilder
    private var hostsSection: some View {
        Section {
            ForEach(model.hosts) { host in
                hostButton(host, closeAfterSwitch: false)
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    // One of all that came by one pairing isn't removed alone: the phone leaves them all, below.
                    if !host.joined {
                        // Red, and not the destructive role: that tells the list its row is gone, while this only asks. Asked, thought
                        // better of and asked again, the app stopped.
                        Button("Remove") {
                            model.requestRemoveHost(host)
                        }
                        .tint(.red)
                    }
                }
            }
            Button {
                addHostModel = model.pairingModelForAddHost()
            } label: {
                Text("Add an environment")
                    .foregroundStyle(Color.primary)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("settings-add-host-button")
            if let hostError = model.hostError {
                Text(phoneText(hostError))
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
            }
        } header: { FormHeader(phoneText("Environments")) }
    }
}

/// A setting that is a key: typed or pasted once into the entry card's own field, sent, and never shown again. A saved one is replaced or removed.
private struct KeyField: View {
    let model: SettingsModel
    let entry: SettingsEntry
    @Environment(\.scenePhase) private var phase
    @State private var input = PrivateInput()
    @State private var replacing = false
    @State private var unfit = false
    private var saved: Bool { entry.set == true }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if model.saving(entry) {
                ProgressView().frame(minHeight: 44)
            } else if saved, !replacing {
                HStack(spacing: 20) {
                    Button("Replace") { replacing = true }.accessibilityLabel(phoneText("Replace {0}", phoneText(entry.title)))
                    Button("Remove") { Task { await model.setSecret(entry, value: nil) } }.foregroundStyle(Theme.subtle).accessibilityLabel(phoneText("Remove {0}", phoneText(entry.title)))
                }
                .buttonStyle(.plain)
                .frame(minHeight: 44)
            } else {
                HStack(spacing: 16) {
                    PrivateEntryField(input: input, label: phoneText(entry.title), placeholder: saved ? phoneText("Paste the new one") : phoneText("Paste it here")).privacySensitive().frame(minHeight: 44)
                    Button("Save", action: save).accessibilityLabel(phoneText("Save {0}", phoneText(entry.title)))
                    if replacing { Button("Cancel") { input.clear(); unfit = false; replacing = false }.foregroundStyle(Theme.subtle) }
                }
                .buttonStyle(.plain)
                .frame(minHeight: 44)
                if unfit { HostNote(text: phoneText("Paste it first, up to 8,192 characters.")) }
            }
        }
        .onChange(of: phase) { _, now in if now != .active { input.clear() } }
        .onDisappear { input.forget() }
    }

    private func save() {
        guard phase == .active, let value = input.take() else { input.clear(); unfit = true; return }
        unfit = false
        Task { if await model.setSecret(entry, value: value) { replacing = false } }
    }
}

extension EnvironmentValues {
    /// A setting's field became taller under the person's fingers.
    @Entry var settingGrew: (String) -> Void = { _ in }
}

struct SettingEntryRow: View {
    @State private var report: String?
    @Bindable var model: SettingsModel
    let entry: SettingsEntry
    let onHelp: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.settingGrew) private var grew
    @FocusState private var typed: Bool

    private var editable: Bool { model.canEdit(entry) }
    private var hereLine: String? { entry.change == .here ? entry.hereLine : nil }
    private var errorText: String? { model.error(for: entry) }
    /// The local model's download says where it stands in a sentence: under its label, whole.
    private var saysItsState: Bool { entry.id == "model.localFiles" || entry.id == "opensky:unlock.who" || entry.id == "opensky:question.who" }
    /// An address, and what stands over it: beside their labels a phone would cut both.
    private var ownLine: Bool { entry.id == "coding.startLevel" || entry.id == "browser.proxy" || entry.id == "browser.proxyAddress" }

    /// The one setting of more than a line: Return starts a new one, Save keeps it.
    private var manyLines: Bool { entry.id == "coding.instructions" }
    /// A value of one line, typed in a field that grows: Return is no letter of it and saves it (`done`), and a break that was pasted in goes. Nil: there is none.
    static func oneLine(_ old: String, _ new: String) -> (words: String, done: Bool)? {
        guard new.contains(where: \.isNewline) else { return nil }
        if ComposerView.returned(old, new) { return (old, true) }
        return (new.split(whereSeparator: \.isNewline).joined(separator: " "), false)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            switch entry.knownKind {
            case .toggle:
                rowLayout {
                    if editable || entry.section == "telemetry" {
                        Toggle(phoneText(entry.title), isOn: Binding(
                            get: { if case .bool(let b) = entry.value { return b }; return false },
                            set: { v in Task { await model.setToggle(entry, to: v) } }
                        ))
                        .labelsHidden()
                        .disabled(!editable)
                        .tint(Theme.switchTint)
                    } else {
                        Text(phoneText(entry.value?.displayText ?? "Off"))
                            .foregroundStyle(Theme.subtle)
                    }
                }

            case .choice:
                if entry.choicesFrom != nil {
                    if editable {
                        NavigationLink {
                            SettingsChoicePickerScreen(model: model, entry: entry)
                        } label: {
                            rowLayout {
                                Text(model.displayTitle(forChoice: entry))
                                    .foregroundStyle(Theme.subtle)
                                    .fadesWhenLong(wrapLines: 2)
                                    .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                            }
                        }
                    } else {
                        rowLayout {
                            Text(model.displayTitle(forChoice: entry))
                                .foregroundStyle(Theme.subtle)
                                .fadesWhenLong(wrapLines: 2)
                                .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                        }
                    }
                } else {
                    let options = model.choices(for: entry)
                    let current = choiceWords(entry.id, model.displayTitle(forChoice: entry))
                    rowLayout(under: saysItsState || ownLine) {
                        if editable {
                            FadingMenuPicker(
                                accessibilityLabel: phoneText(entry.title),
                                currentTitle: current,
                                options: options.map { choice in
                                    MenuOption(id: choice.id, title: choiceWords(entry.id, choice.title), selected: choice.value == entry.value)
                                },
                                whole: saysItsState || ownLine,
                                onSelect: { pickedId in
                                    if let choice = options.first(where: { $0.id == pickedId }) {
                                        Task { await model.choose(entry, value: choice.value, choice: choice) }
                                    }
                                }
                            )
                        } else if saysItsState || entry.id == "coding.startLevel" {
                            Text(current)
                                .foregroundStyle(Theme.subtle)
                                .fixedSize(horizontal: false, vertical: true)
                        } else {
                            Text(current)
                                .foregroundStyle(Theme.subtle)
                                .fadesWhenLong(wrapLines: 2)
                                .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                        }
                    }
                }

            case .number:
                let currentDraft = model.draft(for: entry)
                let storedText = entry.value?.editableText ?? ""
                let dirty = currentDraft != storedText
                rowLayout {
                    if editable {
                        HStack(spacing: 8) {
                            TextField(
                                phoneText(entry.title),
                                text: Binding(get: { model.draft(for: entry) }, set: { model.setDraft($0, for: entry) }),
                                prompt: Text("Number").foregroundStyle(Theme.subtle)
                            )
                            .accessibilityLabel(phoneText(entry.title))
                            .keyboardType(.numbersAndPunctuation)
                            .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                            .submitLabel(.done)
                            .onSubmit { Task { await model.setNumber(entry, text: model.draft(for: entry)) } }
                            if dirty {
                                Button("Save") { Task { await model.setNumber(entry, text: model.draft(for: entry)) } }
                                    .buttonStyle(.plain)
                                    .foregroundStyle(Color.primary)
                                    .frame(minWidth: 44, minHeight: 44)
                            }
                        }
                    } else {
                        Text(entry.value?.displayText ?? "—")
                            .foregroundStyle(Theme.subtle)
                            .fadesWhenLong(wrapLines: 2)
                            .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                    }
                }

            case .text:
                let currentDraft = model.draft(for: entry)
                let storedText = entry.value?.editableText ?? ""
                let dirty = currentDraft != storedText
                rowLayout(under: ownLine) {
                    if editable {
                        // At the largest letters the value has the row's whole width, so that its end stays over the keyboard.
                        let beside = dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 8))
                        beside {
                            TextField(
                                phoneText(entry.title),
                                text: Binding(get: { model.draft(for: entry) }, set: { model.setDraft($0, for: entry) }),
                                prompt: Text("Value").foregroundStyle(Theme.subtle),
                                axis: .vertical
                            )
                            // With a prompt, a field is named by that ("Value"): it says which setting it is.
                            .accessibilityLabel(phoneText(entry.title))
                            // A long value goes on under itself, whole at any size of letters.
                            .lineLimit(1...(manyLines ? 6 : 40))
                            .fixedSize(horizontal: false, vertical: true)
                            .multilineTextAlignment(ownLine || dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                            .frame(minHeight: ownLine ? 44 : nil)
                            .submitLabel(manyLines ? .return : .done)
                            .focused($typed)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { was, now in if typed, now > was { grew(entry.id) } }
                            .onChange(of: currentDraft) { old, new in
                                guard !manyLines, new != storedText, let line = Self.oneLine(old, new) else { return }
                                model.setDraft(line.words, for: entry)
                                if line.done { Task { await model.setText(entry, text: line.words) } }
                            }
                            if dirty {
                                Button("Save") { Task { await model.setText(entry, text: model.draft(for: entry)) } }
                                    .buttonStyle(.plain)
                                    .foregroundStyle(Color.primary)
                                    .frame(minWidth: 44, minHeight: 44)
                            }
                        }
                    } else {
                        Text(entry.value?.displayText ?? "—")
                            .foregroundStyle(Theme.subtle)
                            .fadesWhenLong(wrapLines: 2)
                            .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                    }
                }

            case .secret:
                rowLayout {
                    Text(entry.set == true ? phoneText("Saved") : phoneText("Not set"))
                        .foregroundStyle(Theme.subtle)
                }
                .padding(.top, 8)
                if editable { KeyField(model: model, entry: entry) }

            case .state where entry.id == "telemetry.preview":
                Text(entry.value?.displayText ?? "").font(.footnote).foregroundStyle(Theme.subtle)
                Button(phoneText(entry.title)) {
                    Task {
                        await model.loadChoices(for: entry)
                        report = model.choicesError(for: entry) ?? model.choices(for: entry).map(\.title).joined()
                    }
                }.foregroundStyle(.primary)
                .onChange(of: model.selectedList) { _, _ in report = nil }
                if let report { Text(verbatim: report.isEmpty ? "[]" : report).font(.system(.footnote, design: .monospaced)).textSelection(.enabled) }
            case .state:
                rowLayout {
                    Text(entry.value?.displayText ?? "—")
                        .foregroundStyle(Theme.subtle)
                        .fadesWhenLong(wrapLines: 2)
                        .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                }

            case nil:
                EmptyView()
            }

            if entry.helpInline, let help = entry.help {
                Text(phoneText(help)).font(.footnote).foregroundStyle(Theme.subtle)
            }
            // The environment may already have registered another phone. This build
            // still needs push setup, even when the shared list has no setup row.
            if entry.id == "push.enabled", model.entry(id: "push.setup") == nil,
               Bundle.main.object(forInfoDictionaryKey: "MossPushEnvironment") == nil {
                Text("Notifications need a set-up step")
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
            }
            if let hereLine {
                Text(hereLine)
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
            }
            if let errorText {
                Text(phoneText(errorText))
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
                    .fadesWhenLong(wrapLines: 2)
            }
        }
    }

    @ViewBuilder
    private func rowLayout<Control: View>(under: Bool = false, @ViewBuilder control: () -> Control) -> some View {
        if under || dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: under ? 0 : 6) {
                titleBar
                control()
            }
        } else {
            HStack(alignment: .center, spacing: 8) {
                titleBar
                    .layoutPriority(1)
                Spacer(minLength: 8)
                control()
            }
        }
    }

    private var titleBar: some View {
        HStack(spacing: 0) {
            // An app in OpenSky's list wears its own icon.
            if entry.id.hasPrefix("opensky:") {
                let on = model.selectedList?.computer
                AppMark(icon: model.icons.icon(on, entry.id), mark: AccessAbout.mark(row: entry.id), letter: AccessAbout.letter(of: entry.title), size: 32)
                    .padding(.trailing, 12)
                    .task(id: entry.id) { await model.icons.want(on, entry.id) }
            }
            // In a bot's tab, the bot's name is the page's title: the row names only the setting.
            Text(entry.id.hasPrefix("opensky:") && !unlockRows.contains(entry.id) ? entry.title : phoneText(SettingsModel.nameInTab(entry)))
                .foregroundStyle(Color.primary)
                .fixedSize(horizontal: false, vertical: true)
            if entry.help != nil && !entry.helpInline {
                Button(action: onHelp) {
                    MossGlyph(.help, size: 20)
                        .font(.footnote)
                        .foregroundStyle(Theme.subtle)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(phoneText("About {0}", phoneText(entry.title)))
            }
        }
    }
}

/// Picker screen for a choice setting whose options come from `settings.choices` (`choicesFrom`), fetched when opened.
private struct SettingsChoicePickerScreen: View {
    @Bindable var model: SettingsModel
    let entry: SettingsEntry
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var currentEntry: SettingsEntry { model.entry(id: entry.id) ?? entry }

    private var filtered: [SettingChoice] {
        let all = model.choices(for: currentEntry)
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return all }
        return all.filter { ($0.value == .null ? phoneText("Default") : $0.title).localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        CardList {
            if model.isLoadingChoices(for: currentEntry) && filtered.isEmpty {
                DaybreakConnecting(loading: phoneText("Loading choices"), compact: true, retry: { await model.loadChoices(for: currentEntry) })
                    .frame(maxWidth: .infinity)
            } else if let err = model.choicesError(for: currentEntry), filtered.isEmpty {
                Text(err)
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
            } else {
                ForEach(filtered) { choice in
                    // One that can't be chosen is no button: greyed once, so its reason can be read.
                    if choice.off != nil { row(choice).accessibilityElement(children: .combine) } else {
                        Button {
                            Task {
                                await model.choose(currentEntry, value: choice.value, choice: choice)
                                if model.pendingConfirmation == nil && model.error(for: currentEntry) == nil {
                                    dismiss()
                                }
                            }
                        } label: { row(choice) }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(model.isCurrent(choice, for: currentEntry) ? [.isSelected] : [])
                        .accessibilityIdentifier("settings-choice-\(choice.value.displayText)")
                    }
                }
                if let own = model.typedChoice(query, for: currentEntry) {
                    Button {
                        Task {
                            await model.choose(currentEntry, value: .text(own))
                            if model.error(for: currentEntry) == nil { dismiss() }
                        }
                    } label: { row(SettingChoice(value: .text(own), title: phoneText("Use “{0}”", own))) }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("settings-choice-typed")
                }
            }
            if let err = model.error(for: currentEntry) {
                Section {
                    Text(err)
                        .font(.footnote)
                        .foregroundStyle(Theme.subtle)
                        .fadesWhenLong(wrapLines: 2)
                }
            }
        }
        .navigationTitle(phoneText(currentEntry.title))
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: Text(phoneText("Search")))
        .task { await model.loadChoices(for: currentEntry) }
        .tint(Theme.accent)
    }

    private func row(_ choice: SettingChoice) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(choice.value == .null ? phoneText("Default") : choice.title)
                    .foregroundStyle(choice.off == nil ? Color.primary : Theme.subtle)
                    .fadesWhenLong(wrapLines: 2)
                if let said = choice.off ?? choice.detail {
                    Text(modelWords(said)).font(.footnote).foregroundStyle(Theme.subtle)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.vertical, choice.off == nil && choice.detail == nil ? 0 : 6)
            Spacer()
            if model.isCurrent(choice, for: currentEntry) {
                MossGlyph(.check, size: 18)
                    .foregroundStyle(Color.primary)
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}

/// A read-only label/value row whose value fades at its trailing end when long instead of showing an ellipsis.
struct FadingDetailRow: View {
    let label: String
    let value: String
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        FadingLabeledControl(label: label) {
            Text(value)
                .foregroundStyle(Theme.subtle)
                .fadesWhenLong(wrapLines: nil)
                .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A horizontal label + trailing control row at normal sizes, stacked cleanly at accessibility text sizes.
struct FadingLabeledControl<Control: View>: View {
    let label: String
    @ViewBuilder let control: () -> Control
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 6) {
                Text(label).foregroundStyle(Color.primary)
                control()
            }
        } else {
            HStack(alignment: .center, spacing: 8) {
                Text(label)
                    .foregroundStyle(Color.primary)
                    .fixedSize(horizontal: true, vertical: false)
                    .layoutPriority(1)
                Spacer(minLength: 8)
                control()
            }
        }
    }
}

/// One option in `FadingMenuPicker`.
struct MenuOption: Identifiable, Equatable {
    let id: String
    let title: String
    let selected: Bool
}

/// Draws a fading trailing value (never an ellipsis) backed by a native UIKit system menu button
/// whose `accessibilityLabel` and `accessibilityValue` are explicitly set.
struct FadingMenuPicker: View {
    let accessibilityLabel: String
    let currentTitle: String
    let options: [MenuOption]
    /// The title is a sentence with the row to itself: read to its end, on as many lines as it takes.
    var whole = false
    let onSelect: (String) -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private var leading: Bool { whole || dynamicTypeSize.isAccessibilitySize }

    var body: some View {
        HStack(spacing: 4) {
            title
            MossGlyph(.chevronsVertical, size: 14)
                .font(.caption2)
                .foregroundStyle(Theme.subtle)
                .fixedSize()
                .accessibilityHidden(true)
        }
        .frame(minWidth: 44, minHeight: 44, alignment: leading ? .leading : .trailing)
        .accessibilityHidden(true)
        .overlay {
            SystemMenuOverlay(
                accessibilityLabel: accessibilityLabel,
                accessibilityValue: currentTitle,
                options: options,
                onSelect: onSelect
            )
        }
    }

    @ViewBuilder
    private var title: some View {
        if leading {
            Text(currentTitle)
                .foregroundStyle(Theme.subtle)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            Text(currentTitle)
                .foregroundStyle(Theme.subtle)
                .fadesWhenLong(wrapLines: 2)
                .multilineTextAlignment(leading ? .leading : .trailing)
        }
    }
}

private struct SystemMenuOverlay: UIViewRepresentable {
    let accessibilityLabel: String
    let accessibilityValue: String
    let options: [MenuOption]
    let onSelect: (String) -> Void

    final class Coordinator {
        var onSelect: (String) -> Void
        /// What the menu was made of: it is made anew only for other choices, never under the finger of who has it open.
        var options: [MenuOption]?
        init(onSelect: @escaping (String) -> Void) { self.onSelect = onSelect }
    }

    func makeCoordinator() -> Coordinator { Coordinator(onSelect: onSelect) }

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .custom)
        button.backgroundColor = .clear
        button.showsMenuAsPrimaryAction = true
        button.isAccessibilityElement = true
        button.accessibilityTraits = .button
        apply(to: button, coordinator: context.coordinator)
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        context.coordinator.onSelect = onSelect
        apply(to: button, coordinator: context.coordinator)
    }

    private func apply(to button: UIButton, coordinator: Coordinator) {
        button.accessibilityLabel = accessibilityLabel
        button.accessibilityValue = accessibilityValue
        guard coordinator.options != options else { return }
        coordinator.options = options
        let actions = options.map { option in
            UIAction(title: option.title, state: option.selected ? .on : .off) { _ in
                coordinator.onSelect(option.id)
            }
        }
        button.menu = UIMenu(children: actions)
    }
}

/// For pictures and tests (Debug, `-settingsTab <id>`): the tab Settings opens at ("phone" or a section's id).
struct SettingsOpensAtKey: EnvironmentKey { static let defaultValue: String? = nil }
extension EnvironmentValues {
    var settingsOpensAt: String? {
        get { self[SettingsOpensAtKey.self] }
        set { self[SettingsOpensAtKey.self] = newValue }
    }
}

/// MOSS only. The choice is local to this phone, across all paired environments.
private struct AppIconPickerRow: View {
    @State private var selected = UIApplication.shared.alternateIconName
    @State private var changing = false
    @State private var failed = false

    // UIKit remembers the alternate across updates. Only Auto passes nil, even
    // when the person pins the same artwork as this build's primary icon.
    private func select(_ name: String?) {
        guard !changing, name != selected else { return }
        changing = true
        failed = false
        Task { @MainActor in
            defer { changing = false }
            do {
                try await UIApplication.shared.setAlternateIconName(name)
                selected = UIApplication.shared.alternateIconName
            } catch {
                failed = true
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("App icon").font(.body)
            Button { select(nil) } label: {
                Label(phoneText("Auto"), moss: selected == nil ? .checkCircle : .circle)
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected == nil ? [.isSelected] : [])
            .accessibilityIdentifier("app-icon-auto")
            .accessibilityHint("Use the icon that comes with each update.")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: 6)], spacing: 8) {
                ForEach(MossIconChoice.faces, id: \.self) { face in
                    let name = MossIconChoice.name(for: face)
                    Button { select(name) } label: {
                        VStack(spacing: 4) {
                            Image("AppIconPreview\(face)")
                                .resizable().scaledToFit()
                                .frame(width: 44, height: 44)
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                            MossGlyph(selected == name ? .checkCircle : .circle)
                                .font(.caption).foregroundStyle(selected == name ? Theme.accent : Theme.subtle)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(phoneText("App icon {0}", face))
                    .accessibilityIdentifier("app-icon-\(face)")
                    .accessibilityAddTraits(selected == name ? [.isSelected] : [])
                }
            }
            if failed {
                Text("Couldn’t change the icon.").font(.footnote).foregroundStyle(Theme.subtle)
            }
        }
        .disabled(changing || !UIApplication.shared.supportsAlternateIcons)
        .padding(.vertical, 4)
    }
}

/// Settings' search: in MOSS at the page's foot on every device, as the Library's; in MOSS Code where the system puts it.
private struct FootSearch: ViewModifier {
    @Binding var words: String
    let own: Bool
    @FocusState private var typing: Bool
    func body(content: Content) -> some View {
        if own {
            content
                .safeAreaBar(edge: .bottom, spacing: 0) {
                    PageSearch(words: $words, prompt: phoneText("Find a setting"), id: "settings-search", typing: $typing)
                        .padding(.horizontal, 22).padding(.vertical, 8).frame(maxWidth: ReadingColumn.width)
                }
                .scrollDismissesKeyboard(.interactively)
        } else { content.searchable(text: $words, prompt: Text(phoneText("Find a setting"))) }
    }
}
