import SwiftUI

/// MOSS's own panels. A session remembers those a person has opened (`WorkBoard.tabs`), never a stream or a file's contents.
enum PanelChoice: String, CaseIterable, Identifiable {
    case overview, files, changes, tasks, terminal, browser, simulator, library, controls, plugins, connectors
    var id: String { rawValue }
    init?(_ place: WorkBoard.Place) {
        switch place {
        case .file: self = .files
        case .detail: self = .tasks
        case .edits: self = .changes
        default: self.init(rawValue: place.id)
        }
    }
    var title: String {
        switch self {
        case .tasks: phoneText("Background tasks")
        case .simulator: phoneText("Device preview")
        case .controls: phoneText("Session controls")
        default: phoneText(rawValue.capitalized)
        }
    }
    var data: (icon: MossIcon, key: Character, place: WorkBoard.Place) {
        switch self {
        case .overview: (.panel, "o", .overview)
        case .files: (.folder, "f", .files)
        case .changes: (.fileDiff, "d", .changes)
        case .tasks: (.list, "b", .tasks)
        case .terminal: (.terminal, "t", .terminal)
        case .browser: (.globe, "w", .browser)
        case .simulator: (.phone, "s", .simulator)
        case .library: (.library, "l", .library)
        case .controls: (.controls, "c", .controls)
        case .plugins: (.plugin, "p", .plugins)
        case .connectors: (.link, "k", .connectors)
        }
    }
    func offered(_ features: [String]) -> Bool {
        switch self {
        case .terminal: features.contains("terminals")
        case .simulator: features.contains("simulator")
        case .plugins, .connectors: features.contains("plugins")
        case .browser, .controls: !features.isEmpty
        default: true
        }
    }
}

extension WorkBoard.Place {
    /// A panel that has a tab: MOSS's own, or a plugin's.
    var tab: Self? { if case .plugin = self { self } else { PanelChoice(self)?.data.place } }
    /// It is a tab itself, and no page of one.
    var isTab: Bool { tab == self }
    var tabTitle: String { if case .plugin(let panel) = self { panel.title } else { PanelChoice(self)?.title ?? "" } }
    var tabIcon: MossIcon { PanelChoice(self)?.data.icon ?? .plugin }
}

struct PanelPicker: View {
    let board: WorkBoard
    let controls: SessionControls
    @Environment(SessionsListModel.self) private var sessions

    var body: some View {
        let open = board.openTabs
        let choices = PanelChoice.allCases.filter { $0.offered(board.features) }.map(\.data.place).filter { !open.contains($0) }
        let added = board.pluginPanels.map(WorkBoard.Place.plugin).filter { !open.contains($0) }
        let recent = sessions.recent(in: board.id)
        List {
            if !open.isEmpty {
                Section("Open panels") {
                    ForEach(open) { page in link(page) }
                        .onDelete { offsets in
                            let closing = Set(offsets.map { open[$0] })
                            board.tabs.removeAll { closing.contains($0) }
                        }
                        .onMove { from, to in
                            var ordered = open
                            ordered.move(fromOffsets: from, toOffset: to)
                            board.tabs = ordered
                        }
                }
            }
            if !choices.isEmpty {
                Section("Open a panel") { ForEach(choices) { page in link(page) } }
            }
            if !added.isEmpty {
                Section("From plugins") { ForEach(added) { page in link(page) } }
            }
            if FoldersModel.can(controls.row) {
                Button(phoneText("Working folders"), moss: .folderOpen) { board.showing = .folders }
            }
            if !recent.isEmpty {
                Section("Recent files") {
                    ForEach(recent, id: \.self) { path in
                        Button {
                            board.showing = .file(.init(path: path, folder: false, line: nil, text: nil))
                        } label: {
                            Label(Sealed.visible(path), moss: AttachmentSymbol.forName(path))
                                .fadesWhenLong(wrapLines: 2).frame(minHeight: 44)
                        }
                    }
                }
            }
        }
        .task { await board.loadPluginPanels() }
        .navigationTitle("Panels").navigationBarTitleDisplayMode(.inline)
        .toolbar { if !open.isEmpty { ToolbarItem(placement: .topBarLeading) { EditButton() } } }
    }

    @ViewBuilder private func link(_ page: WorkBoard.Place) -> some View {
        let key = PanelChoice(page)?.data.key
        let row = Button { board.showing = page } label: {
            HStack {
                Label(page.tabTitle, moss: page.tabIcon)
                Spacer()
                if let key, AttachedKeyboard.shared.here {
                    Text("⇧⌘" + key.uppercased()).font(.footnote).foregroundStyle(Theme.subtle)
                }
            }.frame(minHeight: 44)
        }.accessibilityIdentifier("panel-" + page.id)
        if let key { row.keyboardShortcut(KeyEquivalent(key), modifiers: [.shift, .command]) } else { row }
    }
}
