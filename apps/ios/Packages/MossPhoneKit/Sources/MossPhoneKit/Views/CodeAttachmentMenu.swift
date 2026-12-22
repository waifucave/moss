import SwiftUI

/// The system positions the menu relative to the plus and the keyboard.
/// The host supplies both the available actions and the selected mode.
struct CodeAttachmentMenu: View {
    let offers: ComposerOffers
    let cameraAvailable: Bool
    let camera: () -> Void
    let photos: () -> Void
    let files: () -> Void
    let command: (PluginCommand) -> Void
    let choose: (ComposerMode) -> Void

    var body: some View {
        Menu {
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
                        Button(mode.name, moss: mode.selected ? .checkCircle : .circle) {
                            choose(mode)
                        }
                        .accessibilityValue(mode.selected ? "Selected" : "")
                    }
                }
            }
        } label: {
            MossGlyph(.plus, size: 23)
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: 44, height: 44).contentShape(.circle)
        }
        .buttonStyle(.plain).menuOrder(.fixed)
        .accessibilityLabel("Add to message")
    }
}
