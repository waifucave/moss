import SwiftUI

/// MOSS Code's new session: the agent, its model and effort, and the folder.
public struct NewSessionScreen: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Bindable var model: NewSessionModel
    let onStarted: (String) -> Void
    let onCancel: () -> Void
    /// The form appears again when the Agent picker's page goes back; only its first appearance loads the screen afresh.
    @State private var opened = false

    public init(model: NewSessionModel, onStarted: @escaping (String) -> Void, onCancel: @escaping () -> Void) {
        self.model = model; self.onStarted = onStarted; self.onCancel = onCancel
    }

    public var body: some View {
        NavigationStack {
            PhoneList {
                if let note = model.note {
                    Section { Text(note).accessibilityIdentifier("start-note") }
                } else if model.loadFailed {
                    Section { UnreachableNotice(onRetry: { Task { await model.load() } }) }
                } else if model.loading {
                    Section { DaybreakConnecting(loading: phoneText("Loading agents"), compact: true, retry: { await model.load() }) }
                } else {
                    if model.creatingProject {
                        Section {
                            TextField("Project name", text: $model.projectName)
                                .accessibilityIdentifier("project-name")
                            LabeledContent("Environment", value: model.hostName)
                        } footer: {
                            if model.cleanName.utf16.count > 120 { Text("Use up to 120 characters.") }
                            else { Text("To use another paired environment, switch in Sessions first.") }
                        }
                    }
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
                                .modifier(SessionChoices())
                            }
                            if !model.efforts.isEmpty {
                                Picker("Effort", selection: $model.effort) {
                                    ForEach(model.efforts, id: \.self) { e in Text(e.capitalized).tag(Optional(e)) }
                                }
                                .modifier(SessionChoices())
                            }
                        }
                    } header: { FormHeader(model.creatingProject ? phoneText("Project lead") : phoneText("Agent")) }
                    Section {
                        ForEach(model.folders, id: \.self) { f in
                            Button {
                                model.pickedFolder = f; model.typedFolder = ""
                            } label: {
                                HStack {
                                    MossGlyph(.folder)
                                    if typeSize.isAccessibilitySize {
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
            .navigationTitle(model.creatingProject ? phoneText("New project") : phoneText("New session"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !typeSize.isAccessibilitySize {
                    ToolbarItem(placement: .cancellationAction) { cancel }
                    if model.note == nil {
                        ToolbarItem(placement: .confirmationAction) { start }
                    }
                }
            }
            // The navigation bar caps both labels. Keep the system's glass and give the
            // actions their own space when they no longer fit beside the title.
            .safeAreaInset(edge: .bottom) {
                if typeSize.isAccessibilitySize {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 16) { actions }.fixedSize()
                        VStack(spacing: 8) { actions }
                    }
                    .font(.body).buttonStyle(.glass).tint(.primary)
                    .padding(12).frame(maxWidth: .infinity).background(.background)
                }
            }
            .task {
                guard !opened else { return }
                opened = true
                await model.open()
            }
        }
    }

    private var cancel: some View {
        Button(model.note == nil ? phoneText("Cancel") : phoneText("Close")) { model.noted(); onCancel() }
            .disabled(model.creatingProject && model.starting)
    }

    private var start: some View {
        Button(model.creatingProject ? phoneText("Create") : phoneText("Start")) {
            Task { if let id = await model.start() { onStarted(id) } }
        }.disabled(!model.canStart)
    }

    @ViewBuilder private var actions: some View {
        cancel
        if model.note == nil { start.bold() }
    }

    private struct SessionChoices: ViewModifier {
        @Environment(\.dynamicTypeSize) private var typeSize
        func body(content: Content) -> some View {
            if typeSize.isAccessibilitySize { content.pickerStyle(.menu) }
            else { content.pickerStyle(.segmented) }
        }
    }
}
