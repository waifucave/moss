import SwiftUI

/// The plus's menu while no keyboard is up (or it can't be drawn over): the system positions it relative to the plus and the keyboard.
/// The host supplies both the available actions and the selected mode.
struct CodeAttachmentMenu: View {
    let offers: ComposerOffers
    let cameraAvailable: Bool
    let camera: () -> Void
    let photos: () -> Void
    let files: () -> Void
    let command: (PluginCommand) -> Void
    let choose: (ComposerMode) -> Void
    /// The menu opened: the system says so only by drawing its rows.
    var opened: () -> Void = {}

    var body: some View {
        Menu {
            Group {
                if offers.pictures {
                    if cameraAvailable { Button("Camera", moss: .camera, action: camera) }
                    Button("Photos", moss: .image, action: photos)
                }
                if offers.files {
                    Button(action: files) {
                        Label("Files", moss: .paperclip)
                        if let days = offers.fileKeptDays { Text("Kept \(days) days") }
                    }
                }
                if !offers.commands.isEmpty {
                    Menu("Plugins", moss: .plugin) {
                        ForEach(offers.commands) { item in
                            Button(item.title) { command(item) }
                        }
                    }
                }
                if !offers.modes.isEmpty {
                    Section {
                        ForEach(offers.modes, id: \.self) { mode in
                            // The system's own check: a menu says a drawn circle to nobody, this one it reads out.
                            Toggle(mode.name, isOn: Binding(get: { mode.selected }, set: { _ in choose(mode) }))
                        }
                    }
                }
            }
            .onAppear(perform: opened)
        } label: {
            MossGlyph(.plus, size: 23)
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: 44, height: 44).contentShape(.circle)
        }
        .buttonStyle(.plain).menuOrder(.fixed)
        .accessibilityLabel("Add to message")
    }
}

/// The same rows on a card of our own, drawn as the system's menu is: what opens while the keyboard is up, over its keys.
struct CodeAttachmentCard: View {
    static let width: CGFloat = 250
    static let radius: CGFloat = 34
    let offers: ComposerOffers
    let cameraAvailable: Bool
    @Binding var showsPlugins: Bool
    let camera: () -> Void
    let photos: () -> Void
    let files: () -> Void
    let command: (PluginCommand) -> Void
    let choose: (ComposerMode) -> Void

    var body: some View {
        ViewThatFits(in: .vertical) {
            rows
            ScrollView(.vertical) { rows }.scrollBounceBehavior(.basedOnSize)
        }
        .padding(.vertical, 10)
        .glassEffect(.regular, in: .rect(cornerRadius: Self.radius, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    private var rows: some View {
        VStack(spacing: 0) {
            if showsPlugins {
                row("Plugins", .chevronLeft, label: "Back from Plugins") { withAnimation(.snappy(duration: 0.2)) { showsPlugins = false } }
                separator
                ForEach(offers.commands) { item in row(item.title, .plugin) { command(item) } }
            } else {
                if offers.pictures {
                    if cameraAvailable { row("Camera", .camera, action: camera) }
                    row("Photos", .image, action: photos)
                }
                if offers.files { row("Files", .paperclip, detail: offers.fileKeptDays.map { "Kept \($0) days" }, action: files) }
                if !offers.commands.isEmpty { row("Plugins", .plugin, opens: true) { withAnimation(.snappy(duration: 0.2)) { showsPlugins = true } } }
                if !offers.modes.isEmpty {
                    separator
                    ForEach(offers.modes, id: \.self) { mode in
                        // The mode in use wears a check, as in the system's menu, and is read out as selected.
                        row(mode.name, mode.selected ? .check : nil) { choose(mode) }
                            .accessibilityAddTraits(mode.selected ? .isSelected : [])
                    }
                }
            }
        }
    }

    private var separator: some View {
        Divider().padding(.horizontal, 24).padding(.vertical, 10)
    }

    private func row(_ title: String, _ icon: MossIcon?, detail: String? = nil, opens: Bool = false, label: String? = nil, action: @escaping () -> Void) -> some View {
        CardRow(action: action) {
            HStack(spacing: 14) {
                // With no icon its room stays, at every text size: the names stand in one column.
                MossGlyph(icon ?? .check, size: 20).opacity(icon == nil ? 0 : 1).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).font(.body).fadesWhenLong()
                    if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 8)
                if opens { MossGlyph(.chevronRight, size: 15) }
            }
            .padding(.leading, 30).padding(.trailing, 24)
            .frame(maxWidth: .infinity, minHeight: detail == nil ? 42 : 60, alignment: .leading)
            .contentShape(.rect)
        }
        .accessibilityLabel(label ?? [title, detail].compactMap { $0 }.joined(separator: ", "))
    }
}
