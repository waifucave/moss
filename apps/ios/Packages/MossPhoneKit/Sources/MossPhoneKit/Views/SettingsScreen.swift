import SwiftUI

/// Settings: every environment's settings from the one settings list, plus this phone's pairing, Screen, Unpair, and About rows.
public struct SettingsScreen: View {
    @Bindable var model: SettingsModel
    let appName: String
    let onUnpaired: () -> Void
    let onDone: () -> Void
    @Environment(\.nowMs) private var nowOverride
    @State private var helpEntry: SettingsEntry?

    public init(model: SettingsModel, appName: String, onUnpaired: @escaping () -> Void, onDone: @escaping () -> Void) {
        self.model = model
        self.appName = appName
        self.onUnpaired = onUnpaired
        self.onDone = onDone
    }

    private var nowMs: Int64 { nowOverride ?? Int64(Date().timeIntervalSince1970 * 1000) }

    public var body: some View {
        NavigationStack {
            Form {
                if model.olderMoss {
                    Section {
                        Text(model.olderMossLine)
                            .font(.subheadline)
                            .foregroundStyle(Theme.subtle)
                    }
                } else if !model.environments.isEmpty {
                    environmentSection
                    ForEach(model.sections) { section in
                        Section {
                            ForEach(section.entries) { entry in
                                SettingEntryRow(model: model, entry: entry, onHelp: { helpEntry = entry })
                            }
                        } header: { FormHeader(section.title) }
                    }
                }

                Section {
                    if let c = model.computer {
                        LabeledContent("Environment", value: c.name)
                        LabeledContent("This phone", value: c.deviceName)
                        LabeledContent("Status", value: model.lastSeenText(now: nowMs))
                    } else {
                        Text("Not paired").foregroundStyle(Theme.subtle)
                    }
                } header: { FormHeader("This phone") }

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
                    Button("Unpair \(model.computer?.name ?? "environment")", role: .destructive) { model.confirmingUnpair = true }
                        .disabled(model.computer == nil)
                } footer: { Text("This phone forgets the environment. To use \(appName) again, pair it once more. To cut off a lost phone, remove it in the environment's Settings; unpairing here only affects this phone.").foregroundStyle(Theme.subtle) }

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
            .confirmationDialog("Unpair from \(model.computer?.name ?? "this environment")?", isPresented: $model.confirmingUnpair, titleVisibility: .visible) {
                Button("Unpair", role: .destructive) { Task { await model.unpair(); onUnpaired() } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("You will have to scan the code on your environment again.") }
            .alert(
                helpEntry?.title ?? "",
                isPresented: Binding(get: { helpEntry != nil }, set: { if !$0 { helpEntry = nil } }),
                presenting: helpEntry
            ) { _ in
                Button("OK", role: .cancel) { helpEntry = nil }
            } message: { entry in
                Text(entry.help ?? "")
            }
            .alert(
                model.pendingConfirmation?.entry.title ?? "",
                isPresented: Binding(get: { model.pendingConfirmation != nil }, set: { if !$0 { model.cancelConfirmation() } }),
                presenting: model.pendingConfirmation
            ) { _ in
                Button("Cancel", role: .cancel) { model.cancelConfirmation() }
                Button("Confirm") { Task { await model.confirmPending() } }
            } message: { pending in
                Text("Change \(pending.entry.title) to \(pending.choice.title)?")
            }
            .task { await model.run() }
        }
        .tint(Theme.accent)
    }

    @ViewBuilder
    private var environmentSection: some View {
        Section {
            if model.environments.count > 1 {
                HStack(spacing: 8) {
                    Text("Environment")
                        .foregroundStyle(Color.primary)
                    Spacer(minLength: 8)
                    Menu {
                        ForEach(model.environments) { env in
                            Button {
                                model.selectedEnvironment = env.computer
                            } label: {
                                let label = env.online ? env.computer : "\(env.computer) (Offline)"
                                if env.computer == model.selectedList?.computer {
                                    Label(label, systemImage: "checkmark")
                                } else {
                                    Text(label)
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(model.selectedList?.computer ?? "")
                                .foregroundStyle(Theme.subtle)
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.caption2)
                                .foregroundStyle(Theme.subtle)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Environment")
                    .accessibilityValue(model.selectedList?.computer ?? "")
                }
            } else if let only = model.selectedList {
                LabeledContent("Environment", value: only.computer)
            }
            if let offline = model.offlineAsOfText(now: nowMs) {
                Text(offline)
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
            } else if let older = model.olderEnvironmentText() {
                Text(older)
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
            }
        }
    }
}

private struct SettingEntryRow: View {
    @Bindable var model: SettingsModel
    let entry: SettingsEntry
    let onHelp: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// Ephemeral local input for `secret` entries only: never stored in `SettingsModel`, cleared immediately on submit or disappear.
    @State private var secretInput = ""

    private var editable: Bool { model.canEdit(entry) }
    private var hereLine: String? { entry.change == .here ? entry.hereLine : nil }
    private var errorText: String? { model.error(for: entry) }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            switch entry.knownKind {
            case .toggle:
                rowLayout {
                    if editable {
                        Toggle(entry.title, isOn: Binding(
                            get: { if case .bool(let b) = entry.value { return b }; return false },
                            set: { v in Task { await model.setToggle(entry, to: v) } }
                        ))
                        .labelsHidden()
                        .tint(Theme.switchTint)
                    } else {
                        Text(entry.value?.displayText ?? "Off")
                            .foregroundStyle(Theme.subtle)
                    }
                }

            case .choice:
                if entry.choicesFrom != nil {
                    if editable {
                        NavigationLink {
                            SettingsChoicePickerScreen(model: model, entry: entry)
                        } label: {
                            rowLayout {
                                Text(model.displayTitle(forChoice: entry))
                                    .foregroundStyle(Theme.subtle)
                                    .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                            }
                        }
                    } else {
                        rowLayout {
                            Text(model.displayTitle(forChoice: entry))
                                .foregroundStyle(Theme.subtle)
                        }
                    }
                } else {
                    rowLayout {
                        if editable {
                            let options = model.choices(for: entry)
                            let current = model.displayTitle(forChoice: entry)
                            Menu {
                                ForEach(options) { choice in
                                    Button {
                                        Task { await model.choose(entry, value: choice.value, choice: choice) }
                                    } label: {
                                        if choice.value == entry.value {
                                            Label(choice.title, systemImage: "checkmark")
                                        } else {
                                            Text(choice.title)
                                        }
                                    }
                                }
                            } label: {
                                HStack(spacing: 4) {
                                    Text(current)
                                        .foregroundStyle(Theme.subtle)
                                        .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                                    Image(systemName: "chevron.up.chevron.down")
                                        .font(.caption2)
                                        .foregroundStyle(Theme.subtle)
                                        .accessibilityHidden(true)
                                }
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(entry.title)
                            .accessibilityValue(current)
                        } else {
                            Text(model.displayTitle(forChoice: entry))
                                .foregroundStyle(Theme.subtle)
                        }
                    }
                }

            case .number:
                let currentDraft = model.draft(for: entry)
                let storedText = entry.value?.editableText ?? ""
                let dirty = currentDraft != storedText
                rowLayout {
                    if editable {
                        HStack(spacing: 8) {
                            TextField(
                                entry.title,
                                text: Binding(get: { model.draft(for: entry) }, set: { model.setDraft($0, for: entry) }),
                                prompt: Text("Number").foregroundStyle(Theme.subtle)
                            )
                            .keyboardType(.numbersAndPunctuation)
                            .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                            .submitLabel(.done)
                            .onSubmit { Task { await model.setNumber(entry, text: model.draft(for: entry)) } }
                            if dirty {
                                Button("Save") { Task { await model.setNumber(entry, text: model.draft(for: entry)) } }
                                    .buttonStyle(.plain)
                                    .foregroundStyle(Color.primary)
                                    .frame(minWidth: 44, minHeight: 44)
                            }
                        }
                    } else {
                        Text(entry.value?.displayText ?? "—")
                            .foregroundStyle(Theme.subtle)
                    }
                }

            case .text:
                let currentDraft = model.draft(for: entry)
                let storedText = entry.value?.editableText ?? ""
                let dirty = currentDraft != storedText
                rowLayout {
                    if editable {
                        HStack(spacing: 8) {
                            TextField(
                                entry.title,
                                text: Binding(get: { model.draft(for: entry) }, set: { model.setDraft($0, for: entry) }),
                                prompt: Text("Value").foregroundStyle(Theme.subtle)
                            )
                            .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                            .submitLabel(.done)
                            .onSubmit { Task { await model.setText(entry, text: model.draft(for: entry)) } }
                            if dirty {
                                Button("Save") { Task { await model.setText(entry, text: model.draft(for: entry)) } }
                                    .buttonStyle(.plain)
                                    .foregroundStyle(Color.primary)
                                    .frame(minWidth: 44, minHeight: 44)
                            }
                        }
                    } else {
                        Text(entry.value?.displayText ?? "—")
                            .foregroundStyle(Theme.subtle)
                    }
                }

            case .secret:
                rowLayout {
                    Text(entry.set == true ? "Set" : "Not set")
                        .foregroundStyle(Theme.subtle)
                }
                if editable {
                    HStack(spacing: 8) {
                        SecureField(
                            entry.title,
                            text: $secretInput,
                            prompt: Text(entry.set == true ? "New key" : "Enter key").foregroundStyle(Theme.subtle)
                        )
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .onSubmit { submitSecret() }

                        if !secretInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            Button("Save") { submitSecret() }
                                .buttonStyle(.plain)
                                .foregroundStyle(Color.primary)
                                .frame(minWidth: 44, minHeight: 44)
                        } else if entry.set == true {
                            Button("Remove") {
                                secretInput = ""
                                Task { await model.setSecret(entry, value: nil) }
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(Theme.subtle)
                            .frame(minWidth: 44, minHeight: 44)
                        }
                    }
                    .onDisappear { secretInput = "" }
                }

            case .state:
                rowLayout {
                    Text(entry.value?.displayText ?? "—")
                        .foregroundStyle(Theme.subtle)
                        .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                }

            case nil:
                EmptyView()
            }

            if let hereLine {
                Text(hereLine)
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
            }
            if let errorText {
                Text(errorText)
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
                    .lineLimit(1)
            }
        }
    }

    private func submitSecret() {
        let value = secretInput
        secretInput = ""
        Task { await model.setSecret(entry, value: value) }
    }

    @ViewBuilder
    private func rowLayout<Control: View>(@ViewBuilder control: () -> Control) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 6) {
                titleBar
                control()
            }
        } else {
            HStack(alignment: .center, spacing: 8) {
                titleBar
                Spacer(minLength: 8)
                control()
            }
        }
    }

    private var titleBar: some View {
        HStack(spacing: 0) {
            Text(entry.title)
                .foregroundStyle(Color.primary)
                .fixedSize(horizontal: false, vertical: true)
            if entry.help != nil {
                Button(action: onHelp) {
                    Image(systemName: "questionmark.circle")
                        .font(.footnote)
                        .foregroundStyle(Theme.subtle)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("About \(entry.title)")
            }
        }
    }
}

/// Picker screen for a choice setting whose options come from `settings.choices` (`choicesFrom`), fetched when opened.
private struct SettingsChoicePickerScreen: View {
    @Bindable var model: SettingsModel
    let entry: SettingsEntry
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var currentEntry: SettingsEntry { model.entry(id: entry.id) ?? entry }

    private var filtered: [SettingChoice] {
        let all = model.choices(for: currentEntry)
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return all }
        return all.filter { $0.title.localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        List {
            if model.isLoadingChoices(for: currentEntry) && filtered.isEmpty {
                ProgressView()
                    .frame(maxWidth: .infinity)
            } else if let err = model.choicesError(for: currentEntry), filtered.isEmpty {
                Text(err)
                    .font(.footnote)
                    .foregroundStyle(Theme.subtle)
            } else {
                ForEach(filtered) { choice in
                    Button {
                        Task {
                            await model.choose(currentEntry, value: choice.value, choice: choice)
                            if model.pendingConfirmation == nil && model.error(for: currentEntry) == nil {
                                dismiss()
                            }
                        }
                    } label: {
                        HStack {
                            Text(choice.title)
                                .foregroundStyle(Color.primary)
                            Spacer()
                            if choice.value == currentEntry.value {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(Color.primary)
                                    .accessibilityHidden(true)
                            }
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(choice.value == currentEntry.value ? [.isSelected] : [])
                }
            }
            if let err = model.error(for: currentEntry) {
                Section {
                    Text(err)
                        .font(.footnote)
                        .foregroundStyle(Theme.subtle)
                        .lineLimit(1)
                }
            }
        }
        .navigationTitle(currentEntry.title)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Search")
        .task { await model.loadChoices(for: currentEntry) }
        .tint(Theme.accent)
    }
}
