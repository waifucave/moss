import SwiftUI

extension SessionsListModel {
    var availableLabels: [String] {
        Set(rows.compactMap(\.label).filter { !$0.isEmpty }).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }
}

struct SessionOrganization: View {
    let row: SessionRow
    let labels: [String]
    @Binding var label: String
    let edit: (SessionEdit) -> Void
    let markUnread: () -> Void
    var body: some View {
        Section("In the session list") {
            if !labels.isEmpty {
                DisclosureGroup("Labels") {
                    ForEach(labels, id: \.self) { name in
                        Button { label = name } label: { Text(verbatim: Sealed.visible(name)) }
                    }
                }
            }
            TextField("Label", text: $label).autocorrectionDisabled().accessibilityIdentifier("session-label")
            let name = label.trimmingCharacters(in: .whitespacesAndNewlines)
            if name != (row.label ?? "") {
                Button(name.isEmpty ? phoneText("Remove label") : phoneText("Save label")) { edit(.label(name.isEmpty ? nil : name)) }
                    .disabled(name.utf16.count > 40)
            }
            Picker("Transcript", selection: Binding(get: { row.transcript ?? (row.chat ? "short" : "standard") }, set: { edit(.transcript($0)) })) {
                Text("Short").tag("short")
                if !row.chat { Text("Standard").tag("standard") }
                Text("Every step").tag("all")
            }
            Button("Mark unread", action: markUnread)
        }
    }
}

struct WorkSettings: View {
    let board: WorkBoard
    let controls: SessionControls
    @Environment(SessionsListModel.self) private var sessions
    @State private var label = ""
    @State private var path = ""
    @State private var usage: CodeContext?
    @State private var working = false
    /// Why something wasn't done, and by what it stands: the form is longer than the screen, and its top isn't where the person is.
    private enum Spot { case top, many, style, folder, context }
    @State private var problem: (spot: Spot, words: String)?
    @ViewBuilder private func said(_ spot: Spot) -> some View {
        if let problem, problem.spot == spot { Text(verbatim: problem.words).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
    }
    private var row: SessionRow { sessions.rows.first { $0.id == board.id } ?? controls.row }
    private var box: MessageBox? { board.conversation?.box }

    var body: some View {
        Form {
            said(.top)
            if !board.features.isEmpty {
                SessionOrganization(row: row, labels: sessions.availableLabels, label: $label, edit: edit) {
                    run {
                        try await sessions.organize(board.id, .unread)
                        board.showing = nil
                        controls.open()
                    }
                }
            }
            if let choices = box?.work { agent(choices) }
            if usage?.used != nil || box?.used != nil || box?.compacts == true || box?.work?.compactAt != nil { context }
        }
        .navigationTitle("Session controls").navigationBarTitleDisplayMode(.inline)
        .disabled(working)
        .task {
            label = row.label ?? ""
            usage = try? await board.client.context(board.id)
        }
    }

    @ViewBuilder private func agent(_ choices: WorkControls) -> some View {
        if let many = choices.manyAgents {
            Section {
                Toggle("Many agents", isOn: Binding(get: { many.on }, set: { change(.many($0)) })).tint(Theme.switchTint)
                said(.many)
            } footer: {
                Text(many.helpers == true ? phoneText("This environment uses ordinary helpers.") : phoneText("Up to {0} agents can work at once.", many.atOnce))
            }
        }
        if let style = choices.style {
            Section {
                Picker("Output style", selection: Binding(get: { style.now }, set: { change(.style($0)) })) {
                    Text("Default").tag("default")
                    ForEach(style.list.filter { $0.name != "default" }, id: \.name) { option in
                        Text(Sealed.visible(option.name)).tag(option.name)
                    }
                }
                said(.style)
            }
        }
        if choices.changesFolder == true {
            Section("Working folder") {
                if let root = row.root { Text(verbatim: root).font(.footnote).foregroundStyle(Theme.subtle).textSelection(.enabled) }
                TextField("Folder path", text: $path).autocorrectionDisabled().textInputAutocapitalization(.never)
                Button("Change folder") {
                    let clean = path.trimmingCharacters(in: .whitespacesAndNewlines)
                    change(.folder(NewSessionModel.path(clean, on: row.computer)))
                }.disabled(row.motion == .running || path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                said(.folder)
            }
        }
    }

    private var context: some View {
        Section("Context") {
            if let used = usage?.used ?? box?.used {
                ProgressView(value: used) { Text(used, format: .percent.precision(.fractionLength(0))) }
                if let tokens = usage?.tokens, let window = usage?.window {
                    Text(phoneText("{0} of {1} tokens", tokens, window)).font(.footnote.monospacedDigit())
                }
            }
            if let fill = usage?.fill { ContextParts(fill: fill) }
            if let compact = box?.work?.compactAt {
                Picker("Auto-compact at", selection: Binding(get: { compact.size }, set: { change(.compactAt($0)) })) {
                    Text("Automatic").tag(Int?.none)
                    ForEach(compact.sizes, id: \.limit) { place in
                        Text(phoneText("{0} tokens", place.limit)).tag(Optional(place.limit))
                    }
                }
            }
            if box?.compacts == true {
                Button("Compact session") { run(at: .context) { _ = try await board.client.act(session: board.id, .compact) } }
                    .disabled(row.motion == .running)
            }
            said(.context)
        }
    }
    private func edit(_ edit: SessionEdit) { run { try await sessions.organize(board.id, edit) } }
    private func change(_ change: WorkChange) {
        let spot: Spot = switch change { case .many: .many; case .style: .style; case .folder: .folder; case .compactAt: .context }
        run(at: spot) {
            try await board.client.changeWork(board.id, change)
            if case .folder = change { path = "" }
        }
    }
    private func run(at spot: Spot = .top, _ act: @escaping () async throws -> Void) {
        guard !working else { return }
        working = true; problem = nil
        Task {
            defer { working = false }
            do {
                try await act()
                board.conversation?.refreshBox()
                await sessions.load()
                usage = try? await board.client.context(board.id)
            } catch { problem = (spot, (error as? EnvironmentRefused).map { Sealed.visible($0.words) } ?? phoneText("Couldn’t change this. Check the session and try again.")) }
        }
    }
}

private struct ContextParts: View {
    let fill: CodeContext.Fill
    private var names: [String: String] { ["messages": phoneText("Messages"), "systemPrompt": phoneText("System prompt"), "systemTools": phoneText("System tools"),
                         "mcpTools": phoneText("Connector tools"), "memoryFiles": phoneText("Memory"), "skills": phoneText("Skills"), "agents": phoneText("Agents"),
                         "mcpInstructions": phoneText("Connector instructions"), "deferredMcpTools": phoneText("Tools loaded on demand")] }
    var body: some View {
        ForEach(fill.parts.keys.sorted(), id: \.self) { part in
            let name = names[part] ?? Sealed.visible(part)
            let total = fill.parts[part] ?? 0
            if let items = fill.items?[part], !items.isEmpty {
                DisclosureGroup { details(items) } label: { LabeledContent(name, value: total.formatted()) }
            } else if total > 0 { LabeledContent(name, value: total.formatted()) }
        }
        if let items = fill.items?["deferredMcpTools"], !items.isEmpty {
            DisclosureGroup("Tools loaded on demand") { details(items) }
        }
        if let counts = fill.deferred, !counts.isEmpty {
            DisclosureGroup("Available on demand") {
                ForEach(counts.keys.sorted(), id: \.self) { key in
                    LabeledContent(names[key] ?? Sealed.visible(key), value: (counts[key] ?? 0).formatted())
                }
            }
        }
    }
    private func details(_ items: [CodeContext.Fill.Item]) -> some View {
        ForEach(items.indices, id: \.self) { index in
            let item = items[index]
            LabeledContent(Sealed.visible([item.server, item.name].compactMap { $0 }.joined(separator: " · ")), value: item.tokens.formatted())
        }
    }
}
