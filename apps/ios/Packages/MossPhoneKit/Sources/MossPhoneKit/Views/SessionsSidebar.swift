import SwiftUI

/// MOSS Code's sessions, in the panel revealed at the left: grouped by project folder, under the system's navigation bar (the
/// bell, plus), Apple's search at its bottom, and the hosts and the profile (Settings) at its bottom edge. A pick opens the session.
struct SessionsSidebar: View {
    @Bindable var model: SessionsListModel
    let cards: CardsModel
    let computer: String?
    let notices: NoticesModel?
    let bar: TabBarModel?
    /// The session on screen (marked in the list).
    let current: String?
    let onPick: (SessionRow) -> Void
    let onSettings: () -> Void
    let onBell: () -> Void
    let onNew: () -> Void
    let onNotices: () -> Void
    /// The bar's actions on a row (the system tab bar has no menu of its own on a tab).
    var onChangeIcon: ((SessionRow) -> Void)? = nil
    var onEditBar: (() -> Void)? = nil
    /// The list as the search tab's own page: the tab's stack holds it and the tab bar holds the search field.
    var inSearchTab = false
    /// The hosts and the profile at the panel's bottom edge (not in the search tab).
    var hosts: [PairedHost] = []
    var onSwitchHost: ((PairedHost) -> Void)? = nil
    /// The search tab's page opens the panel from its navigation bar.
    var onDrawer: (() -> Void)? = nil
    @Environment(\.nowMs) private var nowOverride
    @Environment(\.searchOpensAtLaunch) private var searchOpens
    @State private var query = ""
    @State private var searching = false

    private var now: Int64 { nowOverride ?? Int64(Date().timeIntervalSince1970 * 1000) }
    private var since: Int64? { if case .unreachable(let s) = model.connection { return s } else { return nil } }
    private var waiting: Set<String> { Set(cards.cards.filter { cards.note(for: $0) == nil }.compactMap(\.session)) }
    private var groups: [SessionGroup] { SessionsSidebar.filter(model.groups, query) }

    /// The groups whose sessions match the search (by title, project or branch), each keeping only its matches.
    static func filter(_ groups: [SessionGroup], _ query: String) -> [SessionGroup] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return groups }
        return groups.compactMap { g in
            let hit = g.sessions.filter { ($0.title ?? "").lowercased().contains(q) || g.project.lowercased().contains(q) || ($0.branch ?? "").lowercased().contains(q) }
            return hit.isEmpty ? nil : SessionGroup(project: g.project, sessions: hit)
        }
    }

    var body: some View {
        if inSearchTab {
            // The list is the side panel, never a page of its own: here (the search tab's page) it shows only what a search
            // finds; with nothing typed the page offers a new session and the panel.
            Group {
                if query.isEmpty && !searching { startPage } else { list }
            }
            .searchable(text: $query, isPresented: $searching, prompt: "Search sessions")
                .task { if searchOpens { try? await Task.sleep(for: .seconds(1.5)); searching = true } }
        } else {
            NavigationStack {
                list
                    .searchable(text: $query, isPresented: $searching, prompt: "Search sessions")
                    .task { if searchOpens { try? await Task.sleep(for: .seconds(1.5)); searching = true } }
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            if let host = hosts.first(where: { $0.isActive }) {
                                Button { onSwitchHost?(host) } label: { HostMark(host: host, size: 44) }
                                    .buttonStyle(.plain)
                                    .railButton("\(host.name), in use", id: "rail-host-\(host.id)", selected: true)
                                    .accessibilityValue(host.reachable == false ? "Can't be reached" : "")
                            }
                        }
                        ToolbarItem(placement: .bottomBar) {
                            Button(action: onSettings) { ProfileMark(size: 44) }
                                .buttonStyle(.plain)
                                .railButton("Settings", id: "rail-settings")
                        }
                        DefaultToolbarItem(kind: .search, placement: .bottomBar)
                    }
            }
        }
    }

    /// The page when no session is open: start one, or open the sessions panel.
    private var startPage: some View {
        ContentUnavailableView {
            Label("No session open", systemImage: "terminal")
        } description: {
            Text("Start one, or pick one from your sessions.")
        } actions: {
            Button("New session", action: onNew).buttonStyle(.borderedProminent).tint(Color.primary)
                .accessibilityIdentifier("start-new")
            if let onDrawer { Button("Sessions", action: onDrawer).tint(Color.primary).accessibilityIdentifier("start-sessions") }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
        .firstScreenBar(waiting: cards.waitingCount, plusLabel: "New session", drawerLabel: "Sessions", onDrawer: onDrawer, onBell: onBell, onPlus: onNew)
        .task { model.start() }
    }

    private var list: some View {
        let waiting = waiting
        return List {
                if !inSearchTab, let onSwitchHost, hosts.contains(where: { !$0.isActive }) {
                    HostStrip(hosts: hosts.filter { !$0.isActive }, onSwitch: onSwitchHost)
                        .listRow()
                }
                if let notices, !notices.notices.isEmpty, query.isEmpty { NoticesRow(model: notices, onOpen: onNotices).listRow() }
                if model.loadFailed || model.connection != .connected {
                    UnreachableNotice(computer: computer, since: since, onRetry: { Task { await model.load() } }).listRow(top: 8, bottom: 8)
                }
                ForEach(groups) { group in
                    Section {
                        ForEach(group.sessions) { s in
                            Button { onPick(s) } label: {
                                SessionListRow(session: s, now: now, waiting: waiting.contains(s.id))
                                    .padding(.horizontal, 10)
                                    .background(s.id == current ? Theme.barPill : Color.clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(s.id == current ? .isSelected : [])
                            .accessibilityIdentifier("list-row")
                            .listRowInsets(EdgeInsets(top: 0, leading: 10, bottom: 0, trailing: 10))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                            .contextMenu {
                                if let bar {
                                    if let onChangeIcon { Button { onChangeIcon(s) } label: { Label("Change icon", systemImage: "square.grid.2x2") } }
                                    if bar.isOnBar(s.id) {
                                        if bar.canMove(s.id, by: -1) { Button { bar.move(s.id, by: -1) } label: { Label("Move left", systemImage: "arrow.left") } }
                                        if bar.canMove(s.id, by: 1) { Button { bar.move(s.id, by: 1) } label: { Label("Move right", systemImage: "arrow.right") } }
                                        Button(role: .destructive) { bar.remove(s.id) } label: { Label("Remove from bar", systemImage: "minus.circle") }
                                    } else if bar.isFull {
                                        Text(TabBarModel.fullLine)
                                    } else {
                                        Button { bar.add(s.id) } label: { Label("Add to bar", systemImage: "plus.circle") }
                                    }
                                    if let onEditBar { Divider(); Button(action: onEditBar) { Label("Edit bar…", systemImage: "slider.horizontal.3") } }
                                }
                            }
                        }
                    } header: {
                        Text(group.project).font(.footnote).foregroundStyle(Theme.subtle).textCase(nil)
                            .padding(.leading, 14).accessibilityAddTraits(.isHeader)
                    }
                    .listSectionSeparator(.hidden)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(inSearchTab ? Color(uiColor: .systemBackground) : Theme.panel)
            .overlay {
                if !model.loaded { ProgressView("Loading").controlSize(.large) }
                else if model.groups.isEmpty, !model.loadFailed {
                    ContentUnavailableView {
                        Label("No sessions", systemImage: "terminal")
                    } description: { Text("Start one here, or on your computer.") }
                } else if !query.isEmpty, groups.isEmpty { ContentUnavailableView.search(text: query) }
            }
            .launchScroll()
            // The system's navigation bar: the bell while something waits, plus (and in the search tab, the panel's button).
            .firstScreenBar(waiting: cards.waitingCount, plusLabel: "New session", drawerLabel: "Sessions", onDrawer: inSearchTab ? onDrawer : nil, onBell: onBell, onPlus: onNew)
            .task { model.start() }
    }
}
