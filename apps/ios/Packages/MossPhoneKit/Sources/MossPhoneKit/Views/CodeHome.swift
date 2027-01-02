import SwiftUI

enum CodeTab: CaseIterable { case home, canvas, environments }

/// The same shard wakes when the person begins a message.
struct CodeHome: View {
    @Bindable var model: NewSessionModel
    let sessions: SessionsListModel
    let client: any EngineClient
    let host: PairedComputer
    let onOpen: (SessionRow, String) -> Void
    @State private var environments: [CodeEnvironment] = []
    @State private var folderPicker = false
    @State private var confirm = false
    @FocusState private var focused: Bool
    @State private var dictation: Dictation?
    /// The box holds spoken words: it grows with them, so they can be read with the keyboard down, until it is empty again.
    @State private var spoken = false
    var browsing = false
    var compact = false
    /// The hour a chat's greeting is for; none: now.
    var hour: Int?

    private var listens: Bool { dictation?.isOn == true }
    /// The box shows more than its one resting line.
    private var roomy: Bool { focused || spoken }

    /// Nothing was read yet. A later reading (another agent or environment) leaves the box, its words and the keyboard where they are.
    private var unread: Bool { model.backends.isEmpty && (model.loading || model.loadFailed) }

    private var names: [String] {
        Set([host.name] + environments.map(\.name) + sessions.sessions.map(\.computer)).sorted()
    }

    var body: some View {
        Group {
            if !browsing && unread {
                DaybreakConnecting(loading: phoneText("Opening Home"), failed: model.loadFailed, retry: { await model.load() })
            } else if browsing {
                composer
            } else {
                VStack(spacing: 0) {
                    ScrollView {
                        VStack(spacing: 10) {
                            SessionShard(working: focused && !model.firstMessage.isEmpty, size: BotTopBar.faceSize)
                            Text(model.chat ? Self.greeting(hour ?? Calendar.current.component(.hour, from: .now)) : phoneText("What shall we work on?")).font(.headline).foregroundStyle(Theme.subtle)
                        }
                        .frame(maxWidth: .infinity)
                        .containerRelativeFrame(.vertical)
                        .contentShape(Rectangle())
                        .onTapGesture { focused = false }
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .safeAreaBar(edge: .bottom, spacing: 0) { Color.clear.frame(height: 8) }
                    .scrollEdgeEffectStyle(.soft, for: .bottom)
                    PhoneBar { composer }
                }
                .ignoresSafeArea(.container, edges: .bottom)
            }
        }
        .disabled(model.starting || model.opening)
        .task {
            if model.backends.isEmpty { await model.load() }
            if !compact { environments = (try? await client.environmentStates()) ?? [] }
        }
        // Asked for from outside ("New session"): the words are in the box, and the keyboard comes up in it.
        .task(id: PhoneDoors.shared.writeIn) {
            guard !browsing, PhoneDoors.shared.writeIn == PhoneDoors.start else { return }
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            focused = true
            PhoneDoors.shared.writeIn = nil
        }
        .onChange(of: sessions.connection) { _, now in
            if now == .connected, model.loadFailed { Task { await model.load() } }
        }
        .modifier(Dictates(dictation: $dictation, text: model.firstMessage, covered: folderPicker || confirm))
        .onChange(of: model.firstMessage.isEmpty && !listens) { _, empty in if empty { spoken = false } }
        .sheet(isPresented: $folderPicker) { folders }
        .sheet(isPresented: $confirm) {
            AutomaticConfirmation(chat: model.chat, onConfirm: { model.permission = .automatic; confirm = false }, onCancel: { confirm = false })
        }
    }

    private var composer: some View {
        VStack(spacing: 10) {
            if model.loading && model.backends.isEmpty { Text("Opening Home").foregroundStyle(Theme.subtle) }
            else if model.loadFailed {
                if !compact { UnreachableNotice(onRetry: { Task { await model.load() } }) }
                // Under a list that says it can't reach the environment nothing is said twice; only when the list is fine.
                else if sessions.connection == .connected {
                    Button("Couldn’t load the agents. Try again.") { Task { await model.load() } }
                        .font(.footnote).foregroundStyle(Theme.subtle).frame(minHeight: 44)
                }
            }
            else {
                if let error = model.errorText { Text(phoneText(error)).font(.footnote).foregroundStyle(Theme.subtle) }
                if let note = model.note { Text(phoneText(note)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).accessibilityIdentifier("start-note") }
                if let id = model.pendingID, model.note != nil, !sessions.sessions.contains(where: { $0.id == id }) {
                    Button("OK") { model.noted() }.frame(minHeight: 44)
                } else if let id = model.pendingID {
                    Button("Open created session") { Task { await finish(id, asked: true) } }
                    // Without its row there is nothing to open either way.
                    if model.errorText != nil, sessions.sessions.contains(where: { $0.id == id }) {
                        Button("Open without sending") {
                            guard let row = sessions.sessions.first(where: { $0.id == id }) else { return }
                            model.noted()
                            model.permission = nil
                            onOpen(row, "")
                        }
                    }
                } else if !compact || focused || !model.firstMessage.isEmpty {
                    choices
                }
            }
            HStack(spacing: 8) {
                if compact {
                    Button { folderPicker = true } label: {
                        MossGlyph(.plus, size: 23).frame(width: 44, height: 44).contentShape(.rect)
                    }.accessibilityLabel("Choose a folder")
                }
                let hint = DictationButton.hint(dictation, else: model.chat ? phoneText("Ask or tell me anything") : compact ? phoneText("Work on {0}", model.environment ?? host.name) : phoneText("Message"))
                TextField("", text: $model.firstMessage, prompt: roomy ? Text(hint).foregroundStyle(Theme.subtle) : nil, axis: .vertical)
                    .focused($focused)
                    .lineLimit(1...(roomy ? 5 : 1))
                    .multilineTextAlignment(focused || !model.firstMessage.isEmpty ? .leading : .center)
                    .accessibilityLabel(hint)
                    .overlay {
                        if !roomy && model.firstMessage.isEmpty {
                            Text(verbatim: hint).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                    }
                if listens || model.firstMessage.isEmpty || roomy {
                    DictationButton(dictation: dictation, slot: 44) {
                        spoken = true
                        dictation?.start(text: model.firstMessage, cursor: focused ? FieldCursor.range : nil) { text, cursor in
                            model.firstMessage = text
                            if focused { FieldCursor.move(to: cursor, in: text) }
                        }
                    }
                }
                if !model.firstMessage.isEmpty {
                    Button {
                        focused = false
                        dictation?.letGo()
                        dictation?.end()
                        Task {
                            guard let id = await model.start() else { return }
                            model.pendingID = id
                            await finish(id)
                        }
                    } label: {
                        CodeSendGlyph()
                    }
                    .accessibilityLabel("Start and send")
                    .disabled(!model.canStart || model.pendingID != nil || model.firstMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            // The microphone's slot at the end, and as much at the start, so the resting hint stays in the middle.
            .padding(.leading, compact ? 1 : (model.firstMessage.isEmpty && !focused ? 53 : 16))
            .padding(.trailing, 1)
            .padding(.vertical, spoken && !focused ? 6 : 0)
            .frame(minHeight: compact || !browsing ? 46 : ComposerView.restingHeight)
            .background {
                if compact {
                    // A dense material inside the pill keeps refracted text out
                    // while the system scroll edge remains visible around it.
                    RoundedRectangle(cornerRadius: roomy ? ComposerMetrics.spokenRadius : ComposerMetrics.restingRadius, style: .continuous).fill(.thickMaterial)
                }
            }
            .modifier(ComposerChrome(horizontal: compact || !browsing ? ComposerMetrics.chatSide : ComposerMetrics.side,
                                     bottom: browsing && focused ? ComposerMetrics.lift : ComposerMetrics.tabGap,
                                     radius: focused ? 24 : spoken ? ComposerMetrics.spokenRadius : ComposerMetrics.restingRadius))
            .simultaneousGesture(DragGesture().onEnded { if $0.translation.height > 36 { focused = false } })
        }
    }

    private func chip(_ title: String, _ symbol: MossIcon) -> some View {
        HStack(spacing: 5) {
            MossGlyph(symbol, size: 16, relativeTo: .footnote)
            Text(title).fadesWhenLong(wrapLines: 1, alwaysFade: true)
        }
            .font(.subheadline)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .padding(.horizontal, 10).frame(height: 36)
            .background(Color.primary.opacity(0.08), in: Capsule())
    }

    /// A chat's greeting, by the hour (the desktop's words).
    static func greeting(_ hour: Int) -> String {
        if hour < 5 || hour >= 23 { return phoneText("Still awake?") }
        return hour < 12 ? phoneText("Good morning") : hour < 18 ? phoneText("Good afternoon") : phoneText("Good evening")
    }

    private var environmentMenu: some View {
        Menu {
            ForEach(names, id: \.self) { name in Button(name) { Task { await model.move(to: name == host.name ? nil : name) } } }
        } label: { chip(model.environment ?? host.name, .monitor) }
    }

    private var choices: some View {
        HStack(spacing: 6) {
            if model.chat {
                Button { focused = false; folderPicker = true } label: { chip(phoneText("Chat"), .chat) }
                    .accessibilityLabel("Chat").accessibilityHint("Choose a folder instead").accessibilityIdentifier("start-in")
                if !model.modelChoices.isEmpty {
                    Menu {
                        Picker("Model", selection: $model.model) { ForEach(model.modelGroups) { g in Text(g.row).tag(Optional(g.base.id)) } }
                        if !model.efforts.isEmpty {
                            Picker("Effort", selection: $model.effort) { ForEach(model.efforts, id: \.self) { Text($0.capitalized).tag(Optional($0)) } }.pickerStyle(.menu)
                        }
                    } label: { chip([model.modelChoices.first { $0.id == model.model }?.name, model.effort?.capitalized].compactMap { $0 }.joined(separator: " "), .chip) }
                }
                // Which environment it is on is a choice only where there is more than one.
                if names.count > 1 { environmentMenu }
                Spacer(minLength: 0)
            } else {
                Button { focused = false; folderPicker = true } label: {
                    chip(model.folder.split(separator: "/").last.map(String.init) ?? phoneText("Folder"), model.worktree ? .branch : .folder)
                }.accessibilityLabel(phoneText("Folder, ") + model.folder).accessibilityIdentifier("start-folder")
                Menu {
                    ForEach(model.backends) { item in Button(item.name) { model.backend = item.id } }
                    if !model.modelChoices.isEmpty {
                        Picker("Model", selection: $model.model) {
                            ForEach(model.modelChoices, id: \.id) { item in Text(item.name).tag(Optional(item.id)) }
                        }.pickerStyle(.menu)
                    }
                    if !model.efforts.isEmpty {
                        Picker("Effort", selection: $model.effort) {
                            ForEach(model.efforts, id: \.self) { Text($0.capitalized).tag(Optional($0)) }
                        }.pickerStyle(.menu)
                    }
                } label: { chip(model.backends.first { $0.id == model.backend }?.name ?? phoneText("Agent"), .chip) }
                environmentMenu
            }
                Menu {
                    Button("Use environment settings") { model.permission = nil }
                    ForEach(PermissionLevel.choices(chat: model.chat, current: model.permission)) { level in
                        Button(level.title(chat: model.chat)) {
                            if level.needsConfirmation { confirm = true } else { model.permission = level }
                        }
                    }
                } label: {
                    MossGlyph(model.permission?.symbol ?? .shieldPlain)
                        .frame(width: 40, height: 36).background(Color.primary.opacity(0.08), in: Capsule())
                }
                .accessibilityLabel(model.permission?.title(chat: model.chat) ?? phoneText("Permission mode"))
            }
        .padding(.horizontal, ComposerMetrics.side)
        .buttonStyle(.plain)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var folders: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if model.canChat {
                        Button { model.begin(chat: true); folderPicker = false } label: {
                            HStack(spacing: 12) {
                                MossGlyph(.chat)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Chat")
                                    Text("Sees only what you send it").font(.subheadline).foregroundStyle(Theme.subtle)
                                }
                                Spacer(minLength: 0)
                                if model.chat { MossGlyph(.check, size: 18) }
                            }.frame(minHeight: 44).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .combine).accessibilityAddTraits(model.chat ? .isSelected : []).accessibilityIdentifier("start-chat")
                        Text("Folders").font(.headline).accessibilityAddTraits(.isHeader)
                    }
                    TextField("Folder path", text: $model.typedFolder)
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                        .padding(14).background(Theme.botBubble, in: .rect(cornerRadius: 18))
                    if !(client is DemoEngineClient) { StartLocationLinks(model: model, client: client) { folderPicker = false } }
                    ForEach(model.folders, id: \.self) { path in
                        Button {
                            model.begin(chat: false)
                            model.pickedFolder = path
                            model.typedFolder = ""
                            folderPicker = false
                        } label: { Label(path, moss: .folder).fadesWhenLong(wrapLines: 2) }
                    }
                }.padding(22)
            }
            .onChange(of: model.typedFolder) { _, path in if !path.isEmpty { model.begin(chat: false) } }
            .navigationTitle(model.canChat ? phoneText("Chat or folder") : phoneText("Folder")).navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { folderPicker = false } }
        }
        .presentationDetents([.medium, .large])
        .tint(.primary)
    }

    private func finish(_ id: String, asked: Bool = false) async {
        guard !model.opening else { return }
        model.opening = true
        defer { model.opening = false }
        await sessions.load()
        guard await client.pairedComputer?.id == host.id else { return }
        guard !Task.isCancelled else { return }
        guard let row = model.listed(id, in: sessions, asked: asked) else { return }
        if let choice = model.permission {
            do {
                let result = try await client.setSessionLevel(session: id, level: choice.level, confirmed: choice.needsConfirmation)
                guard !result.appliesWhenTurnEnds else { model.levelFailed(); return }
            } catch { model.levelFailed(error); return }
        }
        guard !Task.isCancelled, await client.pairedComputer?.id == host.id else { return }
        onOpen(row, model.firstMessage)
        model.firstMessage = ""
        model.noted()
        model.permission = nil
    }
}
