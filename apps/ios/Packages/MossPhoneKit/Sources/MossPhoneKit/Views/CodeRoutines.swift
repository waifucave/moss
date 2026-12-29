import SwiftUI

struct CodeRoutines: View {
    let client: EngineClient
    let sessions: SessionsListModel
    let pick: (SessionRow) -> Void
    @State private var zone = TimeZone.autoupdatingCurrent
    @State private var found: CodeSchedules?
    @State private var creating = false
    @State private var failed = false
    @State private var query = ""
    var body: some View {
        List {
            Button(phoneText("New routine"), moss: .plus) { creating = true }
            if let found {
                if let away = found.away, !away.isEmpty { Text("Offline · \(Sealed.visible(away.joined(separator: ", ")))").font(.footnote) }
                if found.routines.isEmpty { Text("No coding routines") }
                ForEach(found.routines.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.computer.localizedCaseInsensitiveContains(query) }, id: \.key) { row in
                    NavigationLink {
                        ScheduleDetail(client: client, sessions: sessions, initial: row, pick: pick)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(Sealed.visible(row.name)).font(.headline)
                            Text(Sealed.visible(row.computer + " · " + RoutineSchedule(row.schedule).words())).font(.subheadline)
                            Text(row.offline == true ? phoneText("Offline") : row.needsYou == true ? phoneText("Needs you") :
                                    row.running != nil ? phoneText("Running") : row.paused ? phoneText("Paused") : phoneText("Active"))
                                .font(.footnote).foregroundStyle(Theme.subtle)
                            if let next = row.nextRunAt { Text(Date(timeIntervalSince1970: Double(next) / 1000), format: .dateTime.month().day().hour().minute()).environment(\.timeZone, zone).font(.footnote) }
                        }.frame(minHeight: 44)
                    }.disabled(row.offline == true)
                }
            } else if failed { Text("Couldn’t load routines.") }
            else { ProgressView() }
        }
        .searchable(text: $query, prompt: phoneText("Find a routine"))
        .task { await load() }.refreshable { await load() }
        .sheet(isPresented: $creating, onDismiss: { Task { await load() } }) {
            ScheduleEditor(client: client, sessions: sessions, original: nil)
        }
    }
    private func load() async {
        do { found = try await client.codeSchedules(); failed = false }
        catch { failed = !Task.isCancelled }
        if let rows = try? await client.settingsList(computer: nil),
           let entries = rows.first(where: { $0.isSelf })?.entries {
            let names = ["ui.timeZone", "ui.deviceTimeZone"]
            zone = names.compactMap { id -> TimeZone? in
                guard let value = entries.first(where: { $0.id == id })?.value else { return nil }
                return TimeZone(identifier: value.displayText)
            }.first ?? .autoupdatingCurrent
        }
    }
}

struct ScheduleDetail: View {
    let client: EngineClient
    let sessions: SessionsListModel
    let initial: CodeSchedule
    let pick: (SessionRow) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var page: CodeSchedulePage?
    @State private var editing = false
    @State private var removing = false
    @State private var busy = false
    @State private var problem: String?
    var body: some View {
        List {
            if let problem { Text(problem) }
            if let page {
                let row = page.routine
                Section {
                    Text(Sealed.visible(RoutineSchedule(row.schedule).words()))
                    Text(Sealed.visible(row.computer + " · " + row.root)).font(.footnote).textSelection(.enabled)
                    Text(Sealed.visible([row.backend, row.model, row.effort, row.level].compactMap { $0 }.joined(separator: " · "))).font(.subheadline)
                    Text(Sealed.visible(page.instructions)).textSelection(.enabled)
                    Button("Edit") { editing = true }
                }
                Section {
                    if let running = row.running {
                        Button(row.needsYou == true ? phoneText("Needs you · Open run") : phoneText("Open current run")) { act(row, .open(running)) }
                        Button("Stop run", role: .destructive) { act(row, .stop) }
                    } else { Button("Run now") { act(row, .run) } }
                    Button(row.paused ? phoneText("Resume schedule") : phoneText("Pause schedule")) { act(row, .pause(!row.paused)) }
                }
                if !page.runs.isEmpty {
                    Section("Recent runs") {
                        ForEach(page.runs) { run in
                            Button { act(row, .open(run.session)) } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(Sealed.visible(run.outcome.capitalized)).font(.body.weight(.medium))
                                    Text(Date(timeIntervalSince1970: Double(run.startedAt) / 1000), format: .dateTime.month().day().hour().minute()).font(.footnote)
                                    if let text = run.summary { Text(Sealed.visible(text)).font(.subheadline) }
                                    if let count = run.passedOver { Text(phoneText("{0} scheduled runs skipped while busy", count)).font(.footnote) }
                                }.frame(minHeight: 44)
                            }
                        }
                    }
                }
                Button("Delete routine", role: .destructive) { removing = true }
            } else if problem == nil { ProgressView() }
        }
        .navigationTitle(Sealed.visible(page?.routine.name ?? initial.name)).navigationBarTitleDisplayMode(.inline)
        .disabled(busy)
        .task { await load() }.refreshable { await load() }
        .sheet(isPresented: $editing, onDismiss: { Task { await load() } }) {
            if let page { ScheduleEditor(client: client, sessions: sessions, original: page) }
        }
        .confirmationDialog("Delete this routine?", isPresented: $removing, titleVisibility: .visible) {
            Button("Delete routine", role: .destructive) { act(initial, .remove) }
        } message: { Text("Past sessions stay available. A current run can finish.") }
    }

    private func act(_ row: CodeSchedule, _ action: ScheduleAction) {
        guard !busy else { return }
        busy = true; problem = nil
        Task {
            defer { busy = false }
            do {
                let answer = try await client.scheduleAction(row, action)
                if case .remove = action { dismiss(); return }
                if let answer {
                    if case .run = action { _ = try await client.scheduleAction(row, .open(answer)) }
                    await sessions.load()
                    guard let session = sessions.rows.first(where: { $0.id == answer }) else {
                        problem = phoneText("The run isn’t available in the session list yet.")
                        page = try await client.codeSchedule(row)
                        return
                    }
                    pick(session)
                } else { await load() }
            } catch { problem = phoneText("Check the routine on its environment before trying again.") }
        }
    }
    private func load() async {
        do { page = try await client.codeSchedule(initial); problem = nil }
        catch { if !Task.isCancelled { problem = phoneText("Couldn’t load this routine.") } }
    }
}

private struct ScheduleEditor: View {
    let client: EngineClient
    let sessions: SessionsListModel
    let original: CodeSchedulePage?
    @State private var draft: CodeScheduleDraft
    @State private var busy = false
    @State private var failed = false
    @Environment(\.dismiss) private var dismiss
    init(client: EngineClient, sessions: SessionsListModel, original: CodeSchedulePage?) {
        self.client = client; self.sessions = sessions; self.original = original
        _draft = State(initialValue: original.map(CodeScheduleDraft.init) ?? CodeScheduleDraft())
    }
    private var sources: [SessionRow] {
        sessions.rows.filter { !$0.chat && $0.root != nil && $0.backend != nil && $0.kind == "coding" &&
            (original == nil || original?.routine.computer == $0.computer) }
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $draft.name).fadesWhenLong(draft.name).accessibilityIdentifier("code-routine-name")
                    TextField("What should the agent do?", text: $draft.instructions, axis: .vertical).lineLimit(4...16).accessibilityIdentifier("code-routine-instructions")
                }
                Section("When") {
                    Menu("Set schedule") {
                        Button("Every hour") { draft.schedule = "every 1h" }
                        Button("Every day at 9 AM") { draft.schedule = "0 9 * * *" }
                        Button("Weekdays at 9 AM") { draft.schedule = "0 9 * * 1-5" }
                        Button("Mondays at 9 AM") { draft.schedule = "0 9 * * 1" }
                    }
                    TextField("Schedule", text: $draft.schedule).fadesWhenLong(draft.schedule).font(.body.monospaced())
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Text(Sealed.visible(RoutineSchedule(draft.schedule).words())).font(.footnote).foregroundStyle(Theme.subtle)
                }
                Section {
                    if !sources.isEmpty {
                        Menu("Use a session’s setup") {
                            ForEach(sources) { row in
                                Button(Sealed.visible((row.title ?? row.untitled) + " · " + row.computer)) {
                                    draft.computer = row.computer; draft.root = row.root ?? ""
                                    draft.backend = row.backend ?? ""; draft.model = row.model ?? ""; draft.effort = ""
                                }
                            }
                        }
                    }
                    TextField("Environment", text: $draft.computer).fadesWhenLong(draft.computer).disabled(original != nil)
                    TextField("Working folder", text: $draft.root).fadesWhenLong(draft.root, keepsEnd: true).accessibilityIdentifier("code-routine-folder")
                    TextField("Agent", text: $draft.backend).fadesWhenLong(draft.backend).accessibilityIdentifier("code-routine-agent")
                    TextField("Model (optional)", text: $draft.model).fadesWhenLong(draft.model)
                    TextField("Effort (optional)", text: $draft.effort).fadesWhenLong(draft.effort)
                } header: { Text("Run on") } footer: {
                    Text("Each run starts a session in this folder, with the environment’s time and approval level.")
                }.autocorrectionDisabled().textInputAutocapitalization(.never)
                if failed { Text("Couldn’t save. Check the environment, folder, agent and schedule.") }
            }
            .disabled(busy)
            .navigationTitle(original == nil ? phoneText("New routine") : phoneText("Edit routine")).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        busy = true
                        Task {
                            defer { busy = false }
                            do { _ = try await client.saveSchedule(draft, editing: original); dismiss() }
                            catch { failed = true }
                        }
                    }.disabled(!draft.valid || busy || original.map(CodeScheduleDraft.init) == draft)
                }
            }
        }.tint(.primary)
    }
}
