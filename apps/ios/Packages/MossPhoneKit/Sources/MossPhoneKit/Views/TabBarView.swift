import SwiftUI

/// MOSS Code's tab bar: icons only, at the very bottom, four slots across; past four it scrolls (the fifth peeks).
/// The selected item sits on Apple's glass (neutral, untinted), which slides from item to item as the selection moves (one glass
/// shape carried by `glassEffectID`, as the system tab bar's). A tap switches to the session; a long press opens a menu. An empty
/// bar shows one quiet add control, which opens the bar's editor.
struct TabBarView: View {
    @Bindable var model: TabBarModel
    /// The session on screen, if any (the list shows none).
    let selected: String?
    let onSelect: (SessionRow) -> Void
    let onChangeIcon: (SessionRow) -> Void
    let onEdit: () -> Void
    @Namespace private var glass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let items = model.items
        if items.isEmpty {
            Button(action: onEdit) {
                Image(systemName: "plus").font(.system(size: 17, weight: .medium)).foregroundStyle(Theme.subtle)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, minHeight: 56)
            .accessibilityLabel("Add sessions to the bar")
            .accessibilityIdentifier("bar-add")
        } else {
            VStack(spacing: 0) {
                if let line = model.errorLine {
                    Text(line).font(.footnote).foregroundStyle(Theme.subtle)
                        .padding(.vertical, 6).frame(maxWidth: .infinity)
                        .accessibilityIdentifier("bar-error")
                        .task(id: line) { try? await Task.sleep(for: .seconds(4)); model.dismissError(line) }
                }
                GeometryReader { geo in
                    let slot = TabBarModel.slotWidth(count: items.count, width: geo.size.width)
                    ScrollViewReader { proxy in
                        ScrollView(.horizontal, showsIndicators: false) {
                            GlassEffectContainer(spacing: 0) {
                                HStack(spacing: 0) {
                                    ForEach(items) { item in
                                        BarItemButton(item: item, selected: item.id == selected, model: model, glass: glass,
                                                      onSelect: onSelect, onChangeIcon: onChangeIcon, onEdit: onEdit)
                                            .frame(width: slot)
                                            .id(item.id)
                                    }
                                }
                                // Fewer than four sit together in the middle.
                                .frame(minWidth: geo.size.width)
                            }
                            .animation(reduceMotion ? .none : .smooth(duration: 0.32), value: selected)
                        }
                        .scrollBounceBehavior(.basedOnSize)
                        .onAppear { reveal(proxy, items) }
                        .onChange(of: selected) { _, _ in withAnimation { reveal(proxy, items) } }
                    }
                }
                .frame(height: 56)
            }
            .background(Color(uiColor: .systemBackground))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("tab-bar")
        }
    }

    private func reveal(_ proxy: ScrollViewProxy, _ items: [BarItem]) {
        if let s = selected, items.contains(where: { $0.id == s }) { proxy.scrollTo(s, anchor: .center) }
    }
}

private struct BarItemButton: View {
    let item: BarItem
    let selected: Bool
    let model: TabBarModel
    let glass: Namespace.ID
    let onSelect: (SessionRow) -> Void
    let onChangeIcon: (SessionRow) -> Void
    let onEdit: () -> Void

    var body: some View {
        Button { onSelect(item.row) } label: {
            ZStack {
                if selected {
                    // One glass shape for the whole bar: its id moves with the selection, so the glass slides and reshapes between items.
                    Color.clear.frame(width: 68, height: 44)
                        .glassEffect(.regular.interactive(), in: Capsule())
                        .glassEffectID("bar-selection", in: glass)
                }
                SessionIconView(id: item.icon, size: 26)
                    .foregroundStyle(selected ? Color.primary : Theme.subtle)
                if item.needsYou {
                    // The session needs the person: one small neutral dot, nothing else.
                    Circle().fill(Color.primary).frame(width: 9, height: 9)
                        .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 1.5))
                        .offset(x: 17, y: -14)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 56, maxHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.label)
        .accessibilityValue(item.needsYou ? "Needs you" : "")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("bar-item-\(item.id)")
        .contextMenu {
            Button { onChangeIcon(item.row) } label: { Label("Change icon", systemImage: "square.grid.2x2") }
            if model.canMove(item.id, by: -1) { Button { model.move(item.id, by: -1) } label: { Label("Move left", systemImage: "arrow.left") } }
            if model.canMove(item.id, by: 1) { Button { model.move(item.id, by: 1) } label: { Label("Move right", systemImage: "arrow.right") } }
            Button(role: .destructive) { model.remove(item.id) } label: { Label("Remove from bar", systemImage: "minus.circle") }
            Divider()
            Button(action: onEdit) { Label("Edit bar…", systemImage: "slider.horizontal.3") }
        }
    }
}

// MARK: Icon picker

/// The set, as a grid; the session's current icon sits on the same pill as the bar's selected item.
struct IconPickerSheet: View {
    let row: SessionRow
    let current: String
    let onPick: (String) -> Void
    let onDefault: () -> Void
    let onDone: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 72), spacing: 6)], spacing: 6) {
                    ForEach(SessionIcons.ids, id: \.self) { id in
                        Button { onPick(id) } label: {
                            ZStack {
                                if id == current { Capsule().fill(Theme.barPill).frame(width: 68, height: 44) }
                                SessionIconView(id: id, size: 28).foregroundStyle(id == current ? Color.primary : Theme.subtle)
                            }
                            .frame(maxWidth: .infinity, minHeight: 56)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(id)
                        .accessibilityAddTraits(id == current ? .isSelected : [])
                        .accessibilityIdentifier("icon-\(id)")
                    }
                }
                .padding(.horizontal, 16).padding(.top, 8)
                Button("Use the default icon", action: onDefault)
                    .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary)
                    .padding(.vertical, 16)
            }
            .navigationTitle(row.title ?? "Choose an icon")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: onDone) } }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("icon-picker")
    }
}

// MARK: Edit the bar

/// The bar's items (drag to reorder, delete) and, below, every other session of the person's computers to add: a search
/// field on top, sections by computer, the running ones first and then the newest.
struct BarEditorSheet: View {
    @Bindable var model: TabBarModel
    @State var query: String
    let onDone: () -> Void

    var body: some View {
        let items = model.items
        let sections = model.pickerSections(query: query)
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                        TextField("Search sessions", text: $query).autocorrectionDisabled().textInputAutocapitalization(.never)
                            .accessibilityIdentifier("bar-search")
                        if !query.isEmpty {
                            Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                                .buttonStyle(.plain).accessibilityLabel("Clear search")
                        }
                    }
                }
                // While searching, the matches come first: the bar's own items wait above the fold.
                if query.trimmingCharacters(in: .whitespaces).isEmpty {
                Section {
                    if items.isEmpty { Text("Nothing on the bar.").foregroundStyle(Theme.subtle) }
                    ForEach(items) { item in
                        HStack(spacing: 12) {
                            SessionIconView(id: item.icon, size: 24)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.row.title ?? "Untitled").fadesWhenLong(wrapLines: 1)
                                Text(BarEditorSheet.detail(item.row)).font(.footnote).foregroundStyle(Theme.subtle).lineLimit(1)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .onMove { model.move(fromOffsets: $0, toOffset: $1) }
                    .onDelete { model.remove(atOffsets: $0) }
                } header: { FormHeader("On the bar") } footer: {
                    if model.isFull { Text("The bar holds \(TabBarModel.maxItems) sessions.").font(.footnote).foregroundStyle(Theme.subtle) }
                }
                }
                if sections.isEmpty {
                    Section { Text(query.isEmpty ? "Every session is on the bar." : "No session matches.").foregroundStyle(Theme.subtle) } header: { FormHeader("Add sessions") }
                }
                ForEach(sections) { section in
                    Section {
                        ForEach(section.rows) { row in
                            Button { model.add(row.id) } label: {
                                HStack(spacing: 12) {
                                    SessionIconView(id: model.shownIcon(row), size: 24).foregroundStyle(Theme.subtle)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(row.title ?? "Untitled").fadesWhenLong(wrapLines: 1).foregroundStyle(.primary)
                                        Text(BarEditorSheet.detail(row, withState: true)).font(.footnote).foregroundStyle(Theme.subtle).lineLimit(1)
                                    }
                                    Spacer(minLength: 8)
                                    Image(systemName: "plus.circle").foregroundStyle(.primary).accessibilityHidden(true)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(model.isFull)
                            .accessibilityLabel("Add \(row.title ?? "Untitled"), \(row.computer)")
                            .accessibilityIdentifier("bar-add-\(row.id)")
                        }
                    } header: { FormHeader("Add sessions · \(section.computer)") }
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("Edit bar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: onDone) } }
        }
        .presentationDetents([.large])
        .accessibilityIdentifier("bar-editor")
    }

    static func detail(_ row: SessionRow, withState: Bool = false) -> String {
        var parts: [String] = []
        if withState, row.motion == .running { parts.append("Running") }
        if !row.project.isEmpty { parts.append(row.project) }
        if let b = row.branch { parts.append(b) }
        if !withState || parts.isEmpty { parts.insert(row.computer, at: 0) }
        return parts.joined(separator: " · ")
    }
}
