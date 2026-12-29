import SwiftUI

extension EnvironmentValues {
    @Entry var openSessionTabs: (() -> Void)? = nil
}

/// Session tabs are independent of Home, Canvas and Environments. Removing one
/// lets its live subscription go without touching the session on the host.
struct CodeSessionTabs: View {
    let bar: TabBarModel
    let pick: (SessionRow) -> Void
    @State private var search = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if !bar.items.isEmpty {
                    Section("Open tabs") {
                        ForEach(bar.items) { item in
                            Button { pick(item.row) } label: { label(item.row, add: false) }
                                .accessibilityAddTraits(item.id == bar.shownID ? .isSelected : [])
                                .swipeActions {
                                    Button("Close tab") { bar.remove(item.id) }
                                }
                        }
                        .onMove { bar.move(fromOffsets: $0, toOffset: $1) }
                        .onDelete { bar.remove(atOffsets: $0) }
                    }
                }
                if bar.isFull {
                    Text("Close a tab to open another. Your sessions stay in the list.").foregroundStyle(Theme.subtle)
                } else {
                    ForEach(bar.pickerSections(query: search)) { section in
                        Section(Sealed.visible(section.computer)) {
                            ForEach(section.rows) { row in
                                Button {
                                    bar.add(row.id)
                                    if bar.isOnBar(row.id) { pick(row) }
                                } label: { label(row, add: true) }
                                .accessibilityHint("Open in a new tab")
                            }
                        }
                    }
                }
            }
            .searchable(text: $search, prompt: phoneText("Search sessions"))
            .navigationTitle("Session tabs").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { if !bar.items.isEmpty { EditButton() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }.tint(.primary)
    }

    private func label(_ row: SessionRow, add: Bool) -> some View {
        HStack {
            if !add { SessionTabMark(item: BarItem(row: row)) }
            VStack(alignment: .leading) {
                Text(verbatim: Sealed.visible(row.title ?? phoneText(row.untitled))).fadesWhenLong()
                let state = add ? row.badge.rawValue : (BarItem(row: row).tabStatus?.rawValue ?? "")
                let info = [row.computer, row.place, phoneText(state)].filter { !$0.isEmpty }
                Text(verbatim: Sealed.visible(info.joined(separator: " · "))).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong()
            }
            Spacer()
            if add { MossGlyph(.plus) }
            else if bar.shownID == row.id { MossGlyph(.check) }
        }.frame(minHeight: 44).contentShape(.rect)
    }
}

/// The same corner treatment for the chooser’s mark and the personal shard.
struct SessionTabMark: View {
    let item: BarItem
    var body: some View {
        Group {
            if let backend = item.tabAgent {
                AgentMarkView(backend: backend, size: 26).dynamicTypeSize(.large)
            } else {
                SessionShard(row: item.row, size: 26)
            }
        }
        .frame(width: 26, height: 26)
        .overlay(alignment: .bottomTrailing) {
            if let status = item.tabStatus {
                switch status {
                case .done, .stopped:
                    MossGlyph(status == .done ? .checkCircle : .stopCircle, size: 13)
                        .dynamicTypeSize(.large).background(.background, in: .circle)
                        .offset(x: 3, y: 3)
                case .running, .needsYou, .failed, .waiting:
                    // The shard already paints these dots except for background work.
                    if item.tabAgent != nil || status == .waiting || (status == .failed && item.row.status != .failed) {
                        Circle().fill(status == .needsYou ? Theme.waiting : status == .failed ? Color(uiColor: .systemRed) : Color.primary)
                            .frame(width: 7, height: 7)
                            .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 1.5))
                    }
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// These closures belong to the active Code scene. A covered scene supplies none.
struct CodeKeys {
    let create, search, settings, tabs: () -> Void
    let back, forward, close, next, previous: (() -> Void)?
    let items: [BarItem]
    let pick: (SessionRow) -> Void
}

extension FocusedValues {
    @Entry var codeKeys: CodeKeys? = nil
}

public struct CodeKeyCommands: Commands {
    @FocusedValue(\.codeKeys) private var keys
    public init() {}
    public var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button(phoneText("New session")) { keys?.create() }.keyboardShortcut("n").disabled(keys == nil)
            Button(phoneText("Session tabs")) { keys?.tabs() }.keyboardShortcut("t").disabled(keys == nil)
        }
        CommandGroup(replacing: .appSettings) {
            Button(phoneText("Settings")) { keys?.settings() }.keyboardShortcut(",").disabled(keys == nil)
        }
        CommandMenu(phoneText("Sessions")) {
            Button(phoneText("Search")) { keys?.search() }.keyboardShortcut("f").disabled(keys == nil)
            Button(phoneText("Back")) { keys?.back?() }.keyboardShortcut("[").disabled(keys?.back == nil)
            Button(phoneText("Forward")) { keys?.forward?() }.keyboardShortcut("]").disabled(keys?.forward == nil)
            Divider()
            Button(phoneText("Previous tab")) { keys?.previous?() }.keyboardShortcut(.tab, modifiers: [.control, .shift]).disabled(keys?.previous == nil)
            Button(phoneText("Next tab")) { keys?.next?() }.keyboardShortcut(.tab, modifiers: .control).disabled(keys?.next == nil)
            Button(phoneText("Close tab")) { keys?.close?() }.keyboardShortcut("w").disabled(keys?.close == nil)
            ForEach(Array((keys?.items ?? []).enumerated()), id: \.element.id) { i, item in
                Button(item.label) { keys?.pick(item.row) }.keyboardShortcut(KeyEquivalent(Character(String(i + 1))))
            }
        }
    }
}
