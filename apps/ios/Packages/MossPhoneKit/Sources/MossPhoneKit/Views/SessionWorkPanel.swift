import SwiftUI

/// The conversation and its sheets share the small task index. Output belongs to an open detail only.
@MainActor @Observable
final class WorkBoard {
    enum Place: Identifiable, Equatable {
        static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
        case edits([String]), file(FolderMatches.Hit)
        case simulator, messages, panels, files, changes, library
        case overview, tasks, controls, browser, terminal, commands, export, folders, memory, plugins, connectors, voice, detail(SessionWork.Row)
        var id: String {
            switch self {
            case .overview: "overview"
            case .panels: "panels"
            case .files: "files"
            case .changes: "changes"
            case .library: "library"
            case .simulator: "simulator"
            case .messages: "messages"
            case .edits: "edits"
            case .file(let hit): "file-" + hit.id
            case .tasks: "tasks"
            case .controls: "controls"
            case .browser: "browser"
            case .terminal: "terminal"
            case .commands: "commands"
            case .export: "export"
            case .folders: "folders"
            case .memory: "memory"
            case .plugins: "plugins"
            case .connectors: "connectors"
            case .voice: "voice"
            case .detail(let row): "job-" + row.id
            }
        }
    }
    let id: String
    let client: EngineClient
    let reader = AnswerReader()
    weak var conversation: ConversationModel?
    var features: [String] = []
    var voiceReady = false
    var suggestedPage: String?
    var ownTabs: [SessionTab] = []
    var selectedTab: SessionTab?
    var list: SessionWork?
    /// The tasks were asked for once, whatever came of it.
    private(set) var asked = false
    // Older environments can supply tasks alone. A slow or unavailable task
    // index must not hide independent features advertised by phoneFeatures.
    var offersPanels: Bool { list != nil || !features.isEmpty }
    private(set) var visibleAgentCall: String?

    func agentStep(_ call: String, visible: Bool) {
        if visible { visibleAgentCall = call }
        else if visibleAgentCall == call { visibleAgentCall = nil }
    }

    func openAgents() {
        if let group = list?.activeGroup { showing = .detail(group) }
        else { showing = .tasks }
    }

    var pins: [AnswerPins.Pin]?
    var showing: Place? {
        didSet {
            guard let page = showing.flatMap(PanelChoice.init) else { return }
            if !tabs.contains(page) { tabs.append(page) }
        }
    }
    var tabs: [PanelChoice] = []
    private(set) var retrying: String?
    private(set) var retried: String?
    private(set) var retryFailed: String?

    func canRetry(_ message: ChatMessage) -> Bool {
        guard message.failedTurn, !message.shortenChat, !features.isEmpty, let conversation, conversation.canPress,
              !conversation.reconnecting, conversation.newest?.id == message.id,
              let seq = EarlierShown.seq(ofMessage: message.id), !EarlierShown.isShown(seq) else { return false }
        return true
    }

    func retry(_ message: ChatMessage) async {
        guard canRetry(message), retrying == nil, retried != message.id else { return }
        retrying = message.id; retryFailed = nil
        defer { retrying = nil }
        do {
            _ = try await client.retryFailedTurn(id)
            retried = message.id
        } catch { retryFailed = message.id }
    }
    var jump: Int64?
    var question: InputQuestion?
    var failed = false
    var busy = false
    private var reading = 0

    init(_ id: String, _ client: EngineClient) { self.id = id; self.client = client }

    func library(sessions: [SessionRow], outputsOnly: Bool = false, open: @escaping (SessionRow) -> Void) -> LibraryScreen {
        LibraryScreen(client: client, session: outputsOnly ? id : nil, sessions: sessions) { row in
            self.showing = nil
            open(row)
        }
    }

    func refresh() async { await refresh { try await self.client.work(self.id) } }
    /// A reading that fails keeps what was read before: a moment without the link says nothing about the tasks.
    func refresh(_ read: () async throws -> SessionWork) async {
        reading += 1
        let now = reading
        let reply = try? await read()
        guard !Task.isCancelled, reading == now else { return }
        asked = true
        if let reply, reply != list { list = reply }
    }
    func readPins() async {
        let got = try? await client.pins(id)
        if !Task.isCancelled { pins = got?.pins }
    }
    func change(_ perform: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await perform() } catch { failed = true }
            await refresh()
        }
    }
    func stop(_ task: String?) {
        change { [self] in
            if try await client.stopTask(id, task: task) == 0 { throw SessionPanelUnavailable() }
        }
    }
    func pin(_ seq: Int64, on: Bool) {
        change { [self] in
            try await client.pin(id, seq: seq, on: on)
            await readPins()
        }
    }
}

extension EnvironmentValues {
    @Entry var workBoard: WorkBoard? = nil
}

struct ShowsWork: ViewModifier {
    let model: ConversationModel
    @Environment(SessionsListModel.self) private var sessions: SessionsListModel?
    @Environment(\.sessionControls) private var controls
    @Environment(\.scenePhase) private var scene
    @Environment(\.codePages) private var pages
    @State private var board: WorkBoard?
    private struct Watch: Equatable {
        let id: String
        let agentCall: String?
        let waiting: SessionWaiting?
        let status: SessionStatus
        let last: String?
        let reconnecting: Bool
    }
    func body(content: Content) -> some View {
        if let controls, let client = controls.client, !controls.row.chat, controls.row.sideOf == nil {
            let row = controls.row
            let here = board?.id == row.id ? board : nil
            let watch = Watch(id: row.id, agentCall: row.many?.call, waiting: row.waiting, status: row.status,
                              last: row.waiting == nil ? nil : model.messages.last(where: { $0.step != nil })?.id,
                              reconnecting: model.reconnecting)
            content.environment(\.workBoard, here)
                .onDisappear { here?.reader.stop() }
                .onChange(of: scene) { _, state in if state != .active { here?.reader.stop() } }
                .onChange(of: here?.showing?.id) { _, id in
                    if id != nil { here?.reader.stop() }
                    if let place = here?.showing { pages?.work = (row.id, place) }
                    else if pages?.work?.0 == row.id { pages?.work = nil }
                }
                .onChange(of: here.map { _ in pages?.work?.1.id } ?? nil, initial: true) { _, _ in
                    if let (session, place) = pages?.work, session == row.id { here?.showing = place }
                }
                .onChange(of: sessions?.match?.session == row.id, initial: true) { _, yes in
                    if yes, let hit = sessions?.match {
                        model.pinnedTarget = "\(row.id)#\(hit.seq)"
                        sessions?.match = nil
                    }
                }
                .onChange(of: row.many?.call, initial: true) { _, call in model.agentCall = call }
                .onChange(of: row.transcript, initial: true) { _, style in model.transcriptStyle = style ?? "standard" }
                .onChange(of: model.workPanel) { _, panel in
                    guard let panel, let here else { return }
                    model.workPanel = nil
                    switch panel {
                    case "tasks": here.showing = .tasks
                    case "commands": here.showing = .commands
                    case "export": here.showing = .export
                    case "folders": here.showing = .folders
                    case "memory": here.showing = .memory
                    case "plugins": here.showing = .plugins
                    case "connectors": here.showing = .connectors
                    case "clear": Task { await model.startOver(row) }
                    case "copy":
                        if let reply = model.messages.last(where: { ($0.role == .bot || $0.role == .agent) && !$0.coming && !$0.text.isEmpty && !$0.takenBack }) {
                            UIPasteboard.general.setItems([Markdown.copied(reply.text)])
                        } else { model.noAnswerToCopy() }
                    case "terminal": if here.features.contains("terminals") { here.showing = .terminal }
                    case "agents": here.showing = .overview
                    default: here.showing = .controls
                    }
                }
                .onChange(of: row.inputQuestion) { _, value in if here?.question != value { here?.question = nil } }
                .onChange(of: here?.jump) { _, target in
                    if let target {
                        model.pinnedTarget = "\(row.id)#\(target)"
                        here?.jump = nil
                    }
                }
                .task(id: scene == .active ? watch : nil) {
                    guard scene == .active, !watch.reconnecting else { return }
                    let current = here ?? WorkBoard(row.id, client)
                    current.conversation = model
                    if here == nil { board = current }
                    if current.list != nil { try? await Task.sleep(for: .milliseconds(250)) }
                    if !Task.isCancelled { await current.refresh() }
                }
                .onChange(of: here?.offersPanels, initial: true) { _, offers in model.offersWork = offers == true }
                .task(id: scene == .active && !model.reconnecting && here?.showing == nil && (here?.list?.running ?? 0) > 0 ? here?.id : nil) {
                    guard let here, scene == .active, !model.reconnecting, here.showing == nil else { return }
                    while (here.list?.running ?? 0) > 0 {
                        do { try await Task.sleep(for: .seconds(5)) } catch { return }
                        if !Task.isCancelled { await here.refresh() }
                    }
                }
                .task(id: scene == .active && !model.reconnecting ? here?.id : nil) {
                    guard let here, scene == .active, !model.reconnecting else { return }
                    let features = (try? await client.phoneControls())?.features ?? []
                    guard !Task.isCancelled else { return }
                    here.features = features
                    here.voiceReady = false
                    model.offersTerminal = features.contains("terminals")
                    model.offersPlugins = features.contains("plugins")
                    model.offersStartOver = row.backend != nil && row.root != nil && row.kind == "coding"
                    model.offersRewind = !features.isEmpty
                    if features.contains("talk") {
                        let available = (try? await client.voiceReady()) == true
                        guard !Task.isCancelled else { return }
                        here.voiceReady = available
                    }
                }
                .task(id: scene == .active && !model.reconnecting ? here.map { "\($0.id)-\(row.pinsAt ?? 0)" } : nil) {
                    if scene == .active, !model.reconnecting { await here?.readPins() }
                }
                .sheet(item: Binding(get: { here?.showing }, set: { here?.showing = $0 })) { place in
                    if case .folders = place { FoldersSheet(row: row, client: client) }
                    else if let here { WorkPanel(board: here, controls: controls, place: place) }
                }
                .alert("Couldn’t update the session", isPresented: Binding(get: { here?.failed == true && here?.showing == nil }, set: { here?.failed = $0 })) {
                    Button("OK") {}
                }
        } else if let row = controls?.row, row.chat, row.sideOf == nil {
            content.onChange(of: row.transcript, initial: true) { _, style in
                model.transcriptStyle = style ?? "short"
            }
        } else { content }
    }
}

/// A short name is requested only after the row has stayed in sight for four seconds.
/// The original title remains in the task detail.
struct WorkName: View {
    let board: WorkBoard
    let key: String?
    let fallback: String
    @Environment(\.scenePhase) private var scene
    @State private var visible = false
    @State private var name: String?
    @State private var asked = false

    var body: some View {
        Text(verbatim: name ?? fallback).fadesWhenLong(wrapLines: nil)
            .onScrollVisibilityChange(threshold: 0.1) { visible = $0 }
            .task(id: visible && scene == .active ? key : nil) {
                guard let key, visible, scene == .active, name == nil, key.utf16.count <= 160 else { return }
                for ms in [0, 4000, 1500, 2500, 5000, 10000, 20000] {
                    do {
                        if ms > 0 { try await Task.sleep(for: .milliseconds(ms)) }
                        try Task.checkCancellation()
                        let make = ms == 4000 && !asked
                        if make { asked = true }
                        let result = try await board.client.labels(board.id, of: [key], make: make)
                        try Task.checkCancellation()
                        if let found = result.labels.first(where: { $0.of == key }) {
                            name = Sealed.visible(found.label)
                            return
                        }
                        if ms > 0 && !result.making.contains(key) { return }
                    } catch { return }
                }
            }
    }
}

struct CommandSummary: View {
    let board: WorkBoard
    let steps: [FinishedStep]
    @State private var expanded = false
    var body: some View {
        let live = steps.filter { board.list?.live($0.step.call) != nil }
        VStack(alignment: .leading, spacing: 4) {
            DisclosureGroup(isExpanded: $expanded) {
                ForEach(steps) { row in
                    WorkLine(board: board, step: row.step, seq: EarlierShown.seq(ofMessage: row.id), at: row.at)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } label: {
                let action = steps.first?.step
                Text(action?.command == true ? phoneText("{0} commands", steps.count) : action?.sends == true ? phoneText("Messaged an agent {0} times", steps.count) : "\(Sealed.visible(action?.displayWords ?? phoneText("Steps"))) × \(steps.count)")
                    .font(.subheadline).frame(minHeight: 44)
            }
            if !expanded {
                ForEach(live) { row in
                    WorkLine(board: board, step: row.step, seq: EarlierShown.seq(ofMessage: row.id), at: row.at)
                }
            }
        }.tint(.primary)
    }
}

struct WorkLine: View {
    let board: WorkBoard
    let step: WorkStep
    var seq: Int64?
    var at: Int64?
    @Environment(\.nowMs) private var fixed
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.sessionControls) private var controls

    var body: some View {
        if let group = controls?.row.many, group.call == step.call {
            AgentStep(board: board, progress: group, call: step.call).id(step.call)
        } else {
            ordinaryStep
        }
    }

    private var ordinaryStep: some View {
        let live = board.list?.live(step.call)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                MossGlyph(step.command ? .terminal : .list, size: 17)
                if step.command || step.mark == .longLabel {
                    WorkName(board: board, key: step.mark == .longLabel ? "call:" + step.call : nil, fallback: step.displayWords)
                } else if step.sends { SentWords(step: step) }
                else { Text(verbatim: Sealed.visible(step.displayWords)) }
                if live == nil && step.mark == nil && step.failed == false { MossGlyph(.checkCircle, size: 15) }
                if step.failed == true && !step.command && step.mark == nil {
                    Label(phoneText("Failed"), moss: .warning).font(.footnote)
                }
                if step.failed == nil, let at, board.conversation?.isRunning == true {
                    TimelineView(.periodic(from: .now, by: 1)) { clock in
                        let time = fixed ?? Int64(clock.date.timeIntervalSince1970 * 1000)
                        Text(ThinkingBlock.duration(max(0, time - max(0, at)))).font(.caption.monospacedDigit())
                    }
                }
            }
            .font(.subheadline).foregroundStyle(Theme.subtle).frame(minHeight: 28)
            if let seq, !EarlierShown.isShown(seq), step.looksAtPicture, board.features.contains("toolPreview") {
                LookedAt(board: board, call: step.call, after: seq)
            }
            if let live {
                Button { board.showing = .detail(live) } label: {
                    Text("View live output").underline().frame(minHeight: 44).contentShape(.rect)
                }.buttonStyle(.plain).font(.subheadline.weight(.medium)).accessibilityIdentifier("view-live-output")
            } else if let id = step.started, let row = sessions.rows.first(where: { $0.id == id }) {
                Button { controls?.openSession(row) } label: { Text(row.title ?? phoneText(row.untitled)).frame(minHeight: 44) }.buttonStyle(.plain)
            }
        }
    }
}

private struct AgentStep: View {
    let board: WorkBoard
    let progress: AgentGroup
    let call: String

    var body: some View {
        let count = phoneText("{0} running · {1} finished", progress.running, progress.finished)
        let tokens = progress.tokens.flatMap { $0 > 0 ? phoneText(" · {0} tokens", $0) : nil } ?? ""
        Button(action: board.openAgents) {
            HStack(spacing: 10) {
                MossGlyph(.agent, size: 20).foregroundStyle(Theme.subtle)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Agents").font(.body.weight(.medium))
                    Text(verbatim: count + tokens).font(.footnote.monospacedDigit()).foregroundStyle(Theme.subtle)
                }.fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                MossGlyph(.chevronRight, size: 16).foregroundStyle(Theme.subtle)
            }.frame(minHeight: 44).contentShape(.rect)
        }.buttonStyle(.plain)
        .accessibilityLabel(phoneText("Agents") + " · " + count + tokens)
        .accessibilityIdentifier("agent-step")
        .onScrollVisibilityChange(threshold: 0.1) { board.agentStep(call, visible: $0) }
        .onDisappear { board.agentStep(call, visible: false) }
    }
}

/// "Messaged an agent", and what about: a long line fades and gives way before the sentence does. The largest letters wrap instead.
private struct SentWords: View {
    let step: WorkStep
    @Environment(\.dynamicTypeSize) private var letters
    var body: some View {
        let said = step.summary.map(Sealed.visible)
        if letters.isAccessibilitySize {
            Text(verbatim: [step.displayWords, said].compactMap { $0 }.joined(separator: " · ")).fixedSize(horizontal: false, vertical: true)
        } else {
            HStack(spacing: 6) {
                Text(verbatim: step.displayWords).foregroundStyle(.primary).lineLimit(1).fixedSize().layoutPriority(1)
                if let said { Text(verbatim: said).fadesWhenLong() }
            }
            .accessibilityElement(children: .combine).accessibilityIdentifier("sent-message")
        }
    }
}

struct ProposalLine: View {
    let board: WorkBoard
    let proposal: WorkProposal
    @Environment(\.sessionControls) private var controls
    @Environment(SessionsListModel.self) private var sessions
    @State private var answering = false
    @State private var starting = false
    @State private var decided: String?
    @State private var failure = false
    private func answer(_ start: Bool) {
        guard !answering else { return }
        answering = true; starting = start; failure = false
        Task {
            defer { answering = false }
            do {
                let id = try await board.client.answerProposal(board.id, proposal: proposal.id, start: start)
                if start && id == nil { failure = true; return }
                decided = id ?? ""
                if start { await sessions.load() }
            } catch { failure = true }
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if proposal.state == "dismissed" || decided == "" {
                Text(phoneText("Not started · {0}", Sealed.visible(proposal.title))).foregroundStyle(Theme.subtle)
            } else if proposal.state == "started" || decided != nil {
                if proposal.conversation { Text("Started a session that knows this conversation").font(.footnote).foregroundStyle(Theme.subtle) }
                if let row = sessions.rows.first(where: { $0.id == (proposal.session ?? decided) }) {
                    Button { controls?.openSession(row) } label: { Text(Sealed.visible(row.title ?? proposal.title)).frame(minHeight: 44) }
                } else {
                    if !proposal.conversation { Text("Started a session").foregroundStyle(Theme.subtle) }
                    Text(Sealed.visible(proposal.title))
                }
            } else {
                Text(Sealed.visible(proposal.title)).font(.headline).accessibilityAddTraits(.isHeader)
                if let task = proposal.task {
                    Text(verbatim: Sealed.visible(task)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    if let place = proposal.whereItWorks {
                        Text(verbatim: place).font(.footnote).foregroundStyle(Theme.subtle)
                            .accessibilityValue(Sealed.visible(proposal.root ?? ""))
                    }
                    Text(phoneText(proposal.knowledge)).font(.subheadline.weight(.medium)).accessibilityIdentifier("proposal-knowledge")
                    if controls?.row.archived != true {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 16) { answers }.fixedSize(horizontal: true, vertical: false)
                            VStack(alignment: .trailing, spacing: 6) { answers }
                        }.frame(maxWidth: .infinity, alignment: .trailing).controlSize(.large).disabled(answering)
                    }
                }
                if failure { Text("Couldn’t answer. Try again.").font(.footnote) }
            }
        }.padding(16).background(.quaternary, in: RoundedRectangle(cornerRadius: 18)).tint(.primary)
    }
    @ViewBuilder private var answers: some View {
        Button("Not now") { answer(false) }.frame(minHeight: 44).accessibilityIdentifier("proposal-dismiss")
        Button { answer(true) } label: {
            Text(answering && starting ? phoneText("Starting") : phoneText("Start")).foregroundStyle(Color(uiColor: .systemBackground))
        }
        .buttonStyle(.borderedProminent).tint(Theme.accent).frame(minHeight: 44).accessibilityIdentifier("proposal-start")
    }
}

private struct WorkPanel: View {
    @Bindable var board: WorkBoard
    @Environment(SessionsListModel.self) private var sessions
    let controls: SessionControls
    let place: WorkBoard.Place
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Group {
                switch place {
                case .overview: WorkOverview(board: board, controls: controls)
                case .panels: PanelPicker(board: board, controls: controls)
                case .changes: SessionChangesList(session: board.id).navigationTitle("Changes")
                case .files: SessionFolder(session: board.id, path: "").navigationTitle("Files")
                case .library: board.library(sessions: sessions.sessions, open: controls.openSession)
                case .messages: TurnList(board: board)
                case .simulator: DevicePreviewScreen(board: board, environment: controls.row.computer)
                case .edits(let calls): TurnChangesView(board: board, calls: calls)
                case .file(let hit):
                    SessionFolder(session: board.id, path: hit.target.folder, openOnLoad: hit.target.file)
                        .navigationTitle(Sealed.visible(hit.target.file ?? hit.path))
                case .controls: WorkSettings(board: board, controls: controls)
                case .commands: CodeCommands(board: board)
                case .memory: CodingInstructions(client: board.client)
                case .plugins: PluginCatalogueScreen(client: board.client)
                case .connectors: PluginCatalogueScreen(client: board.client, connectors: true, session: board.id)
                case .voice: VoiceConversation(client: board.client, row: controls.row)
                case .folders: EmptyView()
                case .export: SessionExport(client: board.client, row: controls.row)
                case .browser: SessionBrowser(board: board, row: controls.row)
                case .terminal: SessionTerminal(board: board, row: controls.row)
                case .tasks: WorkList(board: board, controls: controls)
                case .detail(let row): WorkDetail(board: board, controls: controls, initial: row)
                }
            }
            .toolbar {
                if place.id != "panels" {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(phoneText("Panels"), moss: .panel) { board.showing = .panels }.labelStyle(.iconOnly)
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .tint(.primary)
        .modifier(WorkFileConfirmation(board: board))
        .modifier(LeavesForCard())
        .alert("Couldn’t update the session", isPresented: $board.failed) { Button("OK") {} }
    }
}

private struct WorkFileConfirmation: ViewModifier {
    let board: WorkBoard
    func body(content: Content) -> some View {
        if let kept = board.conversation?.keptFiles { content.modifier(AsksBeforeLarge(kept: kept)) }
        else { content }
    }
}

private struct TaskStatus: View {
    let row: SessionWork.Row
    @Environment(\.nowMs) private var fixed
    var body: some View {
        TimelineView(.periodic(from: .now, by: row.running && fixed == nil ? 1 : 3600)) { clock in
            let end = row.endedAt ?? fixed ?? Int64(clock.date.timeIntervalSince1970 * 1000)
            let duration = ThinkingBlock.duration(max(0, end - max(0, row.startedAt)))
            Text(row.running || row.endedAt != nil ? row.detail + " · " + duration : row.detail)
                .monospacedDigit().foregroundStyle(Theme.subtle)
        }
    }
}

struct TaskLink: View {
    let board: WorkBoard
    let controls: SessionControls
    let row: SessionWork.Row
    var body: some View {
        NavigationLink {
            WorkDetail(board: board, controls: controls, initial: row)
        } label: {
            HStack(spacing: 12) {
                MossGlyph(row.connector == true ? .plugin : row.kind == "command" ? .terminal : row.kind == "agent" ? .agent : .list, size: 20)
                    .foregroundStyle(Theme.subtle)
                VStack(alignment: .leading, spacing: 4) {
                    if row.of != nil || row.many != nil {
                        Text(verbatim: Sealed.visible(row.title)).font(.body.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                    } else {
                        WorkName(board: board, key: row.labelKey, fallback: Sealed.visible(row.title)).font(.body.weight(.medium))
                    }
                    TaskStatus(row: row).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                }
            }.frame(minHeight: 48)
        }.accessibilityIdentifier("task-" + row.id)
    }
}

struct WatchesWork: ViewModifier {
    let board: WorkBoard
    @Environment(\.scenePhase) private var scene
    func body(content: Content) -> some View {
        content.refreshable { await board.refresh() }.task(id: scene) {
            guard scene == .active else { return }
            repeat {
                await board.refresh()
                guard (board.list?.running ?? 0) > 0 else { return }
                try? await Task.sleep(for: .seconds(5))
            } while !Task.isCancelled
        }
    }
}

struct WorkList: View {
    let board: WorkBoard
    let controls: SessionControls
    var body: some View {
        List {
            if let list = board.list {
                if list.tasks.isEmpty { Text("No background tasks").foregroundStyle(Theme.subtle) }
                let active = list.top.filter(\.running), ended = list.ended
                if !active.isEmpty {
                    Section(phoneText("Running · {0}", list.running)) {
                        ForEach(active) { TaskLink(board: board, controls: controls, row: $0) }
                        if active.contains(where: \.canStop) {
                            Button("Stop all", role: .destructive) { board.stop(nil) }.disabled(board.busy)
                        }
                    }
                }
                if !ended.isEmpty {
                    Section(phoneText("Finished · {0}", list.finished)) {
                        ForEach(ended) { TaskLink(board: board, controls: controls, row: $0) }
                        Button("Clear finished") { board.change { try await board.client.clearTasks(board.id) } }.disabled(board.busy)
                    }
                }
            } else if board.asked { Text("Couldn’t load tasks") }
            else { ProgressView() }
        }
        .modifier(WatchesWork(board: board))
        .navigationTitle("Background tasks").navigationBarTitleDisplayMode(.inline)
    }
}

private struct WorkDetail: View {
    let board: WorkBoard
    let controls: SessionControls
    let initial: SessionWork.Row
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.scenePhase) private var scene
    @State private var steps: TaskSteps?
    @State private var child: WorkBoard?
    @State private var output: TaskPrint?
    @State private var visible = false
    @State private var outputFailed = false
    @State private var retry = 0

    var body: some View {
        let current = board.list?.tasks.first { $0.id == initial.id }
        let row = current ?? initial
        let running = current?.running == true
        List {
            Section {
                if row.output == true, let key = row.labelKey {
                    WorkName(board: board, key: key, fallback: phoneText("Background command")).font(.headline)
                } else { Text(verbatim: Sealed.visible(row.title)).font(.headline).textSelection(.enabled) }
                if current != nil { TaskStatus(row: row) }
                else { Text("No longer listed").foregroundStyle(Theme.subtle) }
                if let server = row.server {
                    Text(verbatim: Sealed.visible(server.url)).font(.callout.monospaced()).textSelection(.enabled)
                    Text(server.inside == true ? phoneText("Only within this session") : phoneText("On {0}", Sealed.visible(server.computer))).foregroundStyle(Theme.subtle)
                }
                if let session = row.session, let other = sessions.rows.first(where: { $0.id == session }) {
                    Button("Open session") { board.showing = nil; controls.openSession(other) }
                }
                if running && row.canStop { Button("Stop", role: .destructive) { board.stop(row.id) }.disabled(board.busy) }
            }
            if row.output == true {
                if let output, let command = output.command ?? (row.labelKey == nil ? nil : Sealed.visible(row.title)), !command.isEmpty {
                    Section(output.command == nil ? phoneText("Task title") : phoneText("Command")) { Text(verbatim: command).font(.callout.monospaced()).textSelection(.enabled) }
                }
                Section("Output") {
                    VStack(alignment: .leading, spacing: 8) {
                        if outputFailed { Button("Retry") { retry += 1 } }
                        if let output {
                            if output.cut { Text("Earlier output omitted").font(.caption).foregroundStyle(Theme.subtle) }
                            if output.text.isEmpty { Text(running ? phoneText("Waiting for output") : phoneText("No output")).foregroundStyle(Theme.subtle) }
                            else { Text(verbatim: output.text).font(.callout.monospaced()).textSelection(.enabled).accessibilityIdentifier("task-output") }
                        } else if !outputFailed { ProgressView() }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .onScrollVisibilityChange(threshold: 0.001) { visible = $0 }
                    .task(id: "\(scene == .active && visible)-\(running)-\(retry)") {
                        guard visible && scene == .active else { return }
                        outputFailed = false
                        repeat {
                            do {
                                let got = try await board.client.taskPrint(board.id, task: row.id)
                                try Task.checkCancellation()
                                output = TaskPrint(command: got.command.map(Sealed.visible), text: Sealed.visible(got.text), cut: got.cut)
                                if !running { return }
                                try await Task.sleep(for: .seconds(got.text.utf16.count > 32_000 ? 5 : 2))
                            } catch { if !Task.isCancelled { outputFailed = true }; return }
                        } while !Task.isCancelled
                    }
                }
            }
            if let steps {
                Section("Steps") {
                    if steps.more > 0 { Text(phoneText("{0} earlier steps", steps.more)).foregroundStyle(Theme.subtle) }
                    ForEach(steps.steps) { step in
                        VStack(alignment: .leading) {
                            Text(verbatim: Sealed.visible(step.title))
                            Text(phoneText(Sealed.visible(step.state.capitalized))).font(.caption).foregroundStyle(Theme.subtle)
                        }
                    }
                }
            }
            if row.many != nil {
                Section("Agents") {
                    ForEach(board.list?.agents(of: row.id) ?? []) { TaskLink(board: board, controls: controls, row: $0) }
                }
            }
            if let child, let nested = child.list, !nested.tasks.isEmpty {
                Section("Background tasks") { ForEach(nested.top) { TaskLink(board: child, controls: controls, row: $0) } }
            }
        }
        .navigationTitle(row.many == nil ? phoneText("Task") : phoneText("Many agents"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: scene) {
            guard scene == .active else { return }
            if let other = row.session, other != board.id { child = WorkBoard(other, board.client) }
            repeat {
                await board.refresh()
                if Task.isCancelled { return }
                if row.steps == true { steps = try? await board.client.taskSteps(board.id, task: row.id) }
                await child?.refresh()
                guard board.list?.tasks.first(where: { $0.id == row.id })?.running == true else { return }
                try? await Task.sleep(for: .seconds(4))
            } while !Task.isCancelled
        }
    }
}
