import SwiftUI

enum CodeTab: CaseIterable { case home, canvas, environments }

/// A draft has no session ID. The shard's random seed stays local until a real session replaces it.
struct CodeHome: View {
    @Bindable var model: NewSessionModel
    let sessions: SessionsListModel
    let client: any EngineClient
    let host: PairedComputer
    let onOpen: (SessionRow, String) -> Void
    @State private var seed = UUID().uuidString
    @State private var environments: [CodeEnvironment] = []
    @State private var folderPicker = false
    @State private var confirm = false
    @FocusState private var focused: Bool
    var browsing = false

    private var names: [String] {
        Set([host.name] + environments.map(\.name) + sessions.sessions.map(\.computer)).sorted()
    }

    var body: some View {
        VStack(spacing: 10) {
            if !browsing {
                VStack(spacing: 10) {
                    FreshShard(seed: seed)
                    Text("What shall we work on?").font(.headline).foregroundStyle(Theme.subtle)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
                .onTapGesture { focused = false }
            }
            if model.loading { ProgressView() }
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
                } else {
                    choices
                }
            }
            HStack(spacing: 8) {
                TextField("Message", text: $model.firstMessage, axis: .vertical)
                    .focused($focused)
                    .lineLimit(1...(focused ? 5 : 1))
                    .multilineTextAlignment(focused || !model.firstMessage.isEmpty ? .leading : .center)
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
            .padding(.horizontal, model.firstMessage.isEmpty ? 16 : 8)
            .frame(minHeight: ComposerView.restingHeight)
            .modifier(ComposerChrome(horizontal: ComposerMetrics.side, bottom: ComposerMetrics.lift,
                                     radius: focused ? 24 : ComposerMetrics.restingRadius))
            .simultaneousGesture(DragGesture().onEnded { if $0.translation.height > 36 { focused = false } })
        }
        .disabled(model.starting || model.opening)
        .task {
            if model.backends.isEmpty { await model.load() }
            environments = (try? await client.environmentStates()) ?? []
        }
        .sheet(isPresented: $folderPicker) { folders }
        .sheet(isPresented: $confirm) {
            AutomaticConfirmation(onConfirm: { model.permission = .automatic; confirm = false }, onCancel: { confirm = false })
        }
    }

    private func chip(_ title: String, _ symbol: String) -> some View {
        Label(title, systemImage: symbol).font(.subheadline)
            .fixedSize().padding(.horizontal, 12).frame(height: 36)
            .background(Color.primary.opacity(0.08), in: Capsule())
    }

    private var choices: some View {
        ScrollView(.horizontal) {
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
                } label: { chip(model.permission?.title ?? "Level", model.permission?.symbol ?? "shield") }
            }
            .padding(.horizontal, ComposerMetrics.side)
        }
        .scrollIndicators(.hidden)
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

private struct FreshShard: View {
    let seed: String
    var body: some View {
        Canvas { context, bounds in
            guard let cut = ShardLibrary.shared.cut(seed, stillSize: bounds.width) else { return }
            context.scaleBy(x: bounds.width / 1000, y: bounds.height / 1000)
            context.fill(cut.back, with: .color(cut.seam))
            for piece in cut.pieces { context.fill(piece, with: .color(.primary)) }
        }
        .frame(width: 64, height: 64)
        .accessibilityHidden(true)
    }
}
