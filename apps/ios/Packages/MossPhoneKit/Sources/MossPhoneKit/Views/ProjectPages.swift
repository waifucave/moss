import SwiftUI

struct CodeProjects: View {
    let client: EngineClient
    let sessions: SessionsListModel
    let pick: (SessionRow) -> Void
    @State private var projects: [ProjectInfo]?
    @State private var failed = false
    @State private var search = ""
    var body: some View {
        List {
            if let projects {
                if projects.isEmpty { Text("Choose New project in the session list to get started.") }
                ForEach(projects.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || $0.root.localizedCaseInsensitiveContains(search) }) { row in
                    NavigationLink {
                        ProjectHome(client: client, sessions: sessions, id: row.id, pick: pick)
                    } label: {
                        HStack(spacing: 12) {
                            SessionIconView(id: row.icon ?? SessionIcons.defaultID(for: row.id))
                                .foregroundStyle(ProjectColour.tint(row.colour))
                            VStack(alignment: .leading, spacing: 4) {
                                Text(Sealed.visible(row.name)).font(.headline)
                                Text(Sealed.visible(row.computer + " · " + row.root)).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong()
                                if row.offline == true { Text("Offline").font(.footnote) }
                                else if row.finishedAt != nil { Text("Finished").font(.footnote) }
                                else if let state = row.state {
                                    Text([CountWords.sessions(state.sessions), phoneText("{0} working", state.working), CountWords.needYou(state.needsYou)].joined(separator: " · ")).font(.footnote)
                                }
                            }
                            if row.pinned == true { MossGlyph(.pin, size: 18).accessibilityLabel("Pinned") }
                        }.frame(minHeight: 52)
                    }
                }
            } else if failed { Text("Couldn’t load projects.") }
            else { ProgressView() }
        }
        .searchable(text: $search, prompt: phoneText("Find a project"))
        .task { await load() }.refreshable { await load() }
    }

    private func load() async {
        do { projects = try await client.codeProjects().projects; failed = false }
        catch { failed = !Task.isCancelled }
    }
}

private enum ProjectColour {
    static let names = ["grey", "red", "orange", "yellow", "green", "teal", "purple", "pink", "brown"]
    static func tint(_ name: String?) -> Color {
        switch name {
        case "grey": .gray
        case "red": .red
        case "orange": .orange
        case "yellow": .yellow
        case "green": .green
        case "teal": .teal
        case "purple": .purple
        case "pink": .pink
        case "brown": .brown
        default: .primary
        }
    }
}

struct ProjectHome: View {
    let client: EngineClient
    let sessions: SessionsListModel
    let id: String
    let pick: (SessionRow) -> Void
    @State private var page: ProjectPage?
    @State private var place = 0
    @State private var search = ""
    @State private var filter = "All"
    @State private var draft = ""
    @State private var sendingID = UUID().uuidString
    @State private var report: ProjectDelivery?
    @State private var editing: ProjectInfo?
    @State private var move: SessionRow?
    @State private var busy = false
    @State private var error: String?
    /// The message to all of them waits for its project over a step back; on its way it is not waiting.
    private var keptPlace: String { "tell:" + id }
    var body: some View {
        List {
            if let page {
                Picker("Page", selection: $place) {
                    Text("Sessions").tag(0)
                    Text("Context").tag(1)
                }.pickerStyle(.segmented)
                if page.project.offline == true { Text("The project environment is offline.") }
                if place == 0 { threads(page); tell(page) }
                else { context(page.project) }
            } else if error == nil { ProgressView() }
            if let error { Text(error) }
        }
        .navigationTitle(Sealed.visible(page?.project.name ?? phoneText("Project"))).navigationBarTitleDisplayMode(.inline)
        .task { await load() }.refreshable { await load() }
        .sheet(item: $editing, onDismiss: { Task { await load() } }) { original in
            ProjectEditor(client: client, original: original, draft: original)
        }
        .sheet(item: $move, onDismiss: { Task { await load() } }) { row in
            MoveIntoProject(row: row, client: client, sessions: sessions, target: id)
        }
    }

    @ViewBuilder private func threads(_ page: ProjectPage) -> some View {
        Section {
            TextField("Find a session", text: $search)
            Picker("Show", selection: $filter) {
                ForEach(["All", "Working", "Archived"], id: \.self) { Text(phoneText($0)) }
            }
            ForEach(page.sessions.filter { row in
                let visible = filter == "Working" ? ["starting", "prompting", "cancelling"].contains(row.status) : (row.archived == true) == (filter == "Archived")
                return visible && (search.isEmpty || (row.title ?? "").localizedCaseInsensitiveContains(search) || row.computer.localizedCaseInsensitiveContains(search))
            }) { row in
                Button { open(row.id) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(Sealed.visible(row.title ?? phoneText("Untitled"))).font(.body.weight(.medium))
                        Text(Sealed.visible([row.id == id ? phoneText("Main session") : nil, row.computer, phoneText(row.status.capitalized)].compactMap { $0 }.joined(separator: " · ")))
                            .font(.footnote).foregroundStyle(Theme.subtle)
                    }.frame(minHeight: 44)
                }.disabled(busy)
            }
        }
        let available = sessions.rows.filter { $0.kind == "coding" && !$0.chat && $0.sideOf == nil && $0.codingProject == nil && $0.archived != true }
        if !available.isEmpty, page.project.finishedAt == nil {
            Menu("Move a session here") {
                ForEach(available) { row in Button(Sealed.visible(row.title ?? row.untitled)) { move = row } }
            }
        }
    }

    @ViewBuilder private func context(_ project: ProjectInfo) -> some View {
        Section("Working folder") {
            Text(Sealed.visible(project.computer + " · " + project.root)).textSelection(.enabled)
            ForEach(project.folders ?? [], id: \.self) { Text(Sealed.visible($0)).textSelection(.enabled) }
        }
        if let goal = project.goal { Section("Goal") { Text(Sealed.visible(goal)).textSelection(.enabled) } }
        if let instructions = project.instructions { Section("Instructions") { Text(Sealed.visible(instructions)).textSelection(.enabled) } }
        Button("Edit project") { editing = project }
    }

    @ViewBuilder private func tell(_ page: ProjectPage) -> some View {
        if page.project.finishedAt == nil {
            if !page.suggestions.isEmpty {
                Section("Suggestions") {
                    ForEach(page.suggestions.indices, id: \.self) { i in
                        let suggestion = page.suggestions[i]
                        Button { draft = suggestion.text } label: {
                            VStack(alignment: .leading) {
                                Text(Sealed.visible(suggestion.title))
                                Text(Sealed.visible(suggestion.text)).font(.footnote).foregroundStyle(Theme.subtle)
                            }.frame(minHeight: 44)
                        }.disabled(!draft.isEmpty || busy)
                    }
                }
            }
            Section("Message all active sessions") {
                TextField("Message", text: $draft, axis: .vertical).lineLimit(2...8).accessibilityIdentifier("project-message")
                    .disabled(busy).onChange(of: draft) { _, now in sendingID = UUID().uuidString; sessions.unsent[keptPlace] = now.isEmpty ? nil : now }
                    .onAppear { if draft.isEmpty { draft = sessions.unsent[keptPlace] ?? "" } }
                Button("Send to all sessions") {
                    let text = draft, key = sendingID
                    sessions.unsent[keptPlace] = nil
                    perform {
                        do { report = try await client.tellMembers(id, words: text, message: key) }
                        catch {
                            if sessions.unsent[keptPlace] == nil { sessions.unsent[keptPlace] = text }
                            throw error
                        }
                        draft = ""
                    }
                }.disabled(busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || page.project.offline == true)
                if let report {
                    Text(report.told == 1 ? phoneText("Sent to 1 session") : phoneText("Sent to {0} sessions", report.told))
                    ForEach(report.missed, id: \.session) { row in
                        Text(Sealed.visible([row.title ?? row.session, row.environment, row.words ?? row.why].joined(separator: " · ")))
                            .font(.footnote)
                    }
                }
            }
        }
    }

    private func perform(_ action: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true; error = nil
        Task {
            defer { busy = false }
            do { try await action() }
            catch { self.error = phoneText("The environment didn’t confirm the request. Check the project before trying again.") }
        }
    }

    private func open(_ member: String) {
        perform {
            try await client.openMember(id, session: member)
            await sessions.load()
            guard let row = sessions.rows.first(where: { $0.id == member }) else { throw SessionPanelUnavailable() }
            pick(row)
        }
    }

    private func load() async {
        do {
            repeat {
                let latest = try await client.codeProject(id)
                try Task.checkCancellation()
                page = latest; error = nil
                guard latest.looking == true else { return }
                try await Task.sleep(for: .seconds(3))
            } while !Task.isCancelled
        } catch { if !Task.isCancelled { self.error = phoneText("Couldn’t open the project.") } }
    }
}

private struct ProjectEditor: View {
    let client: EngineClient
    let original: ProjectInfo
    @State var draft: ProjectInfo
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var failed = false
    private func binding(_ key: WritableKeyPath<ProjectInfo, String?>) -> Binding<String> {
        Binding(get: { draft[keyPath: key] ?? "" }, set: { draft[keyPath: key] = $0.isEmpty ? nil : $0 })
    }
    var body: some View {
        NavigationStack {
            Form {
                TextField("Name", text: $draft.name)
                Toggle("Pinned", isOn: Binding(get: { draft.pinned == true }, set: { draft.pinned = $0 }))
                Picker("Colour", selection: binding(\.colour)) {
                    Text("Default").tag("")
                    ForEach(ProjectColour.names, id: \.self) { name in
                        Label(name.capitalized, moss: .dot).foregroundStyle(ProjectColour.tint(name)).tag(name)
                    }
                }
                Section("Icon") { SessionMarkPicker(selection: $draft.icon) }
                Section("Goal") { TextField("Goal", text: binding(\.goal), axis: .vertical).lineLimit(2...12) }
                Section("Instructions") { TextEditor(text: binding(\.instructions)).frame(minHeight: 120) }
                Section {
                    TextEditor(text: Binding(get: { draft.folders?.joined(separator: "\n") ?? "" }, set: { text in
                        draft.folders = text.components(separatedBy: "\n")
                    })).frame(minHeight: 90).autocorrectionDisabled().textInputAutocapitalization(.never)
                } header: { Text("Additional folders") } footer: { Text("One path per line, starting with home/ and the environment name.") }
                if failed { Text("Couldn’t update the project. Check the folder paths and try again.") }
            }
            .disabled(busy)
            // A swipe over changes not saved keeps the page; Cancel lets them go.
            .interactiveDismissDisabled(busy || draft != original)
            .navigationTitle("Edit project").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        busy = true
                        if let folders = draft.folders { draft.folders = folders.filter { !$0.isEmpty } }
                        Task {
                            defer { busy = false }
                            do { try await client.editProject(original, to: draft); dismiss() }
                            catch { failed = true }
                        }
                    }.disabled(!draft.valid || busy)
                }
            }
        }.tint(.primary)
    }
}

struct SessionMarkPicker: View {
    @Binding var selection: String?
    var body: some View {
        DisclosureGroup("Choose icon") {
            Button("Default") { selection = nil }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))]) {
                ForEach(SessionIcons.ids, id: \.self) { id in
                    Button { selection = id } label: {
                        SessionIconView(id: id).frame(width: 44, height: 44)
                            .background(Color.primary.opacity(selection == id ? 0.12 : 0), in: .circle)
                    }.buttonStyle(.plain).accessibilityLabel(id).accessibilityAddTraits(selection == id ? .isSelected : [])
                }
            }
        }
    }
}

struct MoveIntoProject: View {
    let row: SessionRow
    let client: EngineClient
    let sessions: SessionsListModel
    var target: String? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var listing: ProjectList?
    @State private var failed = false
    @State private var busy = false
    @State private var host: PairedComputer?
    @State private var creating = false
    @State private var made: SessionRow?
    var body: some View {
        NavigationStack {
            List {
                if let listing {
                    if target == nil, host != nil {
                        Button(phoneText("New project"), moss: .peopleAdd) { creating = true }
                    }
                    if row.codingProject != nil { Button("Remove from project") { move(nil) } }
                    ForEach(listing.projects.filter { (target == nil || target == $0.id) && $0.finishedAt == nil }) { project in
                        Button { move(project.id) } label: {
                            VStack(alignment: .leading) {
                                Text(Sealed.visible(project.name))
                                Text(Sealed.visible(project.computer)).font(.footnote).foregroundStyle(Theme.subtle)
                            }.frame(minHeight: 44)
                        }.disabled(row.codingProject?.id == project.id || project.offline == true)
                    }
                    if listing.projects.isEmpty && host == nil { Text("No projects") }
                } else if !failed { ProgressView() }
                if failed { Text("Couldn’t change this session’s project.") }
            }
            .disabled(busy)
            .navigationTitle("Move to project").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .task {
                host = await client.pairedComputer
                do { listing = try await client.codeProjects() }
                catch { failed = !Task.isCancelled }
            }
            .sheet(isPresented: $creating, onDismiss: {
                if let made { self.made = nil; move(made.id) }
            }) {
                if let host {
                    ProjectStartSheet(client: client, host: host, sessions: sessions) { lead in
                        made = lead; creating = false
                    }
                }
            }
        }.tint(.primary)
    }
    private func move(_ project: String?) {
        busy = true
        Task {
            defer { busy = false }
            do { try await client.moveMember(row.id, to: project); await sessions.load(); dismiss() }
            catch {
                failed = true
                if let latest = try? await client.codeProjects() { listing = latest }
            }
        }
    }
}
