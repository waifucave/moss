import SwiftUI

struct ConnectorAccess: View {
    let board: WorkBoard
    let connector: SessionOptions.Connector
    @State private var asked = false
    var body: some View {
        if connector.canSignIn && !asked {
            Button("Sign in on the environment") {
                board.change {
                    _ = try await board.client.host(.connectorSignIn(board.id, plugin: connector.id))
                    asked = true
                }
            }.disabled(board.busy).accessibilityLabel(phoneText("Sign in to {0} on the environment", connector.name))
        } else {
            Text("Finish signing in on the environment.").font(.footnote).foregroundStyle(Theme.subtle)
        }
    }
}

struct InstalledPlugin: View {
    let client: EngineClient
    let initial: HostPlugin
    var fromSettings = false
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scene
    @State private var plugin: PluginInfo?
    @State private var services: [ServiceSignIn] = []
    @State private var environments: [String] = []
    @State private var files: [PickedFile] = []
    @State private var busy = false
    @State private var notice: String?
    @State private var failed = false
    /// Its sign-ins or its files weren't read: what stands here may not be all.
    @State private var unread = false
    var body: some View {
        List {
            if let notice { Text(notice).font(.subheadline) }
            if let plugin {
                Section {
                    Toggle("Enabled", isOn: Binding(get: { plugin.enabled }, set: { change(.setPlugin(plugin.id, enabled: $0)) }))
                        .tint(Theme.switchTint)
                    if let words = plugin.description?.text { Text(Sealed.visible(words)) }
                    LabeledContent("Version", value: Sealed.visible(plugin.version)).accessibilityIdentifier("plugin-version")
                    LabeledContent("Source", value: Sealed.visible(plugin.source))
                    if plugin.source == "index" || plugin.source == "npm" {
                        Toggle("Keep this version", isOn: Binding(get: { plugin.pinned }, set: { change(.pinPlugin(plugin.id, $0)) }))
                            .tint(Theme.switchTint)
                    }
                    if plugin.scope != "own-bot", initial.mutable {
                        Picker("Available to", selection: Binding(get: { plugin.scope }, set: { change(.pluginScope(plugin.id, $0)) })) {
                            Text("Bots").tag("bots")
                            Text("Agents").tag("agents")
                            Text("Bots and agents").tag("both")
                        }
                        Button("Use the plugin’s default") { change(.pluginScope(plugin.id, nil)) }
                    }
                    if let place = plugin.place {
                        Picker("Runs on", selection: Binding(get: { place }, set: { change(.pluginPlace(plugin.id, $0)) })) {
                            Text("The device in use").tag("attached")
                            Text("The bot’s or session’s own device").tag("home")
                        }.accessibilityIdentifier("plugin-place")
                    }
                    if !fromSettings {
                        NavigationLink("Settings and tools") {
                            PluginSettingsLink(client: client, id: plugin.id)
                        }
                    }
                }
                if unread {
                    Section {
                        Text("Couldn’t load from this environment").foregroundStyle(Theme.subtle)
                        Button("Try again") { Task { await load() } }.frame(minHeight: 44).accessibilityIdentifier("plugin-read-again")
                    }
                }
                signIns(plugin)
                destinations(plugin)
                let permissions = (plugin.capabilities ?? []) + (plugin.networkHosts ?? []) + (plugin.helperPermissions ?? [])
                if !permissions.isEmpty {
                    Section("Access") {
                        ForEach(permissions.indices, id: \.self) { i in Text(Sealed.visible(permissions[i])).textSelection(.enabled) }
                    }
                }
                if !files.isEmpty {
                    Section(phoneText("Files it may open")) {
                        ForEach(files) { file in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: file.path).textSelection(.enabled)
                                Text(file.writes ? phoneText("To read and change") : phoneText("To read")).font(.subheadline).foregroundStyle(Theme.subtle)
                                Button(phoneText("Take back"), role: .destructive) { change(.takeBack(file, from: plugin.id)) }.frame(minHeight: 44)
                                    .accessibilityLabel(phoneText("Take back {0}", file.path))
                            }
                        }
                    }
                }
                if initial.removable {
                    Section { Button("Remove plugin", role: .destructive) { change(.removePlugin(plugin.id)) } }
                }
            } else if failed { Text("Couldn’t open this plugin. Check whether it is still installed.") }
            else { ProgressView() }
        }
        .navigationTitle(initial.name).navigationBarTitleDisplayMode(.inline)
        .disabled(busy)
        .task(id: scene) { if scene == .active { await load() } }
        .refreshable { await load() }
    }

    @ViewBuilder private func signIns(_ plugin: PluginInfo) -> some View {
        if !services.isEmpty, plugin.enabled {
            Section("Sign-ins") {
                ForEach(services) { service in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(service.name ?? initial.name).font(.headline)
                        Text(service.words).font(.subheadline).foregroundStyle(Theme.subtle)
                        if service.signedIn {
                            Button("Sign out", role: .destructive) { change(.signOut(plugin.id, index: service.id)) }.frame(minHeight: 44)
                        } else {
                            Button("Sign in") { signIn(service.id) }.frame(minHeight: 44)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func destinations(_ plugin: PluginInfo) -> some View {
        if initial.mutable, plugin.source != "dev", !environments.isEmpty {
            Section("Environments") {
                ForEach(environments, id: \.self) { name in
                    Menu(Sealed.visible(name)) {
                        Button("Leave off this environment") { change(.leaveOff(plugin.id, on: name, out: true)) }
                        Button("Include this environment") { change(.leaveOff(plugin.id, on: name, out: false)) }
                    }.frame(minHeight: 44)
                }
            }
        }
        if let computers = plugin.computers {
            ForEach(computers.keys.sorted(), id: \.self) { target in
                Section(target == "*" ? phoneText("Run on") : Sealed.visible(target)) {
                    let chosen = computers[target] ?? []
                    ForEach(Array(Set(environments + chosen)).sorted(), id: \.self) { name in
                        Toggle(Sealed.visible(name), isOn: Binding(get: { chosen.contains(name) }, set: { on in
                            var selected = Set(chosen)
                            if on { selected.insert(name) } else { selected.remove(name) }
                            change(.pluginTargets(plugin.id, target: target, names: selected.sorted()))
                        })).tint(Theme.switchTint)
                    }
                }
            }
        }
    }

    private func signIn(_ index: Int) {
        busy = true; notice = nil
        Task {
            defer { busy = false }
            do {
                if let url = try await client.providerBrowser(plugin: initial.id, index: index) {
                    openURL(url) { opened in if !opened { notice = phoneText("Finish signing in on the linked environment.") } }
                } else { notice = phoneText("Finish signing in on the linked environment.") }
            } catch { notice = (error as? SettingsRefused).map { engineWords(Sealed.visible($0.words)) } ?? phoneText("The change wasn’t confirmed. Check the linked environment.") }
        }
    }

    private func change(_ request: HostRequest<HostOutcome>) {
        guard !busy else { return }
        busy = true; notice = nil
        Task {
            defer { busy = false }
            do {
                if case .card = try await client.host(request) { notice = phoneText("Check the approval card to continue.") }
                else { notice = phoneText("Change applied.") }
                await load()
            } catch let e as SettingsRefused { notice = engineWords(Sealed.visible(e.words)) }
            catch { notice = phoneText("The change wasn’t confirmed. Check the linked environment.") }
        }
    }

    private func load() async {
        do {
            let item = try await client.host(HostRequest.pluginDetails(initial.id))
            try Task.checkCancellation()
            plugin = item
            var missed = false
            do { services = try await client.host(.serviceSignIns(initial.id)) } catch { missed = !(error is HostSettingsNotOffered) }
            environments = (try? await client.environmentStates())?.map(\.name) ?? []
            do { files = try await client.host(.pickedFiles(initial.id)) } catch { missed = missed || !(error is HostSettingsNotOffered) }
            try Task.checkCancellation()
            unread = missed
            failed = false
        } catch { if !Task.isCancelled { failed = true; plugin = nil } }
    }
}

private struct PluginSettingsLink: View {
    let id: String
    @State private var model: SettingsModel
    @State private var help: SettingsEntry?
    init(client: EngineClient, id: String) {
        self.id = id
        _model = State(initialValue: SettingsModel(client: client, app: .code))
    }
    var body: some View {
        PluginPage(model: model, id: id) { help = $0 }
            .task { await model.run() }
            .task(id: model.hostRevision) { if model.hostRevision > 0 { await model.host.refresh() } }
            .alert(help?.title ?? "", isPresented: Binding(get: { help != nil }, set: { if !$0 { help = nil } }), presenting: help) { _ in
                Button("OK", role: .cancel) { help = nil }
            } message: { Text($0.help ?? "") }
    }
}
