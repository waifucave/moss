import SwiftUI
import QuickLook

/// The panel's section names and default positions (moss/panel, client/order.ts).
enum OverviewOrder {
    static let names = ["environment", "agents", "connectors", "outputs", "changes", "pins", "tasks"]
    static func sections(_ kept: String) -> [String] { full(kept).filter(names.contains) }
    static func full(_ kept: String) -> [String] {
        var order = [String]()
        for part in kept.split(separator: ",") {
            let name = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if name.range(of: #"^[a-z][a-z-]{0,31}$"#, options: .regularExpression) != nil, !order.contains(name) { order.append(name) }
            if order.count == 32 { break }
        }
        for (index, key) in names.enumerated() where !order.contains(key) {
            let after = index == 0 ? nil : order.firstIndex(of: names[index - 1])
            order.insert(key, at: after.map { $0 + 1 } ?? 0)
        }
        return order
    }
    static func keepingUnknown(_ kept: String, in order: [String]) -> String {
        var known = order.makeIterator()
        return full(kept).map { names.contains($0) ? (known.next() ?? $0) : $0 }.joined(separator: ",")
    }
    static func title(_ key: String) -> String {
        switch key {
        case "tasks": phoneText("Background tasks")
        case "pins": phoneText("Pinned answers")
        case "agents": phoneText("Agents")
        default: phoneText(key.capitalized)
        }
    }
}

private struct FolderProgram: Decodable, Identifiable, Sendable { let id: String; let name: String }

struct WorkOverview: View {
    let board: WorkBoard
    let controls: SessionControls
    @Environment(SessionsListModel.self) private var sessions
    @AppStorage("code.overview.sections") private var kept = ""
    @State private var account: String?
    @State private var draft: [String] = []
    @State private var saving = false
    @State private var ready = false
    @State private var outputs: SessionOutputs?
    @State private var options: SessionOptions?
    @State private var repository: RepositoryChanges?
    @State private var arranging = false
    @State private var folded = Set<String>()
    @State private var programs: [FolderProgram] = []

    private var repositories: [String] {
        var names = Set<String>()
        let main = [controls.row.repository, repository?.repository].compactMap { $0 }
        return (main + (repository?.prs.map(\.repo) ?? [])).filter { names.insert($0).inserted }
    }
    private var groups: [SessionWork.Row] { board.list?.tasks.filter { $0.many != nil } ?? [] }
    private var agents: [SessionRow] {
        sessions.rows.filter { ($0.parent == board.id || $0.startedBy == board.id) && $0.archived != true && $0.sideOf == nil }
    }
    private var shown: [String] {
        OverviewOrder.sections(account ?? kept).filter { key in
            switch key {
            case "agents": !agents.isEmpty || !groups.isEmpty
            case "outputs": outputs?.items.isEmpty == false
            case "pins": board.pins?.isEmpty == false
            case "connectors": options?.connectors.isEmpty == false
            case "tasks": board.list != nil
            default: true
            }
        }
    }

    var body: some View {
        List {
            ForEach(shown, id: \.self) { key in
                Section {
                    DisclosureGroup(isExpanded: Binding(get: { !folded.contains(key) }, set: { on in
                        if on { folded.remove(key) } else { folded.insert(key) }
                    })) {
                        rows(key)
                    } label: { Text(OverviewOrder.title(key)).font(.headline).frame(minHeight: 44) }
                }
            }
        }
        .navigationTitle("Overview").navigationBarTitleDisplayMode(.inline)
        .modifier(WatchesWork(board: board))
        .task(id: board.id) {
            programs = (try? await board.client.host(HostRequest<[FolderProgram]>.make("session.programs") { data, visible in
                struct Reply: Decodable { let programs: [FolderProgram] }
                return try JSONDecoder().decode(Reply.self, from: data).programs.map { FolderProgram(id: $0.id, name: visible($0.name)) }
            })) ?? []
        }
        .task {
            account = try? await board.client.overviewOrder()
            ready = true
        }
        .task {
            async let files = try? board.client.outputs(board.id)
            async let settings = try? board.client.options(session: board.id)
            async let changes = try? board.client.repositoryChanges(board.id)
            (outputs, options, repository) = await (files, settings, changes)
            await board.readPins()
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("Reorder") {
                    draft = OverviewOrder.sections(account ?? kept)
                    arranging = true
                }.disabled(!ready || saving)
            }
        }
        .sheet(isPresented: $arranging, onDismiss: persist) {
            NavigationStack {
                List {
                    ForEach(draft, id: \.self) { key in Text(OverviewOrder.title(key)).frame(minHeight: 44) }
                        .onMove { from, to in
                            draft.move(fromOffsets: from, toOffset: to)
                        }
                    Button("Reset order") { draft = OverviewOrder.names }
                }
                .environment(\.editMode, .constant(.active))
                .navigationTitle("Section order").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { arranging = false } } }
            }.tint(.primary)
        }
    }

    private func persist() {
        guard draft != OverviewOrder.sections(account ?? kept) else { return }
        guard let account else { kept = draft.joined(separator: ","); return }
        let order = OverviewOrder.keepingUnknown(account, in: draft)
        saving = true
        Task {
            defer { saving = false }
            do {
                try await board.client.saveOverviewOrder(order)
                self.account = order
            } catch { board.failed = true }
        }
    }

    @ViewBuilder private func rows(_ key: String) -> some View {
        switch key {
        case "environment":
            Text(controls.row.computer)
            if let root = controls.row.root {
                Menu {
                    if !programs.isEmpty {
                        Menu(phoneText("Open in")) {
                            ForEach(programs) { program in
                                Button(program.name) {
                                    Task {
                                        do { try await board.client.host(HostRequest<Void>.make("session.folderOpen", ["id": board.id, "program": program.id]) { _, _ in }) }
                                        catch { board.failed = true }
                                    }
                                }
                            }
                        }
                    }
                    Button(phoneText("Copy folder path"), menu: .copy) { UIPasteboard.general.string = root }
                    if board.features.contains("terminals") {
                        Button(phoneText("Terminal"), menu: .terminal) { board.showing = .terminal }
                    }
                    Button(phoneText("Changes"), menu: .fileDiff) { board.showing = nil; sessions.openingChanges = board.id }
                } label: {
                    HStack {
                        Text(verbatim: Sealed.visible(root)).font(.footnote).foregroundStyle(Theme.subtle)
                        Spacer()
                        MossGlyph(.more, size: 18)
                    }.frame(minHeight: 44)
                }.accessibilityLabel("Folder, " + Sealed.visible(root))
            }
            if let branch = controls.row.branch { Text(verbatim: branch).font(.footnote).foregroundStyle(Theme.subtle) }
            ForEach(repositories, id: \.self) { name in
                Label(Sealed.visible(name), moss: .branch).labelStyle(.titleAndIcon).textSelection(.enabled)
            }
        case "agents":
            ForEach(groups) { TaskLink(board: board, controls: controls, row: $0) }
            ForEach(agents) { row in
                Button { board.showing = nil; controls.openSession(row) } label: {
                    VStack(alignment: .leading) {
                        Text(row.title ?? phoneText(row.untitled)).fadesWhenLong()
                        if let word = row.word { Text(phoneText(word)).font(.caption).foregroundStyle(Theme.subtle) }
                    }.frame(minHeight: 44)
                }
            }
        case "connectors":
            NavigationLink {
                SessionOptionsList(session: board.id).navigationTitle("Options")
            } label: { Text("Manage connectors").frame(minHeight: 44) }
            ForEach(options?.connectors ?? []) { item in
                LabeledContent(item.name, value: item.on ? phoneText("On") : phoneText("Off"))
                if item.on, item.needsSignIn, board.features.contains("plugins") {
                    ConnectorAccess(board: board, connector: item)
                }
            }
        case "outputs":
            if let outputs {
                ForEach(outputs.items) { item in
                    if let kept = board.conversation?.keptFiles {
                        OutputLink(session: board.id, item: item, kept: kept)
                    } else { Text(verbatim: Sealed.visible(item.name)).textSelection(.enabled) }
                }
                if outputs.more > 0 {
                    NavigationLink(phoneText("Show all session files ({0} more outputs)", outputs.more)) {
                        board.library(sessions: sessions.sessions, outputsOnly: true, open: controls.openSession)
                    }
                }
                if let away = outputs.away { Text(phoneText("{0} is offline", Sealed.visible(away))) }
            }
        case "changes":
            NavigationLink {
                SessionChangesList(session: board.id).navigationTitle("Changes")
            } label: { Text("View changes").frame(minHeight: 44) }
        case "pins":
            ForEach(board.pins ?? [], id: \.seq) { pin in
                HStack {
                    Button {
                        board.showing = nil
                        board.jump = pin.seq
                    } label: {
                        Text(verbatim: Sealed.visible(pin.text)).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }.buttonStyle(.plain).accessibilityIdentifier("pinned-answer-\(pin.seq)")
                    Button { board.pin(pin.seq, on: false) } label: {
                        MossGlyph(.unpin, size: 19).frame(width: 44, height: 44)
                    }.buttonStyle(.plain).accessibilityLabel("Unpin answer").disabled(board.busy)
                }
            }
        case "tasks":
            if let list = board.list {
                ForEach(list.top.filter { $0.running && $0.many == nil }.prefix(3)) { TaskLink(board: board, controls: controls, row: $0) }
                NavigationLink {
                    WorkList(board: board, controls: controls)
                } label: { Text(phoneText("All tasks ({0})", list.running + list.finished)).frame(minHeight: 44) }
            }
        default: EmptyView()
        }
    }
}

private struct OutputLink: View {
    let session: String
    let item: SessionOutputs.Item
    let kept: KeptFiles
    @State private var file: URL?
    @State private var failed = false
    var body: some View {
        let id = "o." + session + "." + item.id
        let getting = kept.coming[id] != nil
        Button {
            if getting { kept.stop(id); return }
            Task {
                file = await kept.fetch(id, kept: false, name: item.name, at: .library(id: id))
                failed = file == nil && kept.refused[id] != nil
            }
        } label: {
            HStack {
                MossGlyph(AttachmentSymbol.forName(item.name), size: 20)
                Text(verbatim: Sealed.visible(item.name)).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if getting { ProgressView(); Text("Stop") }
            }.frame(minHeight: 44)
        }
        .accessibilityLabel(Sealed.visible(item.name))
        .modifier(MadeFilePreview(file: $file))
        .alert("Couldn’t open this output", isPresented: $failed) { Button("OK") {} }
    }
}
