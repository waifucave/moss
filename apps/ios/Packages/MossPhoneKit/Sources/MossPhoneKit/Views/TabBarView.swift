import SwiftUI

/// MOSS Code's tab bar is the system's own (`TabView`, in `MossCodeRoot`): at most four session tabs and the search tab, its
/// selection Apple's glass lens. A tab's label is an image only, so a session's drawn icon is rendered once into a template
/// image (the tab bar tints it, neutral); a session that needs the person carries one small dot in the same image.
enum BarTabImage {
    @MainActor static func image(icon: String, needsYou: Bool) -> Image {
        let content = ZStack(alignment: .topTrailing) {
            SessionIconView(id: icon, size: 24).foregroundStyle(Color.black).frame(width: 30, height: 30)
            if needsYou { Circle().fill(Color.black).frame(width: 8, height: 8).offset(x: 1, y: -1) }
        }
        .frame(width: 30, height: 30)
        let r = ImageRenderer(content: content)
        r.scale = 3
        guard let ui = r.uiImage else { return Image(systemName: "terminal") }
        return Image(uiImage: ui.withRenderingMode(.alwaysTemplate))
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
                                Text(BarEditorSheet.detail(item.row)).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .onMove { model.move(fromOffsets: $0, toOffset: $1) }
                    .onDelete { model.remove(atOffsets: $0) }
                } header: { FormHeader("On the bar") } footer: {
                    if model.isFull { Text(TabBarModel.fullLine).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("bar-full") }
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
                                        Text(BarEditorSheet.detail(row, withState: true)).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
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
