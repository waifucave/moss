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
    var browsing = false
    var compact = false

    private var names: [String] {
        Set([host.name] + environments.map(\.name) + sessions.sessions.map(\.computer)).sorted()
    }

    var body: some View {
        Group {
            if !browsing && (model.loading || model.loadFailed) {
                DaybreakConnecting(loading: "Opening Home", failed: model.loadFailed, retry: { await model.load() })
            } else if browsing {
                composer
            } else {
                VStack(spacing: 0) {
                    ScrollView {
                        VStack(spacing: 10) {
                            SessionShard(working: focused && !model.firstMessage.isEmpty, size: BotTopBar.faceSize)
                            Text("What shall we work on?").font(.headline).foregroundStyle(Theme.subtle)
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
        .sheet(isPresented: $folderPicker) { folders }
        .sheet(isPresented: $confirm) {
            AutomaticConfirmation(onConfirm: { model.permission = .automatic; confirm = false }, onCancel: { confirm = false })
        }
    }

    private var composer: some View {
        VStack(spacing: 10) {
            if model.loading { Text("Opening Home").foregroundStyle(Theme.subtle) }
            else if model.loadFailed { UnreachableNotice(onRetry: { Task { await model.load() } }) }
            else {
                if let error = model.errorText { Text(error).font(.footnote).foregroundStyle(Theme.subtle) }
                if let id = model.pendingID {
                    Button("Open created session") { Task { await finish(id) } }
                    if model.errorText != nil {
                        Button("Open without sending") {
                            guard let row = sessions.sessions.first(where: { $0.id == id }) else { return }
                            model.pendingID = nil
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
                        Image(systemName: "plus").font(.title3).frame(width: 44, height: 44)
                    }.accessibilityLabel("Choose a folder")
                }
                let hint = compact ? "Work on " + (model.environment ?? host.name) : "Message"
                // As in the chat composer, keep the hint out of the native
                // field so it has no separate material inside the glass.
                ZStack(alignment: focused ? .leading : .center) {
                    if model.firstMessage.isEmpty {
                        Text(hint).foregroundStyle(Theme.subtle)
                            .fadesWhenLong(wrapLines: 1)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                    TextField("", text: $model.firstMessage, axis: .vertical)
                        .textFieldStyle(.plain)
                        .focused($focused)
                        .lineLimit(1...(focused ? 5 : 1))
                        .accessibilityLabel(hint)
                }
                if compact && model.firstMessage.isEmpty {
                    Image(systemName: "mic").font(.title3).frame(width: 44, height: 44).accessibilityHidden(true)
                }
                if !model.firstMessage.isEmpty {
                    Button {
                        Task {
                            guard let id = await model.start() else { return }
                            model.pendingID = id
                            await finish(id)
                        }
                    } label: {
                        Image(systemName: "arrow.up.circle.fill").font(.largeTitle).frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Start and send")
                    .disabled(!model.canStart || model.pendingID != nil || model.firstMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(.horizontal, compact ? 1 : (model.firstMessage.isEmpty ? 16 : 8))
            .frame(minHeight: compact || !browsing ? 46 : ComposerView.restingHeight)
            .background {
                if compact {
                    // A dense material inside the pill keeps refracted text out
                    // while the system scroll edge remains visible around it.
                    Capsule().fill(.thickMaterial)
                }
            }
            // Sample the background only. Including the editable surface in
            // the glass produced a rule under Message that widened on touch.
            .background {
                Color.clear.modifier(ComposerChrome(horizontal: 0, bottom: 0,
                                                    radius: focused ? 24 : ComposerMetrics.restingRadius))
            }
            .padding(.horizontal, compact || !browsing ? ComposerMetrics.chatSide : ComposerMetrics.side)
            .padding(.bottom, browsing ? ComposerMetrics.lift : ComposerMetrics.tabGap)
            .simultaneousGesture(DragGesture().onEnded { if $0.translation.height > 36 { focused = false } })
        }
    }

    private func chip(_ title: String, _ symbol: String) -> some View {
        HStack(spacing: 5) {
            Image(systemName: symbol)
            Text(title).fadesWhenLong(wrapLines: 1, alwaysFade: true)
        }
            .font(.subheadline)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .padding(.horizontal, 10).frame(height: 36)
            .background(Color.primary.opacity(0.08), in: Capsule())
    }

    private var choices: some View {
        HStack(spacing: 6) {
                Button { focused = false; folderPicker = true } label: {
                    chip(model.folder.split(separator: "/").last.map(String.init) ?? "Folder", "folder")
                }.accessibilityLabel("Folder, " + model.folder)
                Menu {
                    ForEach(model.backends) { item in Button(item.name) { model.backend = item.id } }
                } label: { chip(model.backends.first { $0.id == model.backend }?.name ?? "Agent", "cpu") }
                Menu {
                    ForEach(names, id: \.self) { name in Button(name) { model.environment = name } }
                } label: { chip(model.environment ?? host.name, "desktopcomputer") }
                Menu {
                    Button("Use computer settings") { model.permission = nil }
                    ForEach(PermissionLevel.allCases) { level in
                        Button(level.title) {
                            if level.needsConfirmation { confirm = true } else { model.permission = level }
                        }
                    }
                } label: {
                    Image(systemName: model.permission?.symbol ?? "shield")
                        .frame(width: 40, height: 36).background(Color.primary.opacity(0.08), in: Capsule())
                }
                .accessibilityLabel(model.permission?.title ?? "Approval level")
            }
        .padding(.horizontal, ComposerMetrics.side)
        .buttonStyle(.plain)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var folders: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    TextField("Folder path", text: $model.typedFolder)
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                        .padding(14).background(Theme.botBubble, in: .rect(cornerRadius: 18))
                    ForEach(model.folders, id: \.self) { path in
                        Button {
                            model.pickedFolder = path
                            model.typedFolder = ""
                            folderPicker = false
                        } label: { Label(path, systemImage: "folder").fadesWhenLong(wrapLines: 2) }
                    }
                }.padding(22)
            }
            .navigationTitle("Folder").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { folderPicker = false } }
        }
        .presentationDetents([.medium, .large])
        .tint(.primary)
    }

    private func finish(_ id: String) async {
        guard !model.opening else { return }
        model.opening = true
        defer { model.opening = false }
        await sessions.load()
        guard await client.pairedComputer?.id == host.id else { return }
        guard !Task.isCancelled, let row = sessions.sessions.first(where: { $0.id == id }) else { return }
        if let choice = model.permission {
            do {
                let result = try await client.setSessionLevel(session: id, level: choice.level, confirmed: choice.needsConfirmation)
                guard !result.appliesWhenTurnEnds else { model.levelFailed(); return }
            } catch { model.levelFailed(); return }
        }
        guard !Task.isCancelled, await client.pairedComputer?.id == host.id else { return }
        onOpen(row, model.firstMessage)
        model.firstMessage = ""
        model.pendingID = nil
        model.permission = nil
    }
}
