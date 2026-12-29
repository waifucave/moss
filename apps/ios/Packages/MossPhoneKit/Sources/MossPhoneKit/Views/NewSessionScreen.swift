import SwiftUI

/// MOSS Code's new session: the agent, its model and effort, and the folder.
public struct NewSessionScreen: View {
    @Bindable var model: NewSessionModel
    let onStarted: (String) -> Void
    let onCancel: () -> Void
    /// The form appears again when the Agent picker's page goes back; only its first appearance loads the screen afresh.
    @State private var opened = false
    @State private var environments: [String] = []
    @State private var browsing = false
    @Environment(\.dynamicTypeSize) private var letters

    public init(model: NewSessionModel, onStarted: @escaping (String) -> Void, onCancel: @escaping () -> Void) {
        self.model = model; self.onStarted = onStarted; self.onCancel = onCancel
    }

    public var body: some View {
        NavigationStack {
            PhoneList {
                if model.creatingProject, model.note == nil {
                    Section {
                        TextField("Project name", text: $model.projectName)
                            .accessibilityIdentifier("project-name")
                        Picker("Environment", selection: Binding(get: { model.environment ?? model.hostName }, set: { name in
                            Task { await model.move(to: name) }
                        })) {
                            ForEach(Set(environments + [model.hostName]).sorted(), id: \.self) { Text(verbatim: $0).tag($0) }
                        }
                    } footer: {
                        if model.cleanName.utf16.count > 120 { Text("Use up to 120 characters.") }
                    }.disabled(model.starting || model.loading)
                }
                if let note = model.note {
                    Section { Text(note).accessibilityIdentifier("start-note") }
                } else if model.loadFailed {
                    Section { UnreachableNotice(onRetry: { Task { await model.load() } }) }
                } else if model.loading {
                    Section { DaybreakConnecting(loading: phoneText("Loading agents"), compact: true, retry: { await model.load() }) }
                } else {
                    Section {
                        Picker(model.creatingProject ? phoneText("Main agent") : phoneText("Agent"), selection: $model.backend) {
                            ForEach(model.backends) { b in
                                Label { Text(b.name) } icon: { AgentMarkView(backend: b.id, size: 22) }.tag(b.id)
                            }
                        }
                        .pickerStyle(.navigationLink)
                        if model.creatingProject {
                            Text(model.backends.isEmpty ? phoneText("No project leads available. Check the agents and MOSS version on this environment.") : model.leadHint)
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        if let o = model.options, !o.known {
                            Text("This agent shows its models once the session starts.").font(.footnote).foregroundStyle(.secondary)
                        }
                        if !model.modelChoices.isEmpty {
                            let groups = model.modelGroups
                            let group = ModelGroup.group(of: model.model, in: groups)
                            Picker("Model", selection: Binding(get: { group.map { Optional($0.base.id) } ?? model.model }, set: { model.model = $0 })) {
                                ForEach(groups) { g in Text(g.row).tag(Optional(g.base.id)) }
                            }
                            if let g = group, g.hasModes {
                                Picker("Speed", selection: $model.model) {
                                    ForEach(g.speeds) { sp in Text(sp.label).tag(Optional(sp.choice.id)) }
                                }
                                .modifier(SessionChoiceStyle(large: letters.isAccessibilitySize))
                            }
                            if !model.efforts.isEmpty {
                                Picker("Effort", selection: $model.effort) {
                                    ForEach(model.efforts, id: \.self) { e in Text(e.capitalized).tag(Optional(e)) }
                                }
                                .modifier(SessionChoiceStyle(large: letters.isAccessibilitySize))
                            }
                        }
                    } header: { FormHeader(model.creatingProject ? phoneText("Project lead") : phoneText("Agent")) }
                    Section {
                        if model.creatingProject {
                            Button("Browse folders") { browsing = true }
                        }
                        ForEach(model.folders, id: \.self) { f in
                            Button {
                                model.pickedFolder = f; model.typedFolder = ""
                            } label: {
                                HStack {
                                    MossGlyph(.folder)
                                    if letters.isAccessibilitySize {
                                        Text(f).foregroundStyle(.primary).fixedSize(horizontal: false, vertical: true)
                                    } else {
                                        Text(f).foregroundStyle(.primary).fadesWhenLong()
                                    }
                                    Spacer()
                                    if model.typedFolder.isEmpty, model.pickedFolder == f { MossGlyph(.check, size: 18).foregroundStyle(.primary) }
                                }
                            }
                            .accessibilityAddTraits(model.typedFolder.isEmpty && model.pickedFolder == f ? [.isSelected] : [])
                        }
                        // The prompt in the readable grey (the system's placeholder grey is fainter).
                        TextField("Another folder: type or paste a path", text: $model.typedFolder,
                                  prompt: Text("Folder path").foregroundStyle(Theme.subtle), axis: .vertical)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .font(.system(.body, design: .monospaced))
                    } header: { FormHeader(phoneText("Folder")) } footer: { Text(model.creatingProject ? phoneText("Choose a recent folder or enter a path relative to your home folder.") : phoneText("Folders of your existing sessions come first. A path is the folder's place on your environment.")).foregroundStyle(Theme.subtle) }
                    if let e = model.errorText { Section { Label(phoneText(e), moss: .alert).foregroundStyle(.secondary) } }
                }
            }
            // Room under the bar, as in Settings: the first section's header row sat inside the soft shadow of the bar's
            // glass Start button, and the contrast audit read its grey against that shadow.
            .contentMargins(.top, 20, for: .scrollContent)
            .task {
                if model.creatingProject { environments = await EnvironmentScreenModel.names(model.client) }
            }
            .sheet(isPresented: $browsing) {
                NavigationStack {
                    ScrollView {
                        StartLocationLinks(model: model, client: model.client) { browsing = false }
                            .padding().frame(maxWidth: .infinity, alignment: .leading)
                    }
                        .navigationTitle("Folder")
                        .toolbar { Button("Cancel") { browsing = false } }
                }.tint(.primary)
            }
            .navigationTitle(model.creatingProject ? phoneText("New project") : phoneText("New session"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { model.noted(); onCancel() } label: {
                        MossGlyph(.close, size: 22)
                    }
                    .accessibilityLabel(model.note == nil ? phoneText("Cancel") : phoneText("Close"))
                    .disabled(model.creatingProject && model.starting)
                }
                if model.note == nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button {
                            Task { if let id = await model.start() { onStarted(id) } }
                        } label: {
                            startLabel(model.creatingProject ? phoneText("Create") : phoneText("Start"))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(model.creatingProject ? phoneText("Create") : phoneText("Start"))
                        .disabled(!model.canStart)
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            }
            .task {
                guard !opened else { return }
                opened = true
                await model.open()
            }
        }
    }

    /// The leading slot is only a circle on compact bars. Use the same named
    /// close glyph as Settings there, and a check for Start at large sizes.
    private func startLabel(_ title: String) -> some View {
        Group {
            if letters.isAccessibilitySize {
                MossGlyph(.check, size: 22).dynamicTypeSize(...ComposerMetrics.iconCap)
            } else {
                Text(verbatim: title).font(.body.weight(.semibold)).fixedSize().padding(.horizontal, 14)
            }
        }
        .foregroundStyle(Color.primary)
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(.capsule)
        .glassEffect(.regular.interactive(), in: .capsule)
    }
}

private struct SessionChoiceStyle: ViewModifier {
    let large: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if large { content.pickerStyle(.navigationLink) }
        else { content.pickerStyle(.segmented) }
    }
}
