import SwiftUI

struct InstalledList {
    let labels: [String]
    let needs, rest: [HostPlugin]
    init(_ plugins: [HostPlugin], query: String, kind: String?, mineFirst: Bool) {
        let counts = Dictionary(grouping: plugins.flatMap(\.labels), by: { $0 })
        labels = counts.keys.sorted { a, b in
            let left = counts[a]?.count ?? 0, right = counts[b]?.count ?? 0
            return left == right ? a.localizedStandardCompare(b) == .orderedAscending : left > right
        }
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = plugins.filter { plugin in
            if let kind, !plugin.labels.contains(kind) { return false }
            return words.isEmpty || plugin.name.localizedStandardContains(words) || plugin.id.localizedStandardContains(words)
        }.sorted { a, b in
            let own = a.source != "bundled", other = b.source != "bundled"
            if mineFirst && own != other { return own }
            let order = a.name.localizedStandardCompare(b.name)
            return order == .orderedSame ? a.id < b.id : order == .orderedAscending
        }
        let attention: Set<HostPlugin.State> = [.found, .refused, .invalid, .stopped]
        needs = matches.filter { attention.contains($0.state) }
        rest = matches.filter { !attention.contains($0.state) }
    }
}

struct PluginCatalogueScreen: View {
    let client: EngineClient
    @State private var page = "Installed"
    @State private var query = ""
    @State private var plugins: [HostPlugin]?
    @State private var kind: String?
    @State private var mineFirst = true
    @State private var matches: PluginMatches?
    @State private var sources: PluginSources?
    @State private var connectors: ConnectorList?
    @State private var updates: CatalogueUpdate?
    @State private var source = ""
    @State private var package = ""
    @State private var address = ""
    @State private var indexApproval = false
    @State private var working = false
    @State private var message: String?
    @State private var loading = false
    @State private var failed = false
    @State private var revision = 0
    private let session: String?
    @State private var offered: [SessionOptions.Connector] = []
    init(client: EngineClient, connectors: Bool = false, session: String? = nil) {
        self.session = session
        self.client = client
        _page = State(initialValue: connectors ? "Connectors" : "Installed")
    }

    var body: some View {
        List {
            Picker("Show", selection: $page) {
                ForEach(["Installed", "Catalogue", "Connectors", "Updates", "Sources"], id: \.self) { Text(phoneText($0)) }
            }
            .accessibilityIdentifier("plugin-browse")
            if working || loading { ProgressView() }
            if let message { Text(verbatim: phoneText(message)).font(.subheadline) }
            if failed { Text("Couldn’t load this list. Check the linked environment.") }
            switch page {
            case "Installed": installed
            case "Catalogue": catalogue
            case "Connectors": known
            case "Updates": newer
            default: indexes
            }
        }
        .navigationTitle("Plugins").navigationBarTitleDisplayMode(.inline)
        .disabled(working)
        .searchable(text: $query, prompt: phoneText("Find a plugin or connector"))
        .onChange(of: page) { _, _ in query = ""; message = nil }
        .task(id: [page, page == "Catalogue" ? query : "", String(revision)]) { await load() }
        .refreshable { revision += 1 }
    }

    private func matchesSearch(_ name: String) -> Bool { query.isEmpty || name.localizedCaseInsensitiveContains(query) }
    @ViewBuilder private var installed: some View {
        if let plugins {
            let result = InstalledList(plugins, query: query, kind: kind, mineFirst: mineFirst)
            if !result.labels.isEmpty || kind != nil {
                Picker("Provides", selection: $kind) {
                    Text("All kinds").tag(String?.none)
                    ForEach(result.labels, id: \.self) { label in Text(verbatim: label).tag(String?.some(label)) }
                }
            }
            Picker("Sort", selection: $mineFirst) {
                Text("Mine first").tag(true)
                Text("Name").tag(false)
            }
            if result.needs.isEmpty && result.rest.isEmpty { Text(plugins.isEmpty ? phoneText("No plugins") : phoneText("No matching plugins")) }
            if !result.needs.isEmpty { Section("Needs you") { rows(result.needs) } }
            if !result.rest.isEmpty { Section("Installed") { rows(result.rest) } }
        }
    }

    private func rows(_ plugins: [HostPlugin]) -> some View {
        ForEach(plugins) { row in
            NavigationLink {
                InstalledPlugin(client: client, initial: row)
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    LabeledContent(row.name, value: row.stateWords)
                    if !row.labels.isEmpty {
                        Text(verbatim: row.labels.joined(separator: " · ")).font(.footnote).foregroundStyle(Theme.subtle)
                    }
                }.frame(minHeight: 44)
            }
        }
    }

    @ViewBuilder private var catalogue: some View {
        if let matches {
            if matches.entries.isEmpty { Text("No matching plugins") }
            ForEach(matches.entries, id: \.key) { row in
                VStack(alignment: .leading, spacing: 6) {
                    Text(Sealed.visible(row.name?.text ?? row.id)).font(.headline)
                    if let words = row.description?.text { Text(Sealed.visible(words)).font(.subheadline) }
                    Text(Sealed.visible(row.index)).font(.caption).foregroundStyle(Theme.subtle)
                    if let version = row.installed { Text(phoneText("Installed · {0}", Sealed.visible(version))).font(.footnote) }
                    else {
                        Menu("Install") {
                            Button("Latest version") { install(.index(row.id, url: row.index, version: nil)) }
                            ForEach(row.versions, id: \.version) { version in
                                Button(Sealed.visible(version.version)) { install(.index(row.id, url: row.index, version: version.version)) }
                            }
                        }.frame(minHeight: 44)
                    }
                }
            }
        }
        Section("Install from npm") {
            TextField("Package name", text: $package).textInputAutocapitalization(.never).autocorrectionDisabled()
            let name = package.trimmingCharacters(in: .whitespacesAndNewlines)
            Button("Install package") { install(.package(name)) }.disabled(name.isEmpty || name.utf16.count > 214)
        }
    }

    @ViewBuilder private var known: some View {
        if let session {
            ForEach(offered.filter { $0.on && !$0.pages.isEmpty && (matchesSearch($0.name) || $0.pages.contains { matchesSearch($0.name) }) }) { item in
                Section(item.name) { SessionPageLinks(item: item, session: session, client: client) }
            }
        }
        if let connectors {
            Section("Connectors") {
                ForEach(connectors.connectors.filter { matchesSearch($0.name) }) { row in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(Sealed.visible(row.name)).font(.headline)
                        Text(Sealed.visible(row.about)).font(.subheadline)
                        if let limit = row.limit { Text(Sealed.visible(limit)).font(.footnote) }
                        if row.plugin == nil {
                            Button("Add connector") { install(.connector(row.address)) }.frame(minHeight: 44)
                        } else { Text("Installed").font(.footnote) }
                    }
                }
            }
            if let parts = connectors.parts, !parts.isEmpty {
                Section("On this environment") {
                    ForEach(parts.filter { matchesSearch($0.name) }) { part in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(Sealed.visible(part.name)).font(.headline)
                            Text(Sealed.visible(part.about)).font(.subheadline)
                            Text(Sealed.visible(part.asks)).font(.footnote)
                            if part.on { Text("On").font(.footnote) }
                            else if part.setUp == true { Text("Open the plugin in Settings to finish setup.").font(.footnote) }
                            else { Button("Turn on") { install(.part(part.plugin)) }.frame(minHeight: 44) }
                        }
                    }
                }
            }
        }
        Section("MCP server") {
            TextField("Server address", text: $address).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Add server") { install(.connector(address)) }.disabled(Self.address(address) == nil)
        }
    }

    @ViewBuilder private var newer: some View {
        if let updates {
            let available = updates.offered ?? []
            if available.isEmpty && (updates.failed ?? []).isEmpty { Text("No updates available") }
            ForEach(available) { row in
                Button { update(row.id) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(phoneText("Update {0}", Sealed.visible(row.id)))
                        Text(Sealed.visible(row.from + " → " + row.to)).font(.footnote)
                        if let why = row.why { Text(Sealed.visible(why)).font(.footnote) }
                    }.frame(minHeight: 44)
                }
            }
            ForEach(updates.failed ?? []) { row in Text(Sealed.visible(row.id + " · " + (row.why ?? phoneText("Update unavailable")))) }
        }
    }

    @ViewBuilder private var indexes: some View {
        if let sources {
            ForEach(sources.indexes) { row in
                VStack(alignment: .leading, spacing: 6) {
                    if let name = row.name { Text(Sealed.visible(name)).font(.headline) }
                    Text(Sealed.visible(row.url)).font(.subheadline).textSelection(.enabled)
                    if row.error != nil { Text("This source couldn’t be read.").font(.footnote) }
                    Button("Remove source", role: .destructive) { change(.removeIndex(row.url)) }.frame(minHeight: 44)
                }
            }
        }
        if indexApproval {
            Section("Add a source") {
                TextField("HTTPS index address", text: $source).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Add source") { change(.addIndex(source)) }.disabled(Self.address(source)?.scheme?.lowercased() != "https")
            }
        }
    }

    static func address(_ raw: String) -> URL? {
        guard SessionBrowser.webAddress(raw) == raw, let url = URL(string: raw), url.user == nil, url.password == nil else { return nil }
        return url
    }
    private func load() async {
        failed = false; loading = true
        defer { if !Task.isCancelled { loading = false } }
        do {
            switch page {
            case "Installed":
                let rows = try await client.host(.plugins)
                if let kind, !rows.contains(where: { $0.labels.contains(kind) }) { self.kind = nil }
                plugins = rows
            case "Catalogue":
                matches = nil
                let term = String(query.prefix(256))
                try await Task.sleep(for: .milliseconds(280))
                let result = try await client.host(.findPlugins(term))
                if !Task.isCancelled { matches = result }
            case "Connectors":
                if let session { offered = (try? await client.options(session: session))?.connectors ?? [] }
                connectors = try await client.host(.availableConnectors)
            case "Updates": updates = try await client.host(.checkUpdates)
            default:
                indexApproval = (try? await client.phoneControls())?.features.contains("indexApproval") == true
                sources = try await client.host(.sources)
            }
        } catch { if !Task.isCancelled { failed = true } }
    }
    private func install(_ source: CatalogueSource) {
        perform {
            let result = try await client.host(.install(source))
            if result.card != nil || result.state == "waiting" { return phoneText("Check the approval card to continue.") }
            return Sealed.visible(result.id + " · " + result.state)
        }
    }
    private func update(_ id: String) {
        perform {
            let result = try await client.host(.updatePlugin(id))
            if result.updated.contains(where: { $0.id == id }) { return "Plugin updated." }
            if let failure = result.failed?.first(where: { $0.id == id }) {
                if let why = failure.why, !why.isEmpty { return Sealed.visible(why) }
                return phoneText("The plugin couldn’t be updated.")
            }
            if let why = result.offered?.first(where: { $0.id == id })?.why, !why.isEmpty {
                return why.hasSuffix("waiting for your yes on its card") ? phoneText("Check the approval card to continue.") : Sealed.visible(why)
            }
            return phoneText("Check the plugin on your environment.")
        }
    }
    private func change(_ request: HostRequest<HostOutcome>) {
        perform {
            if case .card = try await client.host(request) { return phoneText("Check the approval card to continue.") }
            source = ""
            return phoneText("Sources updated.")
        }
    }
    private func perform(_ action: @escaping () async throws -> String) {
        guard !working else { return }
        working = true; message = nil
        Task {
            defer { working = false }
            do { message = try await action(); revision += 1 }
            catch let e as SettingsRefused { message = engineWords(Sealed.visible(e.words)) }
            catch { message = phoneText("The change wasn’t confirmed. Check the environment before trying again.") }
        }
    }
}
