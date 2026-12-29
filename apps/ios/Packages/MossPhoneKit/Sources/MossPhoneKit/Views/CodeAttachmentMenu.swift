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
    var commands: (() -> Void)? = nil
    var panels: (() -> Void)? = nil
    var permissions: (() -> Void)? = nil

    var body: some View {
        Menu {
            Group {
                if offers.pictures {
                    if cameraAvailable { Button(phoneText("Camera"), menu: .camera, action: camera) }
                    Button(phoneText("Photos"), menu: .image, action: photos)
                }
                if offers.files {
                    Button(action: files) {
                        Label(phoneText("Files"), moss: .paperclip, size: CodeMark.menuSide)
                        if let days = offers.fileKeptDays { Text(phoneText("Kept {0} days", days)) }
                    }
                }
                if !offers.commands.isEmpty {
                    Menu {
                        ForEach(offers.commands) { item in
                            Button(item.title) { command(item) }
                        }
                    } label: { Label(phoneText("Plugins"), moss: .plugin, size: CodeMark.menuSide) }
                }
                if let commands { Button(phoneText("Commands"), menu: .list, action: commands) }
                if let panels { Button(phoneText("Folders and panels"), menu: .folder, action: panels) }
                if let permissions { Button(phoneText("Permission mode"), menu: .controls, action: permissions) }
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

/// The same rows on a card of our own, each with its icon on a disc: what opens while the keyboard is up, over its keys.
struct CodeAttachmentCard: View {
    static let width: CGFloat = 320
    static let radius: CGFloat = 48
    /// From one row to the next, and the disc its icon stands on.
    static let rowHeight: CGFloat = 68
    static let disc: CGFloat = 44
    let offers: ComposerOffers
    let cameraAvailable: Bool
    @Binding var showsPlugins: Bool
    let camera: () -> Void
    let photos: () -> Void
    let files: () -> Void
    let command: (PluginCommand) -> Void
    let choose: (ComposerMode) -> Void
    var commands: (() -> Void)? = nil
    var panels: (() -> Void)? = nil
    var permissions: (() -> Void)? = nil

    var body: some View {
        ViewThatFits(in: .vertical) {
            rows
            ScrollView(.vertical) { rows }.scrollBounceBehavior(.basedOnSize)
        }
        .padding(.vertical, 12)
        .glassEffect(.regular, in: .rect(cornerRadius: Self.radius, style: .continuous))
        .accessibilityElement(children: .contain).accessibilityIdentifier("attachment-card")
    }

    private var rows: some View {
        VStack(spacing: 0) {
            if showsPlugins {
                row(phoneText("Plugins"), .chevronLeft, label: phoneText("Back from Plugins")) { withAnimation(.snappy(duration: 0.2)) { showsPlugins = false } }
                ForEach(offers.commands) { item in row(item.title, .plugin) { command(item) } }
            } else {
                if offers.pictures {
                    if cameraAvailable { row(phoneText("Camera"), .camera, action: camera) }
                    row(phoneText("Photos"), .image, action: photos)
                }
                if offers.files { row(phoneText("Files"), .paperclip, detail: offers.fileKeptDays.map { phoneText("Kept {0} days", $0) }, action: files) }
                if !offers.commands.isEmpty { row(phoneText("Plugins"), .plugin, opens: true) { withAnimation(.snappy(duration: 0.2)) { showsPlugins = true } } }
                if let commands { row(phoneText("Commands"), .list, action: commands) }
                if let panels { row(phoneText("Folders and panels"), .folder, action: panels) }
                if let permissions { row(phoneText("Permission mode"), .controls, action: permissions) }
                ForEach(offers.modes, id: \.self) { mode in
                    // The mode in use wears a check at its end, and is read out as selected.
                    row(mode.name, mode.id.lowercased().contains("plan") ? .checklist : .controls, end: mode.selected ? .check : nil) { choose(mode) }
                        .accessibilityAddTraits(mode.selected ? .isSelected : [])
                }
            }
        }
    }

    private func row(_ title: String, _ icon: MossIcon, detail: String? = nil, opens: Bool = false, end: MossIcon? = nil, label: String? = nil, action: @escaping () -> Void) -> some View {
        CardRow(action: action) {
            HStack(spacing: 17) {
                // The discs are one size at every text size: the names stand in one column and have the room.
                Circle().fill(.primary.opacity(0.10)).frame(width: Self.disc, height: Self.disc)
                    .overlay { MossGlyph(icon, size: 24).dynamicTypeSize(...ComposerMetrics.iconCap) }.accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).font(.title3).fadesWhenLong()
                    if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 8)
                if let end = end ?? (opens ? .chevronRight : nil) { MossGlyph(end, size: end == .check ? 20 : 15).accessibilityHidden(true) }
            }
            .padding(.leading, 28).padding(.trailing, 24)
            .frame(maxWidth: .infinity, minHeight: Self.rowHeight, alignment: .leading)
            .contentShape(.rect)
        }
        .accessibilityLabel(label ?? [title, detail].compactMap { $0 }.joined(separator: ", "))
    }
}
