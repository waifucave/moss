import SwiftUI

/// A session remembers the panels a person has opened, never a stream or a file's contents.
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

struct PanelPicker: View {
    let board: WorkBoard
    let controls: SessionControls
    @Environment(SessionsListModel.self) private var sessions

    var body: some View {
        let open = board.tabs.filter { $0.offered(board.features) }
        let choices = PanelChoice.allCases.filter { $0.offered(board.features) && !open.contains($0) }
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
        .navigationTitle("Panels").navigationBarTitleDisplayMode(.inline)
        .toolbar { if !open.isEmpty { ToolbarItem(placement: .topBarLeading) { EditButton() } } }
    }

    private func link(_ page: PanelChoice) -> some View {
        let data = page.data
        return Button { board.showing = data.place } label: {
            HStack {
                Label(page.title, moss: data.icon)
                Spacer()
                if AttachedKeyboard.shared.here {
                    Text("⇧⌘" + data.key.uppercased()).font(.footnote).foregroundStyle(Theme.subtle)
                }
            }.frame(minHeight: 44)
        }.keyboardShortcut(KeyEquivalent(data.key), modifiers: [.shift, .command])
    }
}
