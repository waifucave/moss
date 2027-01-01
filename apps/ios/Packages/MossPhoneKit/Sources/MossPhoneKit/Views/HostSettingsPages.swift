import SwiftUI

// Settings' own pages of the paired environment, in the rows and words of the desktop's Settings (plugins/moss/plugins/settings/client)
// and the look of this phone's: a tab's list, a page behind a row, the system's switches, menus and fields.

/// A quiet line under a row: what became of its last change.
struct HostNote: View {
    let text: String?
    var body: some View {
        if let text { Text(text).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
    }
}

struct ReadAgain: View {
    let words: String?
    let retry: @MainActor () async -> Void
    var body: some View {
        if let words {
            HostNote(text: words)
            Button("Try again") { Task { await retry() } }.buttonStyle(.plain).frame(minHeight: 44)
        }
    }
}

/// The question mark: its words in the system's alert.
struct HelpMark: View {
    let title: String
    let text: String
    @State private var open = false
    var body: some View {
        Button { open = true } label: {
            MossGlyph(.help, size: 20).foregroundStyle(Theme.subtle).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(phoneText("About {0}", title))
        .alert(title, isPresented: $open) { Button("OK", role: .cancel) {} } message: { Text(text) }
    }
}

private struct HelpHeader: View {
    let title: String
    let help: String
    var body: some View {
        HStack(spacing: 0) { FormHeader(title); HelpMark(title: title, text: help) }.modifier(HeadingGround())
    }
}

/// A row that opens a page: its name, one quiet line and the value at its end.
struct PageRow: View {
    let page: SettingsPage
    let title: String
    var line = ""
    /// The line is always read to its end: it takes the lines it needs.
    var whole = false
    var value = ""
    let id: String
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Beside large text there is no room: a line that is read whole has the value under it.
    private var under: Bool { whole && typeSize.isAccessibilitySize }
    var body: some View {
        NavigationLink(value: page) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: under ? 5 : 2)
                    if whole { Text(line).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
                    else if !line.isEmpty { Text(line).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 2) }
                    if under, !value.isEmpty { Text(value).font(.footnote).foregroundStyle(Theme.subtle) }
                }
                Spacer(minLength: 8)
                if !under, !value.isEmpty { Text(value).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 2).multilineTextAlignment(.trailing) }
            }
            .frame(minHeight: 44)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue([value, line].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier(id)
    }
}

/// A plain press on a row of its own.
struct PressRow: View {
    let title: String
    var destructive = false
    var disabled = false
    let id: String
    let press: () -> Void
    var body: some View {
        Button(action: press) {
            Text(title)
                .foregroundStyle(disabled ? Theme.subtle : destructive ? Color.red : Color.primary)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityIdentifier(id)
    }
}

struct PageList<Content: View>: View {
    let title: String
    @ViewBuilder let content: () -> Content
    var body: some View {
        CardList(content: content)
            .launchScroll()
            .contentMargins(.top, 8, for: .scrollContent)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: Plugins

/// The Plugins tab: each plugin with its state, the model providers' behind one row.
struct PluginsTab: View {
    @Bindable var model: SettingsModel
    @State private var catalogue = false
    private var plugins: [HostPlugin] { model.host.plugins }
    var body: some View {
        Section {
            if catalogue {
                NavigationLink("Catalogue and updates") { PluginCatalogueScreen(client: model.client) }
            }
            ForEach(plugins.filter { !$0.provider }) { PluginRow(model: model, plugin: $0) }
            let many = plugins.filter(\.provider)
            if !many.isEmpty { PageRow(page: .modelPlugins, title: phoneText("Model providers"), value: "\(many.count)", id: "settings-model-plugins") }
        } header: { HelpHeader(title: phoneText("Installed plugins"), help: phoneText("Each runs with only the OKs you gave it. Turn one off to stop everything it adds.")) }
        .background { if model.host.offers("onePicks") { Color.clear.task { await model.host.loadOnePicks() } } }
        .task {
            if model.app == .code, model.there == nil {
                catalogue = (try? await model.client.phoneControls())?.features.contains("plugins") == true
            }
        }
    }
}

private struct PluginRow: View {
    let model: SettingsModel
    let plugin: HostPlugin
    var body: some View {
        if model.opens(plugin) {
            PageRow(page: .plugin(plugin.id, focus: nil), title: plugin.name, line: plugin.reason ?? "", value: plugin.stateWords, id: "settings-plugin-\(plugin.id)")
        } else {
            VStack(alignment: .leading, spacing: 2) {
                Text(plugin.name).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 2)
                Text("Not available in this build yet").font(.footnote).foregroundStyle(Theme.subtle)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

struct ModelPluginsPage: View {
    @Bindable var model: SettingsModel
    var body: some View {
        PageList(title: phoneText("Model providers")) { ForEach(model.host.plugins.filter(\.provider)) { PluginRow(model: model, plugin: $0) } }
    }
}

/// One plugin: its switch, its own fields, its notifications, and removing it, which the engine asks about on its card.
struct PluginPage: View {
    @Bindable var model: SettingsModel
    @State private var features: [String] = []
    let id: String
    let onHelp: (SettingsEntry) -> Void
    private var host: HostSettingsModel { model.host }
    var body: some View {
        let plugin = host.plugins.first { $0.id == id }
        PageList(title: plugin?.name ?? phoneText("Plugin")) {
            if let plugin {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Toggle(plugin.setUp == nil ? plugin.name : phoneText("Turn on"), isOn: Binding(get: { plugin.enabled }, set: { on in Task { await host.setPlugin(plugin, enabled: on) } }))
                            .tint(Theme.switchTint)
                            .disabled(host.busy.contains("plugin:" + id))
                            .accessibilityIdentifier("settings-plugin-switch")
                        if plugin.state != .running, plugin.state != .off { HostNote(text: plugin.stateWords) }
                        HostNote(text: plugin.reason)
                        HostNote(text: host.notes["plugin:" + id])
                        if plugin.macAsks, !plugin.enabled { HostNote(text: phoneText("macOS asks on {0}. Connect it there: MOSS, Settings, Plugins.", here)) }
                    }
                    .padding(.vertical, plugin.macAsks && !plugin.enabled ? 8 : 0)
                    if plugin.setUp == nil { fields }
                    if plugin.mutable { ReadAgain(words: host.readNotes["muted"]) { await host.loadMuted() } }
                    if plugin.mutable, let muted = host.muted {
                        VStack(alignment: .leading, spacing: 4) {
                            Toggle("Notifications", isOn: Binding(get: { !muted.contains(id) }, set: { on in Task { await host.setMuted(plugin, !on) } }))
                                .tint(Theme.switchTint)
                                .disabled(host.busy.contains("mute:" + id))
                                .accessibilityIdentifier("settings-plugin-notifications")
                            HostNote(text: host.notes["mute:" + id])
                        }
                    }
                }
                if let up = plugin.setUp {
                    SetUpSteps(steps: up.steps)
                    if !model.fields(ofPlugin: id).isEmpty {
                        Section { fields } header: { FormHeader(phoneText("Settings")) } footer: {
                            if let place = model.place { Text(place).foregroundStyle(Theme.subtle).cardNote().accessibilityIdentifier("settings-set-up-place") }
                        }
                    }
                    if up.signIn { signIns(plugin) }
                }
                if model.app == .code, model.there == nil, !features.isEmpty {
                    Section {
                        if features.contains("plugins") {
                            NavigationLink("Version and access") {
                                AnyView(InstalledPlugin(client: model.client, initial: plugin, fromSettings: true))
                            }
                            .accessibilityIdentifier("plugin-access")
                        }
                        if features.contains("pluginLog") {
                            NavigationLink("Plugin log") { PluginLog(client: model.client, plugin: plugin) }
                                .accessibilityIdentifier("plugin-log")
                        }
                    }
                }
                ToolsOfPlugin(model: model, plugin: id)
                if plugin.removable, model.there == nil {
                    Section {
                        PressRow(title: phoneText("Remove plugin"), destructive: true, disabled: host.busy.contains("remove:" + id), id: "settings-plugin-remove") { Task { await host.remove(plugin) } }
                        HostNote(text: host.notes["remove:" + id])
                    }
                }
            } else if !host.checked {
                // Opened from a card, before the environment has answered.
                Waits(model: model)
            } else if let why = host.readNotes["pages"] {
                ReadAgain(words: why) { await host.refresh() }
            } else {
                Text("This plugin was removed.").foregroundStyle(Theme.subtle)
            }
        }
        .settingsPage(model)
        // CardList has no rows to mount in the log section until we know what the linked environment offers.
        .task(id: model.hostRevision) {
            guard model.app == .code, model.there == nil else { return }
            let controls = try? await model.client.phoneControls()
            if !Task.isCancelled { features = controls?.features ?? [] }
        }
        .task { if model.there == nil { await host.loadMuted(); await host.loadTools() } }
        // A sign-in is made on the environment: this page sees it there.
        .task(id: plugin.map { $0.enabled && $0.setUp?.signIn == true }) {
            guard plugin?.enabled == true, plugin?.setUp?.signIn == true else { return }
            while !Task.isCancelled {
                await host.loadSignIns(id)
                if let all = host.signIns[id], !all.isEmpty, all.allSatisfy(\.signedIn) { return }
                try? await Task.sleep(for: .seconds(4))
            }
        }
    }

    private var here: String { model.named ?? phoneText("your environment") }
    private var fields: some View { ForEach(model.fields(ofPlugin: id)) { entry in SettingEntryRow(model: model, entry: entry, onHelp: { onHelp(entry) }) } }

    /// The sign-ins that follow. The maker's page sends the person back to an address on the environment, so none begins on this phone.
    @ViewBuilder private func signIns(_ plugin: HostPlugin) -> some View {
        let all = plugin.enabled ? host.signIns[id] ?? [] : []
        Section {
            ForEach(all) { FadingDetailRow(label: $0.name ?? plugin.name, value: $0.words) }
            if plugin.enabled, let why = host.readNotes["signIn:" + plugin.id] {
                ReadAgain(words: why) { await host.loadSignIns(plugin.id) }
            } else if all.isEmpty || !all.allSatisfy(\.signedIn) {
                Text(phoneText("Finish the sign-in on {0}: MOSS, Settings, Plugins, {1}.", here, plugin.name)).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 8)
                    .accessibilityIdentifier("settings-sign-in-there").id("sign-in")
            }
        } header: { FormHeader(phoneText("Sign-ins")) }
    }
}

extension View {
    /// A page of settings drawn from `model`: while it is on the screen, its reads of the list say so.
    func settingsPage(_ model: SettingsModel) -> some View {
        onAppear { model.openPages += 1 }.onDisappear { model.openPages -= 1 }
    }
}

/// A connector's page by itself: a yes to the card of another environment opens it, and a routine's form that needs its service.
struct SetUpThereSheet: View {
    @State private var model: SettingsModel
    @State private var helpEntry: SettingsEntry?
    let place: SetUpPlace
    /// The app's pending cards: the one a press here raises is shown over the page, as in Settings.
    let cards: CardsModel?
    let onDone: () -> Void
    /// A raised card the person put away without answering.
    @State private var setAside: String?
    init(client: EngineClient, app: PhoneApp, place: SetUpPlace, cards: CardsModel? = nil, onDone: @escaping () -> Void) {
        _model = State(initialValue: SettingsModel(client: client, app: app, there: place.there))
        self.place = place
        self.cards = cards
        self.onDone = onDone
    }
    var body: some View {
        NavigationStack {
            PluginPage(model: model, id: place.plugin, onHelp: { helpEntry = $0 })
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(action: onDone) { MossGlyph(.close, size: 22) }.accessibilityLabel("Close") } }
        }
        .task { await model.run() }
        .task(id: model.hostRevision) { if model.hostRevision > 0 { await model.host.refresh() } }
        .sheet(isPresented: Binding(get: { raised != nil && raised != setAside }, set: { if !$0 { setAside = raised } })) {
            if let cards, let raised { NeedsYouSheet(cards: cards, who: { _ in model.named ?? phoneText("Your environment") }, only: raised, onDone: { setAside = raised }) }
        }
        .onChange(of: raised) { before, now in
            guard before != nil, now == nil else { return }
            Task { await model.cardSettled() }
        }
        .alert(phoneText(helpEntry?.title ?? ""), isPresented: Binding(get: { helpEntry != nil }, set: { if !$0 { helpEntry = nil } }), presenting: helpEntry) { _ in
            Button("OK", role: .cancel) { helpEntry = nil }
        } message: { Text(phoneText($0.help ?? "")) }
    }
    private var raised: String? { model.host.raisedCard.flatMap { id in cards?.cards.contains { $0.id == id } == true ? id : nil } }
}

/// What the person does once before a connector works, in the maker's order; a step with a page has its button.
private struct SetUpSteps: View {
    let steps: [PluginSetUp.Step]
    @Environment(\.openURL) private var openURL
    var body: some View {
        Section {
            ForEach(Array(steps.enumerated()), id: \.offset) { i, step in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text("\(i + 1)").monospacedDigit().foregroundStyle(Theme.subtle)
                    VStack(alignment: .leading, spacing: 10) {
                        Text(phoneText(step.text)).fixedSize(horizontal: false, vertical: true)
                        if let page = step.page {
                            Button { openURL(page) } label: {
                                Text("Open the page").padding(.horizontal, 16).frame(minHeight: 44).background(Theme.quietButtonFill, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("In your browser")
                            .accessibilityIdentifier("settings-set-up-page")
                        }
                    }
                }
                .padding(.vertical, 8)
                .accessibilityElement(children: .contain)
            }
        } header: { FormHeader(phoneText("Before it works")) }
    }
}

/// Said where the environment's settings will stand, until they do.
struct Waits: View {
    let model: SettingsModel
    var body: some View {
        if let text = model.waitingText {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 12) {
                    if model.waiting == .loading { ProgressView() }
                    Text(text).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                }
                if model.waiting == .failed {
                    Button("Try again") { Task { await model.reloadSettings() } }.buttonStyle(.plain).frame(minHeight: 44)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.vertical, 4)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("settings-waiting")
        }
    }
}

// MARK: Tools

private var toolsHelp: String { phoneText("Ask follows your environment's level. Always block refuses every use, and the bot is told. A tool that only reads may run without a card at Ask; a connector's tool at Ask shows a card each time below Fully automatic. An always-allowed tool also runs in routines, and after its plugin is updated.") }
private var offeredHelp: String { phoneText("Off hides a tool and refuses calls to it. On demand lets bots look it up when they need it. Always on gives it to them from the start.") }

/// The Tools tab: each plugin that gives bots tools.
struct ToolsTab: View {
    @Bindable var model: SettingsModel
    var body: some View {
        Section {
            ReadAgain(words: model.host.readNotes["tools"]) { await model.host.loadTools() }
            if let groups = model.host.tools {
                if groups.isEmpty { Text("No plugin gives your bots tools yet.").foregroundStyle(Theme.subtle) }
                ForEach(groups) { g in
                    PageRow(page: .tools(server: g.server), title: g.name, line: g.tools.contains(where: \.isNew) ? phoneText("It has new tools") : "",
                            value: g.permission.map { phoneText($0.title) } ?? phoneText("Mixed"), id: "settings-tools-\(g.server)")
                }
            } else if model.host.readNotes["tools"] == nil { ProgressView().frame(maxWidth: .infinity, minHeight: 44) }
        } header: { HelpHeader(title: phoneText("What each tool may do"), help: toolsHelp) }
        footer: { Text("Always allow runs a tool without asking, for every bot here.").foregroundStyle(Theme.subtle).cardNote() }
    }
}

/// The two choices of a tool, or of every tool of a plugin (`tool` nil).
private struct ToolChoices: View {
    let host: HostSettingsModel
    let server: String
    let tool: String?
    let permission: ToolPermission?
    let offers: Bool
    let availability: ToolAvailability?
    let declared: ToolAvailability?
    var body: some View {
        FadingLabeledControl(label: phoneText("What it may do")) {
            FadingMenuPicker(accessibilityLabel: phoneText("What it may do"), currentTitle: permission.map { phoneText($0.title) } ?? phoneText("Mixed"),
                             options: ToolPermission.allCases.map { MenuOption(id: $0.rawValue, title: phoneText($0.title), selected: $0 == permission) }) { id in
                if let next = ToolPermission(rawValue: id) { Task { await host.setTool(server: server, tool: tool, permission: next) } }
            }
        }
        if offers {
            HStack(spacing: 0) {
                FadingLabeledControl(label: phoneText("Offered")) {
                    FadingMenuPicker(accessibilityLabel: phoneText("Offered to bots and agents"), currentTitle: availability.map { words($0, short: true) } ?? phoneText("Mixed"),
                                     options: ToolAvailability.allCases.map { MenuOption(id: $0.rawValue, title: words($0), selected: $0 == availability) }) { id in
                        if let next = ToolAvailability(rawValue: id) { Task { await host.setTool(server: server, tool: tool, availability: next) } }
                    }
                }
                HelpMark(title: phoneText("Offered to bots and agents"), text: availability == .onDemand ? offeredHelp + phoneText(" A conversation already running may keep it loaded until it starts over.") : offeredHelp)
            }
        }
        HostNote(text: host.note(server: server, tool: tool))
    }
    private func words(_ a: ToolAvailability, short: Bool = false) -> String { !short && a == declared ? phoneText(a.title) + phoneText(" (default)") : phoneText(a.title) }
}

/// What a tool may do, picked in its own row.
private struct PermissionMenu: View {
    let label: String
    let permission: ToolPermission?
    let onPick: (ToolPermission) async -> Void
    var body: some View {
        FadingMenuPicker(accessibilityLabel: label, currentTitle: permission.map { phoneText($0.title) } ?? phoneText("Mixed"),
                         options: ToolPermission.allCases.map { MenuOption(id: $0.rawValue, title: phoneText($0.title), selected: $0 == permission) }) { id in
            if let next = ToolPermission(rawValue: id) { Task { await onPick(next) } }
        }
    }
}

/// One choice for every tool of a group.
private struct GroupChoice: View {
    let host: HostSettingsModel
    let server: String
    let part: HostToolPart
    @Environment(\.dynamicTypeSize) private var typeSize
    private var name: some View { Text(phoneText("All {0} tools", part.tools.count)).foregroundStyle(Color.primary) }
    private var menu: some View {
        PermissionMenu(label: phoneText("{0}: all {1} tools", part.title ?? "", part.tools.count), permission: part.permission) { await host.setTools(server: server, part: part, permission: $0) }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if typeSize.isAccessibilitySize { name; menu } else { HStack(spacing: 8) { name; Spacer(minLength: 8); menu }.frame(minHeight: 44) }
            HostNote(text: host.note(server: server, part: part))
        }
        .accessibilityIdentifier("settings-tools-\(part.id)")
    }
}

/// A tool on its connector's own page: its name, what it may do, and what a card's Always allow kept.
private struct ToolChoiceRow: View {
    let host: HostSettingsModel
    let server: String
    let tool: HostTool
    @Environment(\.dynamicTypeSize) private var typeSize
    private var menu: some View {
        PermissionMenu(label: tool.title, permission: tool.permission) { await host.setTool(server: server, tool: tool.name, permission: $0) }
    }
    private var name: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(tool.title).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: 2)
            if tool.isNew { Text("New").font(.footnote).foregroundStyle(Theme.subtle) }
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if typeSize.isAccessibilitySize { name; menu } else { HStack(spacing: 8) { name; Spacer(minLength: 8); menu }.frame(minHeight: 44) }
            ForEach(tool.rules, id: \.bot) { r in ToolRuleRow(host: host, server: server, tool: tool.name, rule: r, quiet: true) }
            HostNote(text: host.note(server: server, tool: tool.name))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("settings-tool-row-\(tool.name)")
    }
}

/// What a card's Always allow kept, with taking it back.
private struct ToolRuleRow: View {
    let host: HostSettingsModel
    let server: String
    let tool: String
    let rule: HostToolRule
    /// Under its tool's own row, where no heading says what it is.
    var quiet = false
    var body: some View {
        let who = host.botName(rule.bot), at = rule.environments.isEmpty ? "" : phoneText(", on {0} only", rule.environments.joined(separator: ", "))
        HStack(spacing: 8) {
            Text(quiet ? phoneText("Always allowed: {0}{1}", who, at) : who + at).font(quiet ? .footnote : .body).foregroundStyle(quiet ? Theme.subtle : Color.primary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            Button("Take back") { Task { await host.takeBack(server: server, tool: tool, bot: rule.bot) } }
                .buttonStyle(.plain).font(quiet ? .footnote : .body).foregroundStyle(Theme.subtle).frame(minWidth: 44, minHeight: 44)
                .accessibilityLabel(phoneText("Take back {0}{1} Always allow", who, who.hasSuffix("s") ? "'" : "'s"))
        }
    }
}

/// A connector's or a plugin's tools on its own page, in the engine's two groups; service by service where it has several.
private struct ToolsOfPlugin: View {
    let model: SettingsModel
    let plugin: String
    private var host: HostSettingsModel { model.host }
    var body: some View {
        let groups = (host.tools ?? []).filter { $0.plugin == plugin }, waiting = host.waitingTools.filter { $0.plugin == plugin }
        let several = groups.count + waiting.count > 1
        ForEach(groups) { g in
            ForEach(g.parts) { part in
                Section {
                    HostNote(text: g.unmarkedLine)
                    if part.title != nil, part.tools.count > 1 { GroupChoice(host: host, server: g.server, part: part) }
                    ForEach(part.tools) { t in ToolChoiceRow(host: host, server: g.server, tool: t) }
                } header: { HelpHeader(title: (several ? [g.name, part.title] : [part.title ?? phoneText("Tools")]).compactMap(\.self).joined(separator: ": "), help: toolsHelp) }
            }
        }
        ForEach(waiting) { g in
            Section { Text("Its tools show here once it's connected.").foregroundStyle(Theme.subtle).accessibilityIdentifier("settings-tools-waiting") } header: { FormHeader(several ? g.name : phoneText("Tools")) }
        }
    }
}

struct PluginToolsPage: View {
    @Bindable var model: SettingsModel
    let server: String
    var body: some View {
        let group = model.host.tools?.first { $0.server == server }
        PageList(title: group?.name ?? phoneText("Tools")) {
            if let group {
                Section {
                    ToolChoices(host: model.host, server: server, tool: nil, permission: group.permission, offers: group.offers, availability: group.availability, declared: nil)
                } header: { FormHeader(phoneText("All tools")) }
                ForEach(group.parts) { part in
                    Section {
                        HostNote(text: group.unmarkedLine)
                        if part.title != nil, part.tools.count > 1 { GroupChoice(host: model.host, server: server, part: part) }
                        ForEach(part.tools) { t in
                            PageRow(page: .tool(server: server, name: t.name), title: t.title, line: t.isNew ? phoneText("New") : t.availability.map { $0 == .off ? phoneText("Not offered") : phoneText($0.title) } ?? "",
                                    value: phoneText(t.permission.title), id: "settings-tool-\(t.name)")
                        }
                    } header: { FormHeader(part.title ?? phoneText("Each tool")) }
                }
            }
        }
        .task { if group == nil { await model.host.loadTools() } }
    }
}

struct ToolPage: View {
    @Bindable var model: SettingsModel
    let server: String
    let name: String
    var body: some View {
        let tool = model.host.tools?.first { $0.server == server }?.tools.first { $0.name == name }
        PageList(title: tool?.title ?? phoneText("Tool")) {
            if let tool {
                Section {
                    ToolChoices(host: model.host, server: server, tool: name, permission: tool.permission, offers: tool.availability != nil, availability: tool.availability, declared: tool.declared)
                }
                if !tool.rules.isEmpty {
                    Section {
                        ForEach(tool.rules, id: \.bot) { r in ToolRuleRow(host: model.host, server: server, tool: name, rule: r) }
                    } header: { FormHeader(phoneText("Always allowed for")) }
                }
            }
        }
        .task { if tool == nil { await model.host.loadTools() } }
    }
}

// MARK: Private files

struct PrivateFilesTab: View {
    @Bindable var model: SettingsModel
    @State private var draft = ""
    private var host: HostSettingsModel { model.host }
    private func add() { let typed = draft; Task { if await host.addPrivate(typed), draft == typed { draft = "" } } }
    var body: some View {
        Section {
            if host.rules.isEmpty { Text("No private files yet.").foregroundStyle(Theme.subtle) }
            ForEach(host.rules) { r in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(r.place).fadesWhenLong(wrapLines: 2)
                        Spacer(minLength: 8)
                        Button("Remove") { Task { await host.removePrivate(r) } }
                            .buttonStyle(.plain).foregroundStyle(Theme.subtle).frame(minWidth: 44, minHeight: 44)
                            .disabled(host.busy.contains("reads:" + r.rule))
                            .accessibilityLabel(phoneText("Remove {0}", r.place))
                    }
                    HostNote(text: host.notes["reads:" + r.rule])
                }
            }
        } header: { HelpHeader(title: phoneText("Private files"), help: phoneText("Bots and coding sessions can't read these on this environment. A folder covers everything in it.")) }
        Section {
            HStack(spacing: 8) {
                TextField("Folder or file", text: $draft, prompt: Text("~/Private").foregroundStyle(Theme.subtle))
                    .textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.done).onSubmit(add)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("settings-private-field")
                let ready = !draft.trimmingCharacters(in: .whitespaces).isEmpty
                Button("Add", action: add).buttonStyle(.plain).foregroundStyle(ready ? Color.primary : Theme.subtle).disabled(!ready)
                    .frame(minWidth: 44, minHeight: 44).accessibilityIdentifier("settings-private-add")
            }
            HostNote(text: host.notes["reads.add"])
        } header: { FormHeader(phoneText("Folder or file")) }
    }
}

// MARK: Keys and saved secrets

/// Under the stored keys: adding a provider, and in MOSS the secrets saved for the bots.
struct KeysTabMore: View {
    @Bindable var model: SettingsModel
    var body: some View {
        Section { PageRow(page: .provider(nil), title: phoneText("Add a provider"), id: "settings-add-provider") }
        if model.app == .moss {
            Section {
                ReadAgain(words: model.host.readNotes["secrets"]) { await model.host.loadSecrets() }
                ForEach(model.host.secrets ?? []) { s in
                    PageRow(page: .secret(s.name), title: s.name, line: line(s), id: "settings-secret-\(s.name)")
                }
                PageRow(page: .secret(nil), title: phoneText("Add a secret"), id: "settings-add-secret")
            } header: { HelpHeader(title: phoneText("Saved secrets"), help: phoneText("Passwords and tokens for your bots. A bot uses one by its name and never sees it.")) }
            .id("secrets")
            .task { await model.host.loadSecrets() }
        }
    }
    private func line(_ s: SavedSecret) -> String {
        [s.purpose, s.lastUsed.map { phoneText("Last used ") + Date(timeIntervalSince1970: Double($0) / 1000).formatted(date: .abbreviated, time: .omitted) } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// The providers that take a key and have none yet.
struct AddProviderPage: View {
    @Bindable var model: SettingsModel
    @State private var query = ""
    var body: some View {
        let all = model.host.providers
        let q = query.trimmingCharacters(in: .whitespaces)
        let found = (all ?? []).filter { q.isEmpty || $0.name.localizedStandardContains(q) }
        PageList(title: phoneText("Add a provider")) {
            if let why = model.host.readNotes["pages"] {
                ReadAgain(words: why) { await model.host.refresh() }
            } else if let why = model.host.readNotes["providers"] {
                ReadAgain(words: why) { await model.host.loadProviders() }
            } else if all == nil || !model.host.checked { ProgressView().frame(maxWidth: .infinity, minHeight: 88) }
            else if found.isEmpty { Text(q.isEmpty ? phoneText("Every provider here has its key.") : phoneText("No provider matches.")).foregroundStyle(Theme.subtle) }
            ForEach(found) { p in PageRow(page: .provider(p.id), title: p.name, id: "settings-provider-\(p.id)") }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: phoneText("Find a provider"))
        .task(id: model.host.checked) { if model.host.checked { await model.host.loadProviders() } }
    }
}

/// One field that takes what the person types and gives it up once: nothing else on the page holds it.
private struct TypedOnce: View {
    let label: String
    let input: PrivateInput
    var body: some View {
        PrivateEntryField(input: input, label: label, placeholder: label).frame(minHeight: 44)
    }
}

struct ProviderKeyPage: View {
    @Bindable var model: SettingsModel
    let id: String
    let onSaved: () -> Void
    @State private var input = PrivateInput()
    @State private var unfit = false
    /// Kept while the page is open: the row leaves the list once its key is in.
    @State private var provider: KeylessProvider?
    private var host: HostSettingsModel { model.host }
    var body: some View {
        PageList(title: provider?.name ?? phoneText("Provider")) {
            if let provider, provider.onComputer {
                Section { HostNote(text: phoneText("Set up this provider in MOSS on your environment.")) }
            } else if let provider {
                if provider.saved != nil {
                    Section {
                        PressRow(title: phoneText("Use the key saved for Google Vertex AI"), disabled: host.busy.contains("key"), id: "settings-key-use-saved") {
                            Task { if await host.useSavedKey(provider) { await model.reloadSettings(); onSaved() } }
                        }
                    }
                }
                Section {
                    TypedOnce(label: phoneText("Paste a key"), input: input)
                    PressRow(title: phoneText("Save"), disabled: host.busy.contains("key"), id: "settings-key-save") {
                        guard let key = input.take() else { unfit = true; return }
                        unfit = false
                        Task { if await host.saveKey(provider, key: key) { await model.reloadSettings(); onSaved() } }
                    }
                    if unfit { HostNote(text: phoneText("Paste it first, up to 8,192 characters.")) }
                    HostNote(text: host.notes["key"])
                }
                if let up = host.plugins.first(where: { $0.id == provider.plugin })?.setUp { SetUpSteps(steps: up.steps) }
            }
        }
        .onAppear { provider = provider ?? host.providers?.first { $0.id == id }; host.clearNote("key") }
        // Opened without the list before it.
        .task(id: host.plugins.count) {
            guard provider == nil, !host.plugins.isEmpty else { return }
            await host.loadProviders()
            provider = provider ?? host.providers?.first { $0.id == id }
        }
        .onDisappear { input.forget() }
    }
}

/// A new secret, or one that is replaced or removed. Its value is never shown.
struct SecretPage: View {
    @Bindable var model: SettingsModel
    let name: String?
    let onDone: () -> Void
    @State private var newName = ""
    @State private var purpose = ""
    @State private var input = PrivateInput()
    @State private var asking = false
    @State private var unfit = false
    private var host: HostSettingsModel { model.host }
    private var chosen: String { name ?? newName.trimmingCharacters(in: .whitespaces) }
    /// The engine takes 500 UTF-16 units; a whole character is never cut in two.
    static func fitted(_ typed: String) -> String {
        var kept = typed.trimmingCharacters(in: .whitespaces)
        while kept.utf16.count > 500 { kept.removeLast() }
        return kept
    }
    private var ready: Bool { SavedSecret.named(chosen) && !purpose.trimmingCharacters(in: .whitespaces).isEmpty && !host.busy.contains("secret") }
    var body: some View {
        PageList(title: name ?? phoneText("Add a secret")) {
            Section {
                if name == nil {
                    TextField("Name", text: $newName, prompt: Text("Name").foregroundStyle(Theme.subtle))
                        .textInputAutocapitalization(.never).autocorrectionDisabled().frame(minHeight: 44).accessibilityIdentifier("settings-secret-name")
                    if !chosen.isEmpty, !SavedSecret.named(chosen) { HostNote(text: phoneText("A name has letters, numbers, dots and dashes only.")) }
                }
                TextField("What it is for", text: $purpose, prompt: Text("What it is for").foregroundStyle(Theme.subtle))
                    .frame(minHeight: 44).accessibilityIdentifier("settings-secret-purpose")
                TypedOnce(label: name == nil ? phoneText("Secret") : phoneText("New secret"), input: input)
                PressRow(title: name == nil ? phoneText("Save") : phoneText("Replace"), disabled: !ready, id: "settings-secret-save") {
                    let kept = chosen, use = Self.fitted(purpose)
                    guard let value = input.take() else { unfit = true; return }
                    unfit = false
                    Task { if await host.saveSecret(name: kept, purpose: use, value: value) { onDone() } }
                }
                if unfit { HostNote(text: phoneText("Paste it first, up to 8,192 characters.")) }
                HostNote(text: host.notes["secret"])
            }
            if let name {
                Section {
                    PressRow(title: phoneText("Remove"), destructive: true, disabled: host.busy.contains("secret"), id: "settings-secret-remove") { asking = true }
                        .confirmationDialog(phoneText("Remove {0}?", name), isPresented: $asking, titleVisibility: .visible) {
                            Button("Remove for good", role: .destructive) { Task { if await host.removeSecret(name) { onDone() } } }
                            Button("Cancel", role: .cancel) {}
                        }
                }
            }
        }
        .onAppear { host.clearNote("secret") }
        // What it is for now, once: read here when the page is opened before the list was.
        .task {
            if host.secrets == nil { await host.loadSecrets() }
            if let name, purpose.isEmpty { purpose = host.secrets?.first { $0.name == name }?.purpose ?? "" }
        }
        .onDisappear { input.forget() }
    }
}

// MARK: Devices

struct DevicesTab: View {
    @Bindable var model: SettingsModel
    let now: Int64
    var body: some View {
        Section {
            ForEach(model.host.devices) { d in
                PageRow(page: .device(d.id), title: d.name, line: Self.line(d, now: now, apps: false, paired: d.isTwin(in: model.host.devices)), whole: true, value: d.isMain ? phoneText("Main") : d.isCaller ? phoneText("This device") : "", id: "settings-device-\(d.id)")
            }
        } header: {
            if model.host.devices.contains(where: \.isCaller) {
                HelpHeader(title: phoneText("Your devices"), help: phoneText("Your devices are one group: pair a new one with any of them and all have it. A device you remove, or that leaves, is out on all of them. The main environment runs your bots. Each change asks you on a card first."))
            } else {
                HelpHeader(title: phoneText("Paired devices"), help: phoneText("Every device sees every bot. The main environment runs them. Removing a device or choosing another main environment asks you on a card first."))
            }
        }
    }
    /// What it is and whether it is on; its own page (`apps`) names the apps it has too.
    /// `paired`: when it was paired, where two of one name have to be told apart.
    static func line(_ d: HostDevice, now: Int64, apps: Bool = true, paired: Bool = false) -> String {
        if d.isUnconfirmed { return phoneText(d.kind.rawValue) + phoneText(" · Not confirmed, so it isn't let in") }
        let since = paired ? d.added.map { [phoneText("Paired ") + Date(timeIntervalSince1970: Double($0) / 1000).formatted(date: .abbreviated, time: .shortened)] } ?? [] : []
        let seen = d.online ? phoneText("Online now") : d.lastSeen.map { phoneText("Last seen ") + TimeText.divider(at: $0, now: now) } ?? phoneText("Not seen yet")
        return ([phoneText(d.kind.rawValue)] + (apps ? d.apps : []).map { $0 == .moss ? "MOSS" : "MOSS Code" } + since + [seen]).joined(separator: " · ")
    }
}

struct DevicePage: View {
    @Bindable var model: SettingsModel
    let id: String
    let now: Int64
    @State private var draft: String?
    @State private var passing = false
    private var host: HostSettingsModel { model.host }
    var body: some View {
        let device = host.devices.first { $0.id == id }
        PageList(title: device?.name ?? phoneText("Device")) {
            if let device {
                let typed = (draft ?? device.name).trimmingCharacters(in: .whitespaces)
                let save = { Task { if await host.rename(device, to: typed) { draft = nil } } }
                Section {
                    if !device.isUnconfirmed { HStack(spacing: 8) {
                        TextField("Name", text: Binding(get: { draft ?? device.name }, set: { draft = String($0.prefix(63)) }))
                            .autocorrectionDisabled().submitLabel(.done).onSubmit { _ = save() }.frame(minHeight: 44)
                            .accessibilityIdentifier("settings-device-name")
                        if !typed.isEmpty, typed != device.name {
                            Button("Save") { _ = save() }.buttonStyle(.plain).foregroundStyle(Color.primary).frame(minWidth: 44, minHeight: 44)
                                .accessibilityIdentifier("settings-device-save")
                        }
                    } }
                    Text(DevicesTab.line(device, now: now, paired: device.isTwin(in: model.host.devices)) + (device.isMain ? phoneText(" · Main") : "") + (device.isUnconfirmed ? phoneText(". If it is yours, pair it again on the environment.") : "")).font(.footnote).foregroundStyle(Theme.subtle)
                } header: { FormHeader(device.isUnconfirmed ? phoneText("Device") : phoneText("Name")) }
                let offers = device.offers(in: host.devices), busy = host.busy.contains("device:" + id)
                Section {
                    if offers.contains(.makeMain) { PressRow(title: phoneText("Make main"), disabled: busy, id: "settings-device-main") { Task { await host.makeMain(device) } } }
                    if offers.contains(.transferMain) { PressRow(title: phoneText("Transfer main"), disabled: busy, id: "settings-device-transfer") { passing.toggle() } }
                    if offers.contains(.remove) { PressRow(title: phoneText("Remove"), destructive: true, disabled: busy, id: "settings-device-remove") { Task { await host.remove(device) } } }
                    if offers.contains(.leave) { PressRow(title: phoneText("Leave"), destructive: true, disabled: busy, id: "settings-device-leave") { Task { await host.leave(device) } } }
                    HostNote(text: host.notes["device:" + id])
                }
                if passing, offers.contains(.transferMain) {
                    Section {
                        // One that is off can't be asked.
                        ForEach(host.devices.filter { $0.kind == .environment && !$0.isMain && !$0.isUnconfirmed }) { next in
                            PressRow(title: next.online ? next.name : phoneText("{0} · Off", next.name), disabled: busy || !next.online, id: "settings-device-to-\(next.id)") {
                                passing = false
                                Task { await host.makeMain(next, from: device) }
                            }
                        }
                    } header: { FormHeader(phoneText("Which environment becomes the main one?")) }
                }
            } else { Text("This device was removed.").foregroundStyle(Theme.subtle) }
        }
    }
}
