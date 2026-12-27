import SwiftUI

/// The MOSS folder in Settings, This phone: what it holds, and the way to it in Files.
struct MossFolderSection: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    @State private var holds: MossFolder.Holds?

    var body: some View {
        Section {
            FadingDetailRow(label: phoneText("MOSS folder"), value: holds?.words ?? " ")
                .accessibilityIdentifier("settings-moss-folder")
            Button("Open in Files") { if let url = MossFolder.inFiles { openURL(url) } }
                .foregroundStyle(.primary)
                .accessibilityIdentifier("settings-moss-folder-open")
        } footer: {
            Text("Your bots and agents can read and change the files in this folder while MOSS is open. They see nothing else on this phone.").foregroundStyle(Theme.subtle)
        }
        // Read again on the way back from Files.
        .task(id: phase) { if phase == .active { holds = await MossFolder.holds() } }
    }
}
