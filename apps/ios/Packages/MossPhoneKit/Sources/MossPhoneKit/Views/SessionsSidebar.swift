import SwiftUI
import UIKit

/// The active host supplies the sessions. Filtering its environments never changes the pairing.
struct SessionsSidebar: View {
    @Environment(\.demoExamples) private var examples
    @Bindable var model: SessionsListModel
    let cards: CardsModel
    let computer: String?
    let notices: NoticesModel?
    /// The session on screen (marked in the list).
    let current: String?
    let onPick: (SessionRow) -> Void
    let settings: SettingsModel
    let onSettings: (SettingsPage?) -> Void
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
    @Environment(\.openSessionTabs) private var openTabs
    @Binding var archived: Bool
    /// The sessions whose own ones are folded away.
    @State private var folded: Set<String> = []
    @State private var foldedFolders = Set<Project.Location>()
    @State private var restoreFailed = false
    @State private var deleteTarget: SessionRow?
    @State private var archiveFailed = false
    @State private var refusal: String?
    @State private var query = ""
    @Binding var searching: Bool
    @State private var directoryProjects: [ProjectInfo] = []
    @State private var directoryRoutines: [CodeSchedule] = []
    @State private var searchProject: String?
    @Binding var showLibrary: Bool
    @State private var available = Set<String>()
    @Binding var place: DirectoryPlace?
    var back: (() -> Void)?
    var forward: (() -> Void)?
    @State private var plans: [PlanUsage.Reading] = []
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
            return Project(id: location, project: name.isEmpty ? phoneText("No folder") : name, sessions: sessions)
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
            let hit = g.sessions.filter { row in
                [row.title, row.label, g.project, row.codingProject?.name, row.branch].compactMap { $0 }.contains { $0.lowercased().contains(q) }
            }
            return hit.isEmpty ? nil : SessionGroup(project: g.project, sessions: hit)
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                if searching {
                    VStack(spacing: 0) {
                        HStack(spacing: 4) {
                            SessionListSearch(text: $query, prompt: archived ? phoneText("Search sessions") : phoneText("Search MOSS Code"))
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, minHeight: 52)
                            Button(phoneText("Cancel")) { searching = false }
                                .foregroundStyle(.primary).frame(minHeight: 44).layoutPriority(1)
                                .keyboardShortcut(.cancelAction)
                        }.padding(.leading, 8).padding(.trailing, 20)
                        list
                    }
                } else { list }
            }
                .navigationTitle(archived ? phoneText("Archived") : phoneText("Sessions"))
                .modifier(ConfirmSessionDeletion(model: model, target: $deleteTarget))
                .alert(phoneText("Couldn’t archive this session"), isPresented: $archiveFailed) { Button(phoneText("OK")) {} } message: { if let refusal { Text(verbatim: refusal) } }
                .navigationDestination(item: $searchProject) { id in
                    ProjectHome(client: client, sessions: model, id: id, pick: onPick)
                }
                .alert(phoneText("Couldn’t restore the session"), isPresented: $restoreFailed) { Button(phoneText("OK")) {} } message: { if let refusal { Text(verbatim: refusal) } }.navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if !MenuPlace.at("noback") { ToolbarItem(placement: .topBarLeading) {
                        Button {
                            if archived { archived = false; query = "" } else { onClose() }
                        } label: { Label(phoneText("Back"), moss: .chevronLeft, mark: .back) }
                            .accessibilityIdentifier("sessions-back")
                    } }
                    if !plans.isEmpty && !searching {
                        ToolbarItem(placement: .topBarTrailing) { PlanRing(readings: plans) { place = .usage } }.sharedBackgroundVisibility(.hidden)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        // The system's menu is lower than the screen: with three environments ten rows are all it shows without scrolling, nine in the menus within it.
                        Menu {
                            // No section of their own: the system drops the identifiers of a menu's rows within one.
                            // Beside each other in one row with Search, or Settings would be out of sight.
                            if back != nil || forward != nil {
                                ControlGroup {
                                    if let back { Button(phoneText("Back"), menu: .arrowLeft, action: back).keyboardShortcut("[", modifiers: .command) }
                                    if let forward { Button(phoneText("Forward"), menu: .arrowRight, action: forward).keyboardShortcut("]", modifiers: .command) }
                                    search
                                }
                                .controlGroupStyle(.compactMenu)
                            }
                            Button(phoneText("New session"), menu: .edit, action: onNew).keyboardShortcut("n")
                            Button(phoneText("New project"), menu: .peopleAdd, action: onNewProject)
                                .accessibilityIdentifier("new-project")
                            if back == nil, forward == nil { search }
                            if cards.waitingCount > 0 {
                                Button(phoneText("Needs you ({0})", cards.waitingCount), menu: .bell, action: onBell)
                            }
                            if let onSwitchHost, hosts.count > 1 {
                                Section {
                                    ForEach(hosts) { host in
                                        Button(host.name, menu: host.isActive ? .check : .monitor) {
                                            onSwitchHost(host)
                                        }
                                        .disabled(host.isActive)
                                        .accessibilityIdentifier("rail-host-\(host.id)")
                                    }
                                }
                            }
                            Section {
                                Menu { shown } label: { Label(phoneText("View"), moss: .filterLines, size: CodeMark.menuSide) }
                                Menu { places } label: { Label(phoneText("More"), moss: .more, size: CodeMark.menuSide) }
                                Button(phoneText("Settings"), menu: .gear) { onSettings(nil) }
                                    .accessibilityIdentifier("rail-settings")
                            }
                        } label: {
                            if MenuPlace.at("icon") { Label(phoneText("Session list actions"), moss: .more, mark: .more).labelStyle(.iconOnly) }
                            else if MenuPlace.at("image") { Image(uiImage: MossIcon.more.template(side: CodeMark.barSide, zoom: CodeMark.more.zoom, weight: CodeMark.more.weight)).renderingMode(.template).accessibilityLabel(phoneText("Session list actions")) }
                            else if MenuPlace.at("drawn") { MossGlyph(.more, size: 22, weight: CodeMark.more.weight).dynamicTypeSize(.large).accessibilityLabel(phoneText("Session list actions")) }
                            else if MenuPlace.at("plain") { Label(phoneText("Session list actions"), moss: .more) }
                            else { Label(phoneText("Session list actions"), moss: .more, mark: .more) }
                        }
                        .menuOrder(.fixed)
                        .accessibilityIdentifier("sessions-more")
                    }
                }
                .onChange(of: searching) { _, open in if !open { query = "" } }
                // Keyboard and list updates can move a lazy result out of the viewport.
                // Fetch once for the search, independently of any particular result being visible.
                .task(id: searching && !archived && !available.isEmpty && !CodeAction.commandsOnly(query)) {
                    guard searching, !archived, !available.isEmpty, !CodeAction.commandsOnly(query) else {
                        directoryProjects = []; directoryRoutines = []
                        return
                    }
                    async let schedules = try? client.codeSchedules()
                    let found = try? await client.codeProjects()
                    guard !Task.isCancelled else { return }
                    directoryProjects = found?.projects ?? []
                    let times = await schedules
                    if !Task.isCancelled { directoryRoutines = times?.routines ?? [] }
                }
                .task { if searchOpens { searching = true } }
                .task(id: model.connection == .connected) {
                    environments = (try? await client.environmentStates()) ?? []
                    if model.connection == .connected { available = Set((try? await client.phoneControls())?.features ?? []) }
                }
                .task(id: model.connection == .connected && !available.isEmpty ? (selected ?? "") : nil) {
                    plans = []
                    guard model.connection == .connected, !available.isEmpty else { return }
                    let readings = try? await client.planUsage(on: selected).readings
                    if !Task.isCancelled { plans = readings ?? [] }
                }
                .sheet(isPresented: $showLibrary) {
                    NavigationStack {
                        LibraryScreen(client: client, sessions: model.sessions) { row in
                            showLibrary = false
                            onPick(row)
                        }
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showLibrary = false } } }
                    }
                }
                .sheet(item: $place) { sheet in
                    DirectorySheet(place: sheet, client: client, sessions: model, pick: onPick)
                }
        }
    }

    private var search: some View {
        Button(phoneText("Search"), menu: .search) { searching = true }.keyboardShortcut("f")
            .accessibilityIdentifier("sessions-search")
    }

    /// What the list shows, and in which order.
    @ViewBuilder private var shown: some View {
        CodeSessionOrderMenu(order: $order, newestFirst: $newestFirst)
        Button(archived ? phoneText("Sessions") : phoneText("Archived"), menu: .archive) {
            archived.toggle()
            selected = nil
            query = ""
        }
        if let openTabs { Button(phoneText("Session tabs"), menu: .tabGroup, action: openTabs) }
    }

    /// The other places, the ones a person goes to most first. The nine rows a menu within the menu shows at once are used up: a new one goes in a menu within it.
    @ViewBuilder private var places: some View {
        Section {
            if !archived { Button(phoneText("Library"), menu: .library) { showLibrary = true } }
            if !available.isEmpty {
                Button(phoneText("Projects"), menu: .folder) { place = .projects }
                Button(phoneText("Routines"), menu: .list) { place = .routines }
            }
            if available.contains("plugins") {
                Button(phoneText("Plugins"), menu: .plugin) { place = .plugins }
            }
            if !available.isEmpty {
                Button(phoneText("Instructions and memory"), menu: .list) { place = .instructions }
            }
        }
        Section {
            if available.contains("archive") {
                Button(phoneText(DirectoryPlace.archive.rawValue), menu: .archive) { place = .archive }
            }
            if available.contains("outside") {
                Button(phoneText(DirectoryPlace.outside.rawValue), menu: .folderOpen) { place = .outside }
            }
        }
        Section {
            if !archived {
                Button(phoneText("Actions"), menu: .controls) { query = ">"; searching = true }
                    .keyboardShortcut("k")
            }
            Menu { account } label: { Label(phoneText("Account"), moss: .account, size: CodeMark.menuSide) }
        }
    }

    /// What is about the person and their environments. The pages of Settings stand in Settings, one press away.
    @ViewBuilder private var account: some View {
        Section {
            if !available.isEmpty { Button(phoneText("Usage"), menu: .chart) { place = .usage } }
            if examples == nil { Button(phoneText("Add environment"), menu: .linkAdd, action: onAddEnvironment) }
            if !available.isEmpty {
                Button(phoneText("Settings as JSON"), menu: .list) { place = .configuration }
            }
        }
        Section {
            if let docs = URL(string: "https://moss.waifucave.com/docs/") {
                Link(destination: docs) { Label(phoneText("Help"), moss: .help, size: CodeMark.menuSide) }
            }
            if let feedback = URL(string: "https://github.com/waifucave/moss/issues") {
                Link(destination: feedback) { Label(phoneText("Feedback"), moss: .chat, size: CodeMark.menuSide) }
            }
            if let apps = URL(string: "https://moss.waifucave.com/docs/phones/") {
                Link(destination: apps) { Label(phoneText("Phone apps"), moss: .devices, size: CodeMark.menuSide) }
            }
        }
    }

    private func run(_ action: CodeAction) {
        switch action {
        case .newSession: onNew()
        case .newProject: onNewProject()
        case .library: showLibrary = true
        case .projects: place = .projects
        case .routines: place = .routines
        case .memory: place = .instructions
        case .archive: place = .archive
        case .outside: place = .outside
        case .plugins: place = .plugins
        case .usage: place = .usage
        case .settings: onSettings(nil)
        case .addEnvironment: onAddEnvironment()
        case .cards: onBell()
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
        let state = model.connection == .connected ? environments.first { $0.name == name }?.state : nil
        return EnvironmentChip(name: name, state: state, selected: selected == name) { selected = name }
    }

    private var list: some View {
        let waiting = waiting
        let palette = !archived && CodeAction.commandsOnly(query)
        let rows = palette ? [] : order.ordered(matching, waiting: waiting, newestFirst: newestFirst)
        let projects = archived ? [] : CodingProject.groups(rows)
        // What a session started is no row of its own: it is seen under that one, or found by a search.
        let whole = archived || !query.isEmpty, listed = rows.filter { $0.codingProject == nil }
        let nest = SessionNest(listed + (whole ? [] : model.started.values.flatMap { $0 }.filter { $0.placed != true }))
        let ordinary = whole ? nest.tops : nest.tops.filter { $0.isListed || $0.isBots }
        let chats = order == .project ? ordinary.filter { $0.chat && $0.pinned != true } : []
        let visible = order == .project ? groups(ordinary.filter { $0.pinned != true && !$0.chat }) : []
        let counts = Dictionary(grouping: visible, by: \.project)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                filters.padding(.vertical, CodeListRhythm.chips)
                if !query.isEmpty, !archived {
                    CodeSearch(client: client, sessions: model, settings: settings, query: query, computer: selected,
                               available: available, pick: onPick, openProject: { searchProject = $0 },
                               openSetting: { onSettings($0) }, run: run, foundProjects: directoryProjects, routines: directoryRoutines)
                    if !palette { MessageMatches(client: client, query: query, sessions: model, pick: onPick) }
                }
                if let notices, !notices.notices.isEmpty, query.isEmpty {
                    NoticesRow(model: notices, onOpen: onNotices)
                }
                if model.loadFailed || model.connection != .connected {
                    UnreachableNotice(computer: computer, since: since, onRetry: { Task { await model.load() } }).padding(.horizontal, 24)
                }
                if !model.loaded { DaybreakConnecting(loading: phoneText("Opening sessions"), compact: true, retry: { await model.load() }) }
                else if palette {
                    if CodeAction.matching(query, available: available).isEmpty { Text("No matching actions").padding(.horizontal, 24) }
                } else if rows.isEmpty {
                    if !query.isEmpty { Text("No matching titles or folders").font(.footnote).foregroundStyle(Theme.subtle) }
                    else {
                        VStack(spacing: 12) {
                            MossGlyph(.terminal, size: 48).accessibilityHidden(true)
                            Text("No sessions").font(.title2.bold()).foregroundStyle(Color.primary)
                                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                            if available.contains("account"), !archived {
                                Button("Setup guide") { onSettings(.setup) }.buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).accessibilityIdentifier("sessions-setup")
                            }
                        }
                        .frame(maxWidth: .infinity).padding(24)
                    }
                } else if order == .label {
                    let unpinned = rows.filter { $0.pinned != true }
                    ForEach(rows.filter { $0.pinned == true }) { row in
                        sessionButton(Nested(row: row, depth: 0, parent: false), waiting: waiting.contains(row.id))
                    }
                    let labels = Array(Set(unpinned.compactMap(\.label))).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
                    ForEach(labels, id: \.self) { label in
                        Text(Sealed.visible(label)).font(.headline).padding(.horizontal, 24).accessibilityAddTraits(.isHeader)
                        ForEach(unpinned.filter { $0.label == label }) { row in
                            sessionButton(Nested(row: row, depth: 0, parent: false), waiting: waiting.contains(row.id))
                        }
                    }
                    if unpinned.contains(where: { $0.label == nil }) {
                        Text("No label").font(.headline).padding(.horizontal, 24).accessibilityAddTraits(.isHeader)
                        ForEach(unpinned.filter { $0.label == nil }) { row in
                            sessionButton(Nested(row: row, depth: 0, parent: false), waiting: waiting.contains(row.id))
                        }
                    }
                } else if order != .project {
                    ForEach(nested(archived ? rows : rows.filter { $0.codingProject != nil || nest.depth($0) == 0 }, nest)) { n in
                        sessionButton(n, waiting: waiting.contains(n.id))
                    }
                } else {
                    if query.isEmpty {
                        Button { showLibrary = true } label: {
                            Label(phoneText("Library"), moss: .library).font(.body.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).padding(.horizontal, 24).accessibilityIdentifier("open-library")
                        // (The chats' heading is as tall as its button, and brings the room itself.)
                        .padding(.bottom, ordinary.first?.pinned != true && projects.isEmpty && !chats.isEmpty ? 0 : 14)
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
                            .padding(.leading, 24).padding(.bottom, 16).padding(.top, chats.isEmpty ? 0 : 14)
                    }
                    ForEach(visible) { group in
                        project(group, duplicate: (counts[group.project]?.count ?? 0) > 1, first: group.id == visible.first?.id)
                        if !foldedFolders.contains(group.id) || !query.isEmpty {
                            ForEach(nested(group.sessions, nest)) { n in
                                sessionButton(n, waiting: waiting.contains(n.id))
                            }
                        }
                    }
                    // The last row stands clear of the message field, as a conversation's end does.
                    Color.clear.frame(height: ChatRhythm.endGap)
                }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        // Attach the system edge directly to the scrolling content, before
        // search and navigation can introduce another scroll container.
        .safeAreaBar(edge: .bottom, spacing: 0) {
            // The conversation's message field, and named as it is.
            if !searching {
                PhoneBar(fadesInto: Theme.panel) { composer.accessibilityElement(children: .contain).contentShape(.accessibility, Rectangle()).accessibilityIdentifier("chrome-composer") }
            } else {
                PhoneBar(fadesInto: Theme.panel) { Color.clear.frame(height: 28).accessibilityHidden(true).allowsHitTesting(false) }
            }
        }
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .scrollEdgeEffectStyle(.soft, for: .top)
        .launchScroll()
        .endsAtTabs()
    }

    private func sessionButton(_ nested: Nested, waiting: Bool) -> some View {
        let row = nested.row, open = !folded.contains(row.id)
        return Button {
            if archived {
                Task {
                    do {
                        try await model.organize(row.id, .archived(false))
                        archived = false
                    } catch { refusal = (error as? EnvironmentRefused)?.words; restoreFailed = true }
                }
            } else { onPick(row) }
        } label: {
            HStack {
                SessionListRow(session: row, waiting: waiting || nested.needsYouBelow, grouped: order == .project && row.pinned != true && !row.chat, depth: nested.depth,
                               offline: environments.first(where: { $0.name == row.computer })?.state == "offline",
                               folds: nested.parent ? open : nil) { withAnimation(.snappy(duration: 0.22)) { if open { folded.insert(row.id) } else { folded.remove(row.id) } } }
                if archived { Label(phoneText("Restore"), moss: .restore).font(.callout) }
                else if row.pinned == true { MossGlyph(.pin, size: 16).foregroundStyle(Theme.subtle).accessibilityLabel("Pinned") }
            }
        }
        .buttonStyle(.plain).padding(.horizontal, 24)
        .accessibilityAddTraits(row.id == current ? .isSelected : [])
        .accessibilityIdentifier("list-row")
        .modifier(SessionSwipeActions(row: row, enabled: model.offersDeletion(row), archive: {
            Task {
                do { try await model.organize(row.id, .archived(row.archived != true)) }
                catch {
                    refusal = (error as? EnvironmentRefused)?.words
                    if row.archived == true { restoreFailed = true } else { archiveFailed = true }
                }
            }
        }, remove: { deleteTarget = row }))
        .id(row.id)
    }

    private func project(_ group: Project, duplicate: Bool, first: Bool) -> some View {
        let begins = group.sessions.first.flatMap { $0.root?.isEmpty == false ? $0 : nil }
        let closed = foldedFolders.contains(group.id)
        let attention = group.sessions.filter { waiting.contains($0.id) || $0.badge == .needsYou }.count
        let progress = group.sessions.filter { $0.badge == .running }.count
        let place = duplicate ? [group.id.computer, group.id.root].compactMap { $0 }.joined(separator: " • ") : nil
        let info = [place, attention > 0 ? CountWords.needYou(attention) : nil, progress > 0 ? phoneText("{0} working", progress) : nil].compactMap { $0 }
        return FolderHeading(name: group.project, detail: info.isEmpty ? nil : info.joined(separator: " · "),
                             first: first, label: phoneText("New session in ") + group.project, action: begins.map { row in { onProject(row) } },
                             folded: query.isEmpty ? closed : nil, fold: {
            if closed { foldedFolders.remove(group.id) } else { foldedFolders.insert(group.id) }
        })
    }
}

/// A navigation drawer can move the system search field to the bottom on narrow phones.
/// Keep the native field above the scrolling results, including while typing with an IME.
private struct SessionListSearch: UIViewRepresentable {
    @Binding var text: String
    let prompt: String

    final class Bar: UISearchBar {
        private var first = true
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil, first else { return }
            first = false
            searchTextField.becomeFirstResponder()
        }
    }

    final class Coordinator: NSObject, UISearchBarDelegate {
        var text: Binding<String>
        init(_ text: Binding<String>) { self.text = text }
        func searchBar(_ searchBar: UISearchBar, textDidChange searchText: String) {
            text.wrappedValue = searchText
        }
        func searchBarSearchButtonClicked(_ searchBar: UISearchBar) {
            searchBar.searchTextField.resignFirstResponder()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator($text) }
    func makeUIView(context: Context) -> Bar {
        let bar = Bar()
        bar.searchBarStyle = .minimal
        bar.tintColor = .label
        bar.autocapitalizationType = .none
        bar.autocorrectionType = .no
        bar.searchTextField.accessibilityIdentifier = "session-search-field"
        bar.delegate = context.coordinator
        return bar
    }

    func updateUIView(_ bar: Bar, context: Context) {
        context.coordinator.text = $text
        bar.placeholder = prompt
        if bar.searchTextField.markedTextRange == nil && bar.text != text { bar.text = text }
    }
}
