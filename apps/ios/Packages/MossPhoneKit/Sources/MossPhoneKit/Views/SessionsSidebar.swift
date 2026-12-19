import SwiftUI

/// MOSS Code's sessions, in the panel revealed at the left: grouped by project folder, under the system's navigation bar (the
/// bell, plus), Apple's search at its bottom, and the hosts and the profile (Settings) at its bottom edge. A pick opens the session.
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
    let onNotices: () -> Void
    /// The bar's actions on a row (the system tab bar has no menu of its own on a tab).
    var onChangeIcon: ((SessionRow) -> Void)? = nil
    /// The hosts and the profile at the panel's bottom edge (not in the search tab).
    var hosts: [PairedHost] = []
    var onSwitchHost: ((PairedHost) -> Void)? = nil
    @Environment(\.nowMs) private var nowOverride
    @Environment(\.searchOpensAtLaunch) private var searchOpens
    @State private var query = ""
    @State private var searching = false
    @Namespace private var selection
    @Environment(\.accessibilityReduceMotion) private var reduce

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
        NavigationStack {
            list
                .searchable(text: $query, isPresented: $searching, prompt: "Search sessions")
                .task { if searchOpens { try? await Task.sleep(for: .seconds(1.5)); searching = true } }
                .toolbar {
                    ToolbarItem(placement: .bottomBar) {
                        Button(action: onSettings) { ProfileMark(size: 44) }
                            .buttonStyle(.plain)
                            .railButton("Settings", id: "rail-settings")
                    }
                    DefaultToolbarItem(kind: .search, placement: .bottomBar)
                }
        }
    }

    private var list: some View {
        let waiting = waiting
        return List {
                if let notices, !notices.notices.isEmpty, query.isEmpty { NoticesRow(model: notices, onOpen: onNotices).listRow() }
                if model.loadFailed || model.connection != .connected {
                    UnreachableNotice(computer: computer, since: since, onRetry: { Task { await model.load() } }).listRow(top: 8, bottom: 8)
                }
                ForEach(groups) { group in
                    Section {
                        ForEach(group.sessions) { s in
                            Button { onPick(s) } label: {
                                SessionListRow(session: s, now: now, waiting: waiting.contains(s.id))
                                    .padding(.horizontal, 22)
                                    .overlay(alignment: .leading) {
                                        if s.id == current {
                                            UnevenRoundedRectangle(bottomTrailingRadius: 3, topTrailingRadius: 3)
                                                .fill(Color.primary).frame(width: 4, height: 30)
                                                .matchedGeometryEffect(id: "session", in: selection)
                                        }
                                    }
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(s.id == current ? .isSelected : [])
                            .accessibilityIdentifier("list-row")
                            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                            .contextMenu {
                                if let onChangeIcon {
                                    Button { onChangeIcon(s) } label: { Label("Change icon", systemImage: "square.grid.2x2") }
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
            .background(Theme.panel)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .toolbarBackground(.hidden, for: .navigationBar)
            .animation(reduce || Motion.stillForTests ? nil : .snappy(duration: 0.24), value: current)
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
            .firstScreenBar(waiting: cards.waitingCount, plusLabel: "New session", drawerLabel: "Sessions", onBell: onBell, onPlus: onNew)
            .safeAreaBar(edge: .bottom, spacing: 0) {
                if let onSwitchHost {
                    HostStrip(hosts: hosts, onSwitch: onSwitchHost)
                }
            }

    }
}
