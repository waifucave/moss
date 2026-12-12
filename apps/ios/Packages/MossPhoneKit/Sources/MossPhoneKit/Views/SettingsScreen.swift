import SwiftUI

/// Settings: the paired computer, Unpair behind a confirmation, and the app's version.
public struct SettingsScreen: View {
    @Bindable var model: SettingsModel
    let appName: String
    let onUnpaired: () -> Void
    let onDone: () -> Void
    @Environment(\.nowMs) private var nowOverride

    public init(model: SettingsModel, appName: String, onUnpaired: @escaping () -> Void, onDone: @escaping () -> Void) {
        self.model = model; self.appName = appName; self.onUnpaired = onUnpaired; self.onDone = onDone
    }

    public var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let c = model.computer {
                        LabeledContent("Name", value: c.name)
                        LabeledContent("This phone", value: c.deviceName)
                        LabeledContent("Status", value: model.lastSeenText(now: nowOverride ?? Int64(Date().timeIntervalSince1970 * 1000)))
                    } else {
                        Text("Not paired").foregroundStyle(Theme.subtle)
                    }
                } header: { FormHeader("Paired computer") }
                if let c = model.computer {
                    Section {
                        NavigationLink { ScreenDisplaysScreen(model: model.displaysModel(), computerName: c.name) } label: {
                            // Plain text like the other rows: the tinted icon of a Label failed the contrast audit (and clipped).
                            Text("Screen")
                        }
                        // Longer than 15 bytes on purpose: a shorter literal is stored inline in the x86_64 code, where its last
                        // eight bytes ("-screen") read as the launch argument the Release check looks for.
                        .accessibilityIdentifier("settings-screen-watch")
                    } footer: { Text("Watch and control \(c.name)'s screen from this phone.").foregroundStyle(Theme.subtle) }
                }
                Section {
                    Button("Unpair \(model.computer?.name ?? "computer")", role: .destructive) { model.confirmingUnpair = true }
                        .disabled(model.computer == nil)
                } footer: { Text("This phone forgets the computer. To use \(appName) again, pair it once more. To cut off a lost phone, remove it in the computer's Settings; unpairing here only affects this phone.").foregroundStyle(Theme.subtle) }
                Section {
                    LabeledContent("Version", value: model.version)
                } header: { FormHeader("About") }
            }
            // Room under the bar: the first section's header row sat inside the soft shadow of the bar's glass Done
            // button, and the contrast audit read its grey against that shadow (the header's element is the whole row).
            .contentMargins(.top, 20, for: .scrollContent)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: onDone) } }
            .confirmationDialog("Unpair from \(model.computer?.name ?? "this computer")?", isPresented: $model.confirmingUnpair, titleVisibility: .visible) {
                Button("Unpair", role: .destructive) { Task { await model.unpair(); onUnpaired() } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("You will have to scan the code on your computer again.") }
            .task { await model.load() }
        }
    }
}
