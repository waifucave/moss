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

    private var visible: [SessionRow] {
        sessions.rows.filter {
            $0.archived != true && ($0.kind == "coding" || $0.kind == "agent") && (selected == nil || $0.computer == selected)
        }.sorted { $0.updatedAt > $1.updatedAt }
    }
    private func byFolder(_ rows: [SessionRow]) -> [SessionGroup] {
        Dictionary(grouping: rows) { $0.computer + "\u{0}" + ($0.root ?? "") }.map { SessionGroup(project: $0.key, sessions: $0.value) }
            .sorted { ($0.sessions.first?.updatedAt ?? 0) > ($1.sessions.first?.updatedAt ?? 0) }
    }

    private var away: Bool { sessions.loadFailed || sessions.connection != .connected }
    private var names: [String] {
        Set(computers.map(\.name) + sessions.sessions.map(\.computer)).sorted()
    }

    private func row(_ row: SessionRow, grouped: Bool) -> some View {
        Button { open(row) } label: { SessionListRow(session: row, waiting: false, grouped: grouped) }
            .buttonStyle(.plain).padding(.horizontal, 24)
            .accessibilityIdentifier("environment-" + row.id)
            .accessibilityValue(row.computer + ", " + (row.badge == .none ? row.status.rawValue : row.badge.rawValue))
    }

    var body: some View {
        let visible = visible
        let projects = CodingProject.groups(visible)
        let chats = visible.filter { $0.codingProject == nil && $0.chat }
        let folders = byFolder(visible.filter { $0.codingProject == nil && !$0.chat })
        let alike = Dictionary(grouping: folders) { $0.sessions.first?.project ?? "" }.filter { $0.value.count > 1 }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        EnvironmentChip(name: nil, state: nil, selected: selected == nil) { pick(nil) }
                        ForEach(names, id: \.self) { name in
                            EnvironmentChip(name: name, state: computers.first { $0.name == name }?.state, selected: selected == name) { pick(name) }
                        }
                    }.padding(.horizontal, 24)
                }
                .scrollIndicators(.hidden).padding(.vertical, CodeListRhythm.chips)
                if away {
                    UnreachableNotice(onRetry: { Task { await sessions.load(); await refresh() } }).padding(.horizontal, 24)
                }
                if let one = selected ?? (names.count == 1 ? names.first : nil) { EnvironmentScreenRow(name: one).padding(.horizontal, 24) }
                if !projects.isEmpty {
                    CodeListHeading(title: phoneText("Projects")).padding(.bottom, CodeListRhythm.opened)
                    ForEach(projects) { group in
                        FolderHeading(icon: .people, name: group.project.name, first: group.id == projects.first?.id)
                        ForEach(group.rows) { row($0, grouped: true) }
                    }
                }
                if let newest = chats.first {
                    CodeListHeading(title: phoneText("Chats"), label: phoneText("New chat")) { compose(newest) }
                        .padding(.top, projects.isEmpty ? 0 : CodeListRhythm.folder)
                    ForEach(chats) { row($0, grouped: false) }
                }
                if !folders.isEmpty {
                    CodeListHeading(title: phoneText("Folders")).padding(.bottom, CodeListRhythm.opened)
                        .padding(.top, projects.isEmpty && chats.isEmpty ? 0 : CodeListRhythm.folder)
                    ForEach(folders) { group in
                        if let first = group.sessions.first {
                            FolderHeading(name: first.project.isEmpty ? phoneText("No folder") : first.project,
                                          detail: alike[first.project] == nil ? nil : [first.computer, first.root].compactMap { $0 }.joined(separator: " • "), first: group.id == folders.first?.id,
                                          label: phoneText("New session in {0} on {1}", first.project, first.computer),
                                          action: first.root == nil ? nil : { compose(first) })
                            ForEach(group.sessions) { row($0, grouped: true) }
                        }
                    }
                }
            }
        }
        .overlay {
            if sessions.loaded && visible.isEmpty && !away {
                ContentUnavailableView { Label(phoneText("No sessions"), moss: .folder, size: 48) }
                    .allowsHitTesting(false)
            }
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

/// The room in MOSS Code's two lists of sessions, the side panel's and the Environments page's.
enum CodeListRhythm {
    /// Above the environments (the bar brings ten points more) and under them.
    static let chips: CGFloat = 16
    /// Between a heading and its first folder, beside the room the two rows bring.
    static let opened: CGFloat = 4
    /// Above a folder that follows another one's sessions.
    static let folder: CGFloat = 10
}

/// An environment to narrow the list to; no name: all of them.
struct EnvironmentChip: View {
    let name: String?
    let state: String?
    let selected: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if name != nil {
                    if state == "online" { Circle().fill(.green).frame(width: 6, height: 6) }
                    MossGlyph(.laptop, size: 20)
                }
                Text(name ?? phoneText("All")).font(.body.weight(.medium))
            }
            .foregroundStyle(selected ? Color.primary : Theme.subtle)
            .padding(.horizontal, 16).frame(minHeight: 44)
            .background(selected ? Theme.quietButtonFill : Color.clear, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name ?? phoneText("All"))
        .accessibilityValue(name == nil ? "" : state?.capitalized ?? phoneText("Status unknown"))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// What the rows under it are, with a pen at its end where one of them can be begun.
struct CodeListHeading: View {
    let title: String
    var label: String?
    var action: (() -> Void)?
    var body: some View {
        HStack {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            if let action {
                Button(action: action) {
                    MossGlyph(.edit, size: 22).foregroundStyle(Theme.subtle).frame(width: 44, height: 44).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityLabel(label ?? title)
            }
        }
        .frame(minHeight: 44).padding(.leading, 24).padding(.trailing, 17)
    }
}

/// A folder and its pen, over its sessions: a 24 pt folder and a 12 pt gap put its name over theirs.
struct FolderHeading: View {
    var icon = MossIcon.folderOpen
    let name: String
    var detail: String?
    /// Right under the list's heading; any other follows the sessions of the folder above it.
    let first: Bool
    var label: String?
    var action: (() -> Void)?
    var folded: Bool? = nil
    var fold: (() -> Void)? = nil
    var body: some View {
        HStack(spacing: 12) {
            MossGlyph(icon, size: 25, relativeTo: .title3).frame(width: 24).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.body.weight(.medium)).fadesWhenLong(alwaysFade: true)
                if let detail { Text(detail).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true) }
            }
            .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            if let folded, let fold {
                Button(action: fold) {
                    MossGlyph(folded ? .chevronRight : .chevronDown, size: 17).frame(width: 44, height: 44).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityLabel(phoneText(folded ? "Show sessions in {0}" : "Hide sessions in {0}", name))
            }
            if let action {
                Button(action: action) {
                    MossGlyph(.edit, size: 22).foregroundStyle(Theme.subtle).frame(width: 44, height: 44).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityLabel(label ?? name)
            }
        }
        .frame(minHeight: 48).padding(.top, first ? 0 : CodeListRhythm.folder).padding(.leading, 24).padding(.trailing, 17)
    }
}
