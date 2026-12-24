import SwiftUI

/// The active host supplies the sessions. Filtering its environments never changes the pairing.
struct SessionsSidebar: View {
    @Bindable var model: SessionsListModel
    let cards: CardsModel
    let computer: String?
    let notices: NoticesModel?
    /// The session on screen (marked in the list).
    let current: String?
    let onPick: (SessionRow) -> Void
    let onSettings: () -> Void
    let onBell: () -> Void
    let onNew: () -> Void
    let onNewProject: () -> Void
    let onNotices: () -> Void
    let onAddEnvironment: () -> Void
    let client: any EngineClient
    let onClose: () -> Void
    let onProject: (SessionRow) -> Void
    let composer: CodeHome
    var hosts: [PairedHost] = []
    var onSwitchHost: ((PairedHost) -> Void)? = nil
    @State private var environments: [CodeEnvironment] = []
    @State private var order = CodeSessionOrder.project
    @State private var newestFirst = true
    @State private var selected: String?
    @Environment(\.searchOpensAtLaunch) private var searchOpens
    @State private var archived = false
    /// The sessions whose own ones are folded away.
    @State private var folded: Set<String> = []
    @State private var restoreFailed = false
    @State private var query = ""
    @State private var searching = false
    @State private var showLibrary = false
    private var since: Int64? { if case .unreachable(let s) = model.connection { return s } else { return nil } }
    private var waiting: Set<String> { Set(cards.cards.filter { cards.note(for: $0) == nil }.compactMap(\.session)) }
    private struct Project: Identifiable {
        struct Location: Hashable {
            let computer: String
            let root: String?
        }
        let id: Location
        let project: String
        let sessions: [SessionRow]
    }

    private var matching: [SessionRow] {
        let old = model.rows.filter { $0.archived == true && $0.isListed }
        // A search finds the ones another session started too, each on its own.
        let below = query.isEmpty || archived ? [] : Dictionary(grouping: model.started.values.flatMap { $0 }, by: \.project).map { SessionGroup(project: $0.key, sessions: $0.value) }
        return Self.filter(archived ? [SessionGroup(project: "", sessions: old)] : model.groups + below, query).flatMap(\.sessions)
            .filter { selected == nil || $0.computer == selected }
    }

    private struct Nested: Identifiable {
        let row: SessionRow
        let depth: Int
        let parent: Bool
        /// Folded away under it, one needs the person: the row says so in its place.
        var needsYouBelow = false
        var id: String { row.id }
    }
    /// The rows with what stands under each of them, a step in for each step down: the sessions it started, and the ones the person put there.
    private func nested(_ rows: [SessionRow], _ nest: SessionNest) -> [Nested] {
        guard !archived else { return rows.map { Nested(row: $0, depth: 0, parent: false) } }
        var out: [Nested] = []
        func place(_ row: SessionRow, _ depth: Int) {
            // A project's members stand in their project, outside the nest, with what each of them started.
            let own = row.codingProject == nil ? nest.under(row) : query.isEmpty ? model.started[row.id]?.filter { $0.placed != true } ?? [] : [], at = out.count
            out.append(Nested(row: row, depth: depth, parent: !own.isEmpty))
            for child in own { place(child, depth + 1) }
            if folded.contains(row.id) {
                out[at].needsYouBelow = out[(at + 1)...].contains { waiting.contains($0.id) || $0.row.badge == .needsYou || $0.needsYouBelow }
                out.removeSubrange((at + 1)...)
            }
        }
        for row in rows { place(row, 0) }
        return out
    }

    private func groups(_ rows: [SessionRow]) -> [Project] {
        let folders = Dictionary(grouping: rows) { Project.Location(computer: $0.computer, root: $0.root) }
        return folders.map { location, sessions in
            let name = sessions.first?.project ?? ""
            return Project(id: location, project: name.isEmpty ? "No folder" : name, sessions: sessions)
        }.sorted {
            let a = $0.sessions.first?.updatedAt ?? 0
            let b = $1.sessions.first?.updatedAt ?? 0
            if a == b { return ($0.project, $0.id.computer, $0.id.root ?? "") < ($1.project, $1.id.computer, $1.id.root ?? "") }
            return newestFirst ? a > b : a < b
        }
    }

    private var names: [String] {
        Set(environments.map(\.name) + model.groups.flatMap { $0.sessions.map(\.computer) }).sorted()
    }

    /// The groups whose sessions match the search (by title, project or branch), each keeping only its matches.
    static func filter(_ groups: [SessionGroup], _ query: String) -> [SessionGroup] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return groups }
        return groups.compactMap { g in
            let hit = g.sessions.filter { ($0.title ?? "").lowercased().contains(q) || g.project.lowercased().contains(q) || ($0.codingProject?.name.lowercased().contains(q) ?? false) || ($0.branch ?? "").lowercased().contains(q) }
            return hit.isEmpty ? nil : SessionGroup(project: g.project, sessions: hit)
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                if searching {
                    list.searchable(text: $query, isPresented: $searching, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search sessions")
                } else { list }
            }
                .navigationTitle(archived ? "Archived" : "Sessions")
                .alert("Couldn’t restore the session", isPresented: $restoreFailed) { Button("OK") {} }.navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Back", moss: .chevronLeft) {
                            if archived { archived = false; query = "" } else { onClose() }
                        }
                            .accessibilityIdentifier("sessions-back")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Section {
                                Button("New session", moss: .edit, action: onNew)
                                Button("New project", moss: .peopleAdd, action: onNewProject)
                                    .accessibilityIdentifier("new-project")
                            }
                            Button("Search", moss: .search) { searching = true }
                            CodeSessionOrderMenu(order: $order, newestFirst: $newestFirst)
                            if cards.waitingCount > 0 {
                                Button("Needs you (\(cards.waitingCount))", moss: .bell, action: onBell)
                            }
                            if let onSwitchHost, hosts.count > 1 {
                                Section("Environments") {
                                    ForEach(hosts) { host in
                                        Button(host.name, moss: host.isActive ? .check : .monitor) {
                                            onSwitchHost(host)
                                        }
                                        .disabled(host.isActive)
                                        .accessibilityIdentifier("rail-host-\(host.id)")
                                    }
                                }
                            }
                            Section("Manage") {
                                Button(archived ? "Sessions" : "Archived", moss: .archive) {
                                    archived.toggle()
                                    selected = nil
                                    query = ""
                                }
                                Button("Add an environment", moss: .linkAdd, action: onAddEnvironment)
                                Button("Settings", moss: .gear, action: onSettings)
                                    .accessibilityIdentifier("rail-settings")
                            }
                        } label: { Label("Session list actions", moss: .more) }
                        .menuOrder(.fixed)
                        .accessibilityIdentifier("sessions-more")
                    }
                }
                .onChange(of: searching) { _, open in if !open { query = "" } }
                .task { if searchOpens { searching = true } }
                .task(id: model.connection == .connected) {
                    environments = (try? await client.environmentStates()) ?? []
                }
        }
    }

    private var filters: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                chip(nil)
                ForEach(names, id: \.self) { name in chip(name) }
            }.padding(.horizontal, 24)
        }
        .scrollIndicators(.hidden)
    }

    private func chip(_ name: String?) -> some View {
        let online = model.connection == .connected && environments.contains { $0.name == name && $0.state == "online" }
        return Button { selected = name } label: {
            HStack(spacing: 6) {
                if name != nil {
                    if online { Circle().fill(.green).frame(width: 6, height: 6) }
                    MossGlyph(.laptop, size: 20)
                }
                Text(name ?? "All").font(.body.weight(.medium))
            }
            .foregroundStyle(selected == name ? Color.primary : Theme.subtle)
            .padding(.horizontal, 16).frame(minHeight: 44)
            .background(selected == name ? Theme.quietButtonFill : Color.clear, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name ?? "All")
        .accessibilityValue(online ? "Online" : "")
        .accessibilityAddTraits(selected == name ? .isSelected : [])
    }

    private var list: some View {
        let waiting = waiting
        let rows = order.ordered(matching, waiting: waiting, newestFirst: newestFirst)
        let projects = archived ? [] : CodingProject.groups(rows)
        // What a session started is no row of its own: it is seen under that one, or found by a search.
        let whole = archived || !query.isEmpty, listed = rows.filter { $0.codingProject == nil }
        let nest = SessionNest(listed + (whole ? [] : model.started.values.flatMap { $0 }.filter { $0.placed != true }))
        let ordinary = whole ? nest.tops : nest.tops.filter(\.isListed)
        let chats = order == .project ? ordinary.filter { $0.chat && $0.pinned != true } : []
        let visible = order == .project ? groups(ordinary.filter { $0.pinned != true && !$0.chat }) : []
        let counts = Dictionary(grouping: visible, by: \.project)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                filters.padding(.vertical, 26)
                if let notices, !notices.notices.isEmpty, query.isEmpty {
                    NoticesRow(model: notices, onOpen: onNotices)
                }
                if model.loadFailed || model.connection != .connected {
                    UnreachableNotice(computer: computer, since: since, onRetry: { Task { await model.load() } }).padding(.horizontal, 24)
                }
                if !model.loaded { DaybreakConnecting(loading: "Opening sessions", compact: true, retry: { await model.load() }) }
                else if rows.isEmpty {
                    if !query.isEmpty { ContentUnavailableView.search(text: query) }
                    else { ContentUnavailableView { Label("No sessions", moss: .terminal, size: 48) } }
                } else if order != .project {
                    ForEach(nested(archived ? rows : rows.filter { $0.codingProject != nil || nest.depth($0) == 0 }, nest)) { n in
                        sessionButton(n, waiting: waiting.contains(n.id))
                    }
                } else {
                    if query.isEmpty {
                        Button { showLibrary = true } label: {
                            Label("Library", moss: .library).font(.body.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).padding(.horizontal, 24).accessibilityIdentifier("open-library")
                        // (The chats' heading is as tall as its button, and brings the room itself.)
                        .padding(.bottom, ordinary.first?.pinned != true && projects.isEmpty && !chats.isEmpty ? 0 : 14)
                        .sheet(isPresented: $showLibrary) {
                            NavigationStack { LibraryScreen(client: client).toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showLibrary = false } } } }
                        }
                    }
                    if ordinary.first?.pinned == true {
                        Text("Pinned").font(.headline).accessibilityAddTraits(.isHeader).padding(.leading, 24)
                        ForEach(nested(ordinary.filter { $0.pinned == true }, nest)) { n in
                            sessionButton(n, waiting: waiting.contains(n.id))
                        }
                    }
                    if !projects.isEmpty {
                        Text("Projects").font(.headline).accessibilityAddTraits(.isHeader)
                            .padding(.leading, 24).padding(.bottom, 8)
                        ForEach(projects) { group in
                            if let lead = group.lead {
                                Button { onPick(lead) } label: {
                                    Label(group.project.name, moss: .people)
                                        .font(.body.weight(.medium)).fadesWhenLong(alwaysFade: true)
                                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain).padding(.horizontal, 24).accessibilityIdentifier("project-" + lead.id)
                            } else {
                                Text(group.project.name).font(.headline).padding(.horizontal, 24)
                            }
                            ForEach(nested(group.rows, nest)) { n in sessionButton(n, waiting: waiting.contains(n.id)) }
                        }
                    }
                    if !chats.isEmpty {
                        HStack {
                            Text("Chats").font(.headline).accessibilityAddTraits(.isHeader)
                            Spacer(minLength: 0)
                            Button { onProject(chats[0]) } label: {
                                MossGlyph(.edit, size: 22).foregroundStyle(Theme.subtle).frame(width: 44, height: 44).contentShape(.rect)
                            }.buttonStyle(.plain).accessibilityLabel("New chat")
                        }.padding(.leading, 24).padding(.trailing, 17)
                        ForEach(nested(chats, nest)) { n in sessionButton(n, waiting: waiting.contains(n.id)) }
                    }
                    if !visible.isEmpty {
                        Text("Folders").font(.headline).accessibilityAddTraits(.isHeader)
                            .padding(.leading, 24).padding(.bottom, 14).padding(.top, chats.isEmpty ? 0 : 14)
                    }
                    ForEach(visible) { group in
                        project(group, duplicate: (counts[group.project]?.count ?? 0) > 1)
                        ForEach(nested(group.sessions, nest)) { n in
                            sessionButton(n, waiting: waiting.contains(n.id))
                        }
                    }
                }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        // Attach the system edge directly to the scrolling content, before
        // search and navigation can introduce another scroll container.
        .safeAreaBar(edge: .bottom, spacing: 0) {
            // The conversation's message field, and named as it is.
            PhoneBar { composer.accessibilityElement(children: .contain).contentShape(.accessibility, Rectangle()).accessibilityIdentifier("chrome-composer") }
        }
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .scrollEdgeEffectStyle(.soft, for: .top)
        .launchScroll()
    }

    private func sessionButton(_ nested: Nested, waiting: Bool) -> some View {
        let row = nested.row, open = !folded.contains(row.id)
        return Button {
            if archived {
                Task {
                    do {
                        try await model.organize(row.id, .archived(false))
                        archived = false
                    } catch { restoreFailed = true }
                }
            } else { onPick(row) }
        } label: {
            HStack {
                SessionListRow(session: row, waiting: waiting || nested.needsYouBelow, grouped: order == .project && row.pinned != true && !row.chat, depth: nested.depth,
                               folds: nested.parent ? open : nil) { withAnimation(.snappy(duration: 0.22)) { if open { folded.insert(row.id) } else { folded.remove(row.id) } } }
                if archived { Label("Restore", moss: .restore).font(.callout) }
                else if row.pinned == true { MossGlyph(.pin, size: 16).foregroundStyle(Theme.subtle).accessibilityLabel("Pinned") }
            }
        }
        .buttonStyle(.plain).padding(.leading, CGFloat(min(depth, 4)) * 20).padding(.horizontal, 24)
        .accessibilityAddTraits(row.id == current ? .isSelected : [])
        .accessibilityIdentifier("list-row")
        .id(row.id)
    }

    private func project(_ group: Project, duplicate: Bool) -> some View {
        // A 24 pt folder and 12 pt gap align the name with its children.
        HStack(spacing: 12) {
            MossGlyph(.folder, size: 23, relativeTo: .title3).frame(width: 24).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(group.project).font(.body.weight(.medium)).fadesWhenLong(alwaysFade: true)
                if duplicate {
                    Text([group.id.computer, group.id.root].compactMap { $0 }.joined(separator: " • "))
                        .font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
                }
            }
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            if let row = group.sessions.first, let root = row.root, !root.isEmpty {
                Button { onProject(row) } label: {
                    MossGlyph(.edit, size: 22).foregroundStyle(Theme.subtle)
                        .frame(width: 44, height: 44).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityLabel("New session in " + group.project)
            }
        }
        .frame(minHeight: 48).padding(.leading, 24).padding(.trailing, 17)
    }
}
