import SwiftUI

struct EnvironmentList: View {
    let sessions: SessionsListModel
    let client: any EngineClient
    let open: (SessionRow) -> Void
    @State private var computers = [CodeEnvironment]()
    let draft: NewSessionModel
    let compose: (SessionRow) -> Void
    /// The environment whose sessions are shown; none: all. A new one begins there too.
    @State private var selected: String?

    private var groups: [SessionGroup] {
        let visible = sessions.sessions.filter {
            $0.archived != true && ($0.kind == "coding" || $0.kind == "agent") && (selected == nil || $0.computer == selected)
        }
        let byPath = Dictionary(grouping: visible) { $0.chat ? "chats" : $0.computer + "\u{0}" + ($0.root ?? "") }
        return byPath.map { SessionGroup(project: $0.key, sessions: $0.value.sorted { $0.updatedAt > $1.updatedAt }) }
            .sorted { ($0.sessions.first?.updatedAt ?? 0) > ($1.sessions.first?.updatedAt ?? 0) }
    }


    private var names: [String] {
        Set(computers.map(\.name) + sessions.sessions.map(\.computer)).sorted()
    }

    private func chip(_ name: String?) -> some View {
        let state = computers.first { $0.name == name }?.state
        return Button { pick(name) } label: {
            HStack(spacing: 6) {
                if name != nil { StateDot(state: state) }
                Text(name ?? "All").font(.subheadline.weight(.medium)).fixedSize()
            }
            .padding(.horizontal, 14).frame(minHeight: 40)
            .background(selected == name ? Color.primary.opacity(0.14) : Color.clear, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityValue(state ?? (name == nil ? "" : "Status unknown"))
        .accessibilityAddTraits(selected == name ? .isSelected : [])
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 6) {
                if let one = selected ?? (names.count == 1 ? names.first : nil) { EnvironmentScreenRow(name: one) }
                ForEach(groups) { group in
                    if let first = group.sessions.first {
                        HStack {
                            MossGlyph(first.chat ? .chat : .folder)
                            Text(first.chat ? "Chats" : first.project.isEmpty ? "No folder" : first.project)
                                .font(.headline).fadesWhenLong(wrapLines: 1)
                            Spacer()
                            if first.root != nil || first.chat {
                                Button { compose(first) } label: {
                                    MossGlyph(.edit, size: 22).frame(width: 44, height: 44).contentShape(.rect)
                                }
                                .accessibilityLabel(first.chat ? "New chat" : "New session in " + first.project + " on " + first.computer)
                            }
                        }
                        .padding(.top, 8)
                        ForEach(group.sessions) { row in
                            Button { open(row) } label: {
                                HStack {
                                    ShardFrame(size: 18, time: nil)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(row.title ?? row.untitled).fadesWhenLong(wrapLines: 1)
                                        Text(AgentLook.of(row.backend).name).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
                                    }
                                    Spacer()
                                    StateDot(state: row.badge.rawValue)
                                }
                                .padding(.leading, 26).frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("environment-" + row.id)
                            .accessibilityValue(row.computer + ", " + (row.badge == .none ? row.status.rawValue : row.badge.rawValue))
                        }
                    }
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, ComposerMetrics.side)
        }
        .overlay {
            if sessions.loaded && groups.isEmpty {
                ContentUnavailableView { Label(sessions.errorText ?? "No sessions", moss: .folder, size: 48) }
                    .allowsHitTesting(false)
            }
        }
        .safeAreaBar(edge: .top, spacing: 0) {
            ScrollView(.horizontal) {
                HStack { chip(nil); ForEach(names, id: \.self) { chip($0) } }
                    .padding(.horizontal, ComposerMetrics.side)
            }
            .scrollIndicators(.hidden)
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Environments")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { selected = draft.environment }
        .task { await refresh() }
        .refreshable { await sessions.load(); await refresh() }
    }

    private func refresh() async {
        computers = (try? await client.environmentStates()) ?? []
        if let selected, !names.contains(selected) { pick(nil) }
    }
    private func pick(_ name: String?) {
        selected = name
        Task { await draft.move(to: name) }
    }
}
