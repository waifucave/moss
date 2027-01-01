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

/// The form of a coding routine: as the desktop's, on the phone's own controls.
private struct ScheduleEditor: View {
    static func iw(_ k: String) -> Bool { ProcessInfo.processInfo.arguments.contains("-iwForm=" + k) }
    let client: EngineClient
    @State private var form: CodeRoutineForm
    @State private var place: NewSessionModel?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var letters
    init(client: EngineClient, sessions: SessionsListModel, original: CodeSchedulePage?) {
        self.client = client
        _form = State(initialValue: CodeRoutineForm(client, original: original, used: sessions.rows.filter { !$0.chat && $0.kind == "coding" }.compactMap(\.root)))
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $form.draft.name).fadesWhenLong(form.draft.name).accessibilityIdentifier("code-routine-name")
                    TextField("What should the agent do?", text: $form.draft.instructions, axis: .vertical).lineLimit(4...16).accessibilityIdentifier("code-routine-instructions")
                } footer: {
                    Text("Every run starts a new session with these words, and is told how the last run went. When it needs an answer it waits for you, and the runs due meanwhile are skipped.")
                }
                when
                folder
                agent
                if let problem = form.problem { Text(problem).accessibilityIdentifier("code-routine-problem") }
            }
            .scrollDismissesKeyboard(.immediately)
            .disabled(form.saving)
            .navigationTitle(form.original == nil ? phoneText("New routine") : phoneText("Edit routine")).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { BarButton(words: phoneText("Cancel"), sign: .close, large: letters.isAccessibilitySize) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    BarButton(words: form.original == nil ? phoneText("Create") : phoneText("Save"), sign: .check, large: letters.isAccessibilitySize) { Task { if await form.save() { dismiss() } } }
                        .disabled(!form.canSave).accessibilityLabel(form.original == nil ? phoneText("Create routine") : phoneText("Save"))
                        .accessibilityIdentifier("code-routine-save")
                }
            }
            .task { await form.load() }
            .sheet(isPresented: Binding(get: { place != nil }, set: { if !$0 { place = nil } })) {
                if let place {
                    NavigationStack {
                        ScrollView {
                            StartLocationLinks(model: place, client: client) {
                                if !place.folder.isEmpty { form.draft.root = place.folder }
                                self.place = nil
                            }.padding().frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .navigationTitle("Folder")
                        .toolbar { BarButton(words: phoneText("Cancel"), sign: .close, large: letters.isAccessibilitySize) { self.place = nil } }
                    }.tint(.primary)
                }
            }
        }.tint(.primary)
        // On an iPad a form's small sheet cut its rows at the foot and its headers didn't read on it: the form takes a page's size.
        .presentationSizing(.page)
    }

    private var when: some View {
        Section("When") {
            if Self.iw("N") {
                NavigationLink { Text("x") } label: { VStack(alignment: .leading) { Text("Runs"); Text(phoneText(form.every.rawValue)).foregroundStyle(Theme.subtle) } }
            } else if Self.iw("L") {
                Picker(selection: Binding(get: { form.every }, set: { form.choose($0) })) {
                    ForEach(CodeRoutineForm.Every.allCases, id: \.self) { Text(phoneText($0.rawValue)).tag($0) }
                } label: { Text("Runs").fixedSize(horizontal: false, vertical: true) }.pickerStyle(.navigationLink)
            } else {
                Picker("Runs", selection: Binding(get: { form.every }, set: { form.choose($0) })) {
                    ForEach(CodeRoutineForm.Every.allCases, id: \.self) { Text(phoneText($0.rawValue)).tag($0) }
                }.modifier(WholeChoice(large: letters.isAccessibilitySize)).accessibilityIdentifier("code-routine-every")
            }
            if form.every == .week {
                Picker("Day", selection: Binding(get: { form.day }, set: { form.on($0) })) {
                    // From Monday on; the engine counts from Sunday.
                    ForEach([1, 2, 3, 4, 5, 6, 0], id: \.self) { Text(verbatim: Self.days[$0]).tag($0) }
                }.modifier(WholeChoice(large: letters.isAccessibilitySize)).accessibilityIdentifier("code-routine-day")
            }
            switch form.every {
            case .hour: EmptyView()
            case .own:
                TextField("Schedule", text: Binding(get: { form.own }, set: { form.write($0) }), prompt: Text(verbatim: "0 9 * * 1-5")).fadesWhenLong(form.own)
                    .font(.body.monospaced()).textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityIdentifier("code-routine-own")
                Text(phoneText("“every 2h”, or five cron fields: minute, hour, day, month, weekday. At least five minutes apart.")).font(.footnote).foregroundStyle(Theme.subtle)
                if case .written = RoutineSchedule(form.own) {} else { Text(Sealed.visible(RoutineSchedule(form.own).words())).font(.footnote).foregroundStyle(Theme.subtle) }
            default:
                DatePicker("Time", selection: Binding(get: {
                    Calendar.current.date(bySettingHour: form.hour, minute: form.minute, second: 0, of: Date(timeIntervalSince1970: 1_781_270_000)) ?? .now
                }, set: { form.at(Calendar.current.component(.hour, from: $0), Calendar.current.component(.minute, from: $0)) }), displayedComponents: .hourAndMinute)
                    .accessibilityIdentifier("code-routine-time")
            }
        }
    }
    private static var days: [String] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: PhoneWords.current.language)
        return calendar.standaloneWeekdaySymbols
    }

    private var folder: some View {
        Section {
            if form.original == nil, form.environments.count > 1 {
                Picker("Environment", selection: Binding(get: { form.draft.computer }, set: { name in Task { await form.move(to: name) } })) {
                    ForEach(form.environments, id: \.self) { Text(verbatim: $0).tag($0) }
                }.modifier(WholeChoice(large: letters.isAccessibilitySize)).accessibilityIdentifier("code-routine-environment")
            } else { LabeledContent("Environment", value: Sealed.visible(form.draft.computer)) }
            if !form.folders.isEmpty {
                Menu {
                    ForEach(form.folders, id: \.self) { root in
                        Button(Sealed.visible(String(root.dropFirst("home/\(form.draft.computer)/".count)))) { form.draft.root = root }
                    }
                } label: {
                    // It fills its row: pressed anywhere on it, and read as one button.
                    Text("Used before").padding(.horizontal, 20).padding(.vertical, 16).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                }.listRowInsets(EdgeInsets()).accessibilityIdentifier("code-routine-used")
            }
            Button("Browse folders and repositories") { place = NewSessionModel(client: client, computer: form.draft.computer, creatingProject: true) }
                .disabled(form.draft.computer.isEmpty)
            TextField("Working folder", text: $form.draft.root).fadesWhenLong(form.draft.root, keepsEnd: true).accessibilityLabel("Working folder").autocorrectionDisabled().textInputAutocapitalization(.never)
                .accessibilityIdentifier("code-routine-folder")
        } header: { Text("Folder") } footer: { Text("Each run starts a session in this folder, with the environment’s time and approval level.") }
    }

    private var agent: some View {
        Section("Agent") {
            if form.failed {
                Text("Couldn’t load from this environment").foregroundStyle(Theme.subtle)
                Button("Try again") { Task { await form.load() } }
            } else if let agents = form.agents {
                Picker("Agent", selection: Binding(get: { form.draft.backend }, set: { id in Task { await form.choose(agent: id) } })) {
                    ForEach(agents) { Text($0.name).tag($0.id) }
                    // One that isn't offered there now still says its name.
                    if !agents.contains(where: { $0.id == form.draft.backend }) { Text(Sealed.visible(form.draft.backend)).tag(form.draft.backend) }
                }.modifier(WholeChoice(large: letters.isAccessibilitySize)).accessibilityIdentifier("code-routine-agent")
                models
            } else { ProgressView() }
        }
    }
    @ViewBuilder private var models: some View {
        let groups = form.groups, group = ModelGroup.group(of: form.draft.model, in: groups)
        if !groups.isEmpty || !form.draft.model.isEmpty {
            Picker("Model", selection: Binding(get: { group?.base.id ?? form.draft.model }, set: { form.choose(model: $0) })) {
                ForEach(groups) { Text($0.row).tag($0.base.id) }
                if group == nil { Text(form.unlisted).tag(form.draft.model) }
            }.modifier(WholeChoice(large: letters.isAccessibilitySize)).accessibilityIdentifier("code-routine-model")
        }
        if let group, group.hasModes {
            Picker("Speed", selection: Binding(get: { form.draft.model }, set: { form.choose(model: $0) })) {
                ForEach(group.speeds) { Text($0.label).tag($0.choice.id) }
            }.modifier(SessionChoiceStyle(large: letters.isAccessibilitySize))
        }
        if !form.efforts.isEmpty {
            Picker("Effort", selection: $form.draft.effort) { ForEach(form.efforts, id: \.self) { Text($0.capitalized).tag($0) } }
                .modifier(SessionChoiceStyle(large: letters.isAccessibilitySize)).accessibilityIdentifier("code-routine-effort")
        }
        if form.options?.known == false { Text("This agent shows its models once the session starts.").font(.footnote).foregroundStyle(Theme.subtle) }
    }
}

/// At the accessibility sizes a choice has a page of its own, where its name stands whole.
private struct WholeChoice: ViewModifier {
    let large: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if large, !ProcessInfo.processInfo.arguments.contains("-iwForm=M") { content.pickerStyle(.navigationLink) } else { content.pickerStyle(.menu) }
    }
}
