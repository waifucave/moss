import SwiftUI

struct CodeSessionHeader: View {
    @Environment(\.workBoard) private var board
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.codePages) private var pages
    @Environment(\.openSessionTabs) private var openTabs
    @Environment(\.openEnvironmentScreen) private var openScreen
    @Environment(\.demoExamples) private var examples
    @State private var panel: CodePanel?
    @State private var renaming = false
    @State private var title = ""
    @State private var failed = false
    @State private var refusal: String?
    @State private var finish = false
    @State private var finishing = false
    @State private var finishFailed = false
    private struct Side: Identifiable { let id = UUID(); let chat: String?; var about: String? }
    @State private var side: Side?
    @State private var moving = false
    @State private var choosingProject = false
    @State private var deleteTarget: SessionRow?
    @State private var foldering = false
    @State private var nesting = false
    @State private var opened = false
    @State private var chosen: (() -> Void)?
    @State private var menuTop: CGFloat = 0
    let session: SessionControls
    @Environment(\.openWindow) private var openWindow
    @Environment(\.supportsMultipleWindows) private var windows
    @Environment(\.ownWindows) private var ownWindows

    private func change(_ edit: SessionEdit) {
        let id = session.row.id
        Task {
            do { try await sessions.organize(id, edit) }
            catch { refusal = (error as? EnvironmentRefused)?.words; failed = true }
        }
    }

    /// Down to the message box at most; with the keyboard up, or a question in the box's place, down to the end of the screen.
    private var menuHeight: CGFloat {
        let room = messageBox() - menuTop
        return room > 320 ? room - 16 : .infinity
    }

    private func menu(_ name: String) -> [SessionMenu.Group] {
        typealias Entry = SessionMenu.Entry
        let row = session.row
        var own = [
            Entry(title: row.pinned == true ? phoneText("Unpin") : phoneText("Pin"), icon: row.pinned == true ? .unpin : .pin) { change(.pinned(row.pinned != true)) },
            Entry(title: phoneText("Rename"), icon: .pencil) {
                title = row.title ?? ""
                renaming = true
            },
        ]
        if examples == nil, session.client != nil, MoveModel.can(row) { own.append(Entry(title: phoneText("Move"), icon: .monitor) { moving = true }) }
        if board?.features.isEmpty == false, row.kind == "coding", !row.isProjectLead, !row.chat, row.sideOf == nil, row.parent == nil {
            own.append(Entry(title: phoneText("Move to project"), icon: .folder) { choosingProject = true })
        }
        if examples == nil, let branchOff, row.archived != true { own.append(Entry(title: phoneText(Branches.menu), icon: .branch, act: branchOff)) }
        if SessionNest.upper(of: row, in: sessions.rows) != nil { own.append(Entry(title: phoneText("Move to top level"), icon: .outdent) { change(.under(nil)) }) }
        if !SessionNest.places(for: row, in: sessions.rows).isEmpty { own.append(Entry(title: phoneText("Nest under"), icon: .indent) { nesting = true }) }
        own.append(Entry(title: phoneText("Copy session ID"), icon: .copy) { UIPasteboard.general.string = row.id })
        if let branch = row.branch, !branch.isEmpty {
            own.append(Entry(title: phoneText("Copy branch"), icon: .copy) { UIPasteboard.general.string = branch })
        }
        if windows, ownWindows { own.append(Entry(title: phoneText("Open in its own window"), icon: .window) { openWindow(id: CodeWindows.session, value: row.id) }) }
        if let board, board.offersPanels { own.append(Entry(title: phoneText("Export session"), icon: .share) { board.showing = .export }) }
        if row.isProjectLead { own.append(Entry(title: phoneText("Finish project"), icon: .checkCircle, off: finishing) { finish = true }) }
        // What moves a session about stands together, one press further: all of it in the one menu went on under the message box.
        own.replaceSubrange(2..., with: Entry.folded(phoneText("Organize"), icon: .layers, Array(own[2...])))
        own.append(Entry(title: phoneText("Archive"), icon: .archive, removes: true) { change(.archived(true)) })
        if sessions.offersDeletion(row) {
            own.append(Entry(title: phoneText("Delete"), icon: .trash, removes: true, off: sessions.deleting.contains(row.id)) { deleteTarget = row })
        }
        var panels: [Entry] = []
        if let openScreen, !row.computer.isEmpty {
            panels.append(Entry(title: phoneText("Screen"), icon: .monitor) { openScreen(row.computer) })
        }
        if let board, board.offersPanels {
            panels.append(Entry(title: phoneText("Overview"), icon: .panel) { board.showing = .overview })
            panels.append(Entry(title: phoneText("Go to message"), icon: .history) { board.showing = .messages })
            if board.voiceReady { panels.append(Entry(title: phoneText("Voice conversation"), icon: .voiceWave) { board.showing = .voice }) }
            if board.features.contains("simulator") {
                panels.append(Entry(title: phoneText("Device preview"), icon: .phone) { board.showing = .simulator })
            }
            panels.append(Entry(title: phoneText("Background tasks"), icon: .terminal) { board.showing = .tasks })
            panels.append(Entry(title: phoneText("Panels"), icon: .panel) { board.showing = .panels })
            if board.features.contains("terminals") { panels.append(Entry(title: phoneText("Terminal"), icon: .terminal) { board.showing = .terminal }) }
            if !board.features.isEmpty { panels.append(Entry(title: phoneText("Browser"), icon: .globe) { board.showing = .browser }) }
            if !board.features.isEmpty || board.conversation?.box?.work != nil || board.conversation?.box?.used != nil {
                panels.append(Entry(title: phoneText("Session controls"), icon: .list) { board.showing = .controls })
            }
        }
        if session.cards != nil, asksBeside || !sessions.beside.of(row.id).isEmpty { panels.insert(Entry(title: phoneText(SideAsk.menu), icon: .chat) { side = Side(chat: nil) }, at: 0) }
        if let openTabs { panels.insert(Entry(title: phoneText("Session tabs"), icon: .tabGroup, act: openTabs), at: 0) }
        // The menu's last row holds them all: twelve rows are what every iPhone but the smallest shows over the message box.
        let further = Entry.folded(phoneText("More"), icon: .more, panels)
        panels = []
        // A chat has files of its own, and no changes to a project.
        if !row.chat { panels.append(Entry(title: phoneText("Changes"), icon: .fileDiff) { panel = .changes }) }
        panels.append(Entry(title: phoneText("Files"), icon: .folder) { panel = .files })
        if examples == nil, session.client != nil, FoldersModel.can(row) { panels.append(Entry(title: phoneText("Folders"), icon: .folder) { foldering = true }) }
        panels.append(Entry(title: phoneText("Options"), icon: .gear) { panel = .options })
        panels += further
        let navigation = [Entry(title: row.chat ? phoneText("New chat") : phoneText("New session"), icon: .edit, act: session.create)]
        var steps: [Entry] = []
        if let back = session.back { steps.append(Entry(title: phoneText("Back"), icon: .arrowLeft, act: back)) }
        if let forward = session.forward { steps.append(Entry(title: phoneText("Forward"), icon: .arrowRight, act: forward)) }
        return [
            .init(id: 0, entries: navigation, beside: steps),
            .init(id: 1, title: name, entries: own),
            .init(id: 2, entries: panels),
        ]
    }

    /// Where the message box begins, on the screen; 0 where there is none.
    var messageBox: () -> CGFloat = { 0 }
    @Environment(\.dynamicTypeSize) private var letters
    /// With the largest letters the open message box needs the room over the keys, or over the photos in their place: the title keeps its name alone.
    private var nameAlone: Bool {
        letters > ComposerMetrics.fieldCap && UIDevice.current.userInterfaceIdiom == .phone && (PhotoKeys.shared.keysUp || PhotoKeys.shared.open)
    }
    let onBrowser: (() -> Void)?
    let siteIcon: String?
    var branchOff: (() -> Void)?
    var asksBeside = false

    var body: some View {
        let row = session.row, name = row.title ?? (row.chat ? phoneText(row.untitled) : phoneText("Session"))
        VStack(spacing: 8) {
        // At 3× the leading disc starts at 60 px and spans 132 px. The title
        // starts at 228 px, leaving 12 pt after the disc on every phone width.
        HStack(spacing: 12) {
            RoundButton(icon: .sidebar, label: phoneText("Sessions"), action: session.open)
                .accessibilityIdentifier("sidebar-open")
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.subheadline.weight(.semibold))
                    .modifier(ConversationTitle(endsThere: nameAlone))
                if !nameAlone {
                    Text([row.computer, row.place].filter { !$0.isEmpty }.joined(separator: " • "))
                        .font(.caption).foregroundStyle(Theme.subtle).modifier(ConversationTitle())
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            // The unfaded label has its full intrinsic width. Keep its accessibility
            // bounds inside the same column as the visible text.
            .contentShape(.accessibility, Rectangle())
            .accessibilityLabel(name)
            .accessibilityValue([row.computer, row.place].filter { !$0.isEmpty }.joined(separator: ", "))
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("session-title")
            .accessibilityShowsLargeContentViewer { Text(verbatim: name) }
            if let onBrowser {
                Button(action: onBrowser) { SiteMark(icon: siteIcon).frame(width: 44, height: 44).contentShape(.circle) }
                    .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .circle)
                    .accessibilityLabel("Browser").accessibilityIdentifier("browser-button")
            }
            Button { opened = true } label: {
                MossGlyph(.more, size: 22, weight: CodeMark.more.weight).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 44, height: 44)
                    .glassEffect(.regular.interactive(), in: .circle)
            }
            .buttonStyle(.plain).accessibilityLabel("Session actions").accessibilityIdentifier("session-more")
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { menuTop = $0 }
            .popover(isPresented: $opened, arrowEdge: .top) {
                SessionMenu(groups: menu(name), height: menuHeight) { entry in
                    chosen = entry.act
                    opened = false
                }
                .presentationCompactAdaptation(.popover)
                // Its words stand over a conversation: a bright bubble doesn't shine through them.
                .presentationBackground(Color(uiColor: .secondarySystemGroupedBackground))
                // What an entry opens is presented here too, so it waits until the menu has gone.
                .onDisappear {
                    let act = chosen
                    chosen = nil
                    act?()
                }
            }
        }
        if session.cards != nil { SideChatWaits(session: row.id) { side = Side(chat: $0) } }
        if let board {
            PendingInput(board: board, row: row)
            SessionActivity(row: row, board: board) { panel = .changes }
        }
        if let many = row.many, many.call == nil || board?.visibleAgentCall != many.call {
            Button { board?.openAgents() } label: {
                let count = [phoneText("{0} running · {1} finished", many.running, many.finished), board?.list?.commandCount]
                    .compactMap { $0 }.joined(separator: " · ")
                Text(many.tokens.map { count + phoneText(" · {0} tokens", $0) } ?? count)
                    .font(.subheadline.monospacedDigit()).frame(minHeight: 44)
            }.buttonStyle(.plain).accessibilityHint("Show background tasks")
                .accessibilityIdentifier("agent-summary")
        }
        }
        .sheet(isPresented: $foldering) { if let client = session.client { FoldersSheet(row: row, client: client) } }
        .modifier(ConfirmSessionDeletion(model: sessions, target: $deleteTarget))
        .sheet(isPresented: $choosingProject) {
            if let client = session.client { MoveIntoProject(row: row, client: client, sessions: sessions) }
        }
        .sheet(isPresented: $nesting) {
            NestSheet(places: SessionNest.places(for: row, in: sessions.rows), under: SessionNest.upper(of: row, in: sessions.rows)?.id) { change(.under($0)) }
        }
        .sheet(isPresented: $moving) {
            if let client = session.client { MoveSheet(row: row, client: client) { session.opens(.version($0, at: nil, unsent: nil)) } }
        }
        .sheet(item: $side) { item in
            if let cards = session.cards { SideChatsSheet(session: row.id, cards: cards, chat: item.chat,
                               ask: asksBeside ? session.client.map { SideAsk(session: row.id, about: item.about, client: $0) } : nil).environment(sessions) }
        }
        // Once the list that names it is there, too.
        .onChange(of: sessions.openingSideChat.flatMap { sessions.beside.session(of: $0) == row.id ? $0 : nil }, initial: true) { _, chat in
            guard let chat else { return }
            sessions.openingSideChat = nil
            side = Side(chat: chat)
        }
        .onChange(of: sessions.askingBeside?.session == row.id, initial: true) { _, asks in
            guard asks, let asking = sessions.askingBeside else { return }
            sessions.askingBeside = nil
            side = Side(chat: nil, about: asking.about)
        }
        .onChange(of: sessions.openingChanges == row.id, initial: true) { _, opens in
            guard opens else { return }
            sessions.openingChanges = nil
            panel = .changes
        }
        .onChange(of: panel) { _, value in
            if let value { pages?.panel = (row.id, value) }
            else if pages?.panel?.0 == row.id { pages?.panel = nil }
        }
        .onChange(of: pages?.panel?.1, initial: true) { _, value in
            if pages?.panel?.0 == row.id { panel = value }
        }
        .sheet(item: $panel) { item in
            CodePanelSheet(panel: item, session: row.id).environment(sessions)
        }
        .confirmationDialog("Finish project?", isPresented: $finish, titleVisibility: .visible) {
            Button("Finish and keep sessions") {
                finishing = true
                Task {
                    defer { finishing = false }
                    do { try await sessions.finishProject(row.id) }
                    catch { refusal = (error as? EnvironmentRefused)?.words; finishFailed = true }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Stop the main agent and keep every conversation. Members continue independently.")
        }
        .alert("Couldn’t finish the project", isPresented: $finishFailed) { Button("OK") {} } message: {
            if let refusal { Text(verbatim: refusal) }
            else { Text("Wait for the main agent to finish or stop it, then check the connection to its environment.") }
        }
        .alert("Rename session", isPresented: $renaming) {
            TextField("Title", text: $title)
            Button("Cancel", role: .cancel) {}
            Button("Save") { change(.title(title.trimmingCharacters(in: .whitespacesAndNewlines))) }
                .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || title.utf16.count > 200)
        }
        .alert("Couldn’t update the session", isPresented: $failed) { Button("OK") {} } message: {
            if let refusal { Text(verbatim: refusal) }
        }
        .padding(.horizontal, 20).padding(.bottom, 12)
        .accessibilityElement(children: .contain).accessibilityIdentifier("session-top")
    }
}

/// Behind a session's title: the system's soft edge alone lets a dark message through right behind the small second line.
/// The page's own colour, whole behind the words (as in a project's sessions: even a faint message behind them makes two
/// grounds of one line), and gone just below the header, inside the system's own soft edge.
struct SessionTitleGround: View {
    var body: some View {
        let page = Color(uiColor: .systemBackground)
        VStack(spacing: 0) {
            page
            LinearGradient(colors: [page, page.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 14)
        }
        .padding(.bottom, -8)
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct CodeAnswerActions: View {
    @Environment(\.workBoard) private var board
    let message: ChatMessage
    let model: ConversationModel

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) { buttons; time }.fixedSize(horizontal: true, vertical: false)
            VStack(alignment: .leading, spacing: 2) { buttons; time }
        }
        .font(.callout).foregroundStyle(Theme.answerMarks).buttonStyle(.plain)
        .padding(.top, -4)
    }

    private var time: some View {
        Text(Date(timeIntervalSince1970: Double(message.at) / 1000),
             format: .dateTime.weekday(.wide).hour().minute())
            .font(.caption).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("answer-time").allowsHitTesting(false)
    }

    // Keep each 44-point touch target, with Copy's leading edge at the edge of the page.
    private var buttons: some View {
        let third = model.canBranch(message)
        return HStack(spacing: 0) {
            Button { UIPasteboard.general.setItems([Markdown.copied(message.text)]) } label: {
                MossGlyph(.copy, size: 21).padding(.trailing, 3)
                    .frame(width: 44, height: 44, alignment: .trailing).contentShape(.rect)
            }.accessibilityLabel("Copy answer")
            ShareLink(item: message.text) {
                MossGlyph(.share, size: 21).padding(.leading, third ? 0 : 3)
                    .frame(width: 44, height: 44, alignment: third ? .center : .leading).contentShape(.rect)
            }.accessibilityLabel("Share answer")
            if third {
                Button { model.branch(from: message) } label: {
                    MossGlyph(.branch, size: 21).padding(.leading, 3)
                        .frame(width: 44, height: 44, alignment: .leading).contentShape(.rect)
                }.accessibilityLabel(phoneText(Branches.title)).accessibilityIdentifier("branch-answer")
            }
            if let board, let pins = board.pins, let seq = EarlierShown.seq(ofMessage: message.id), !EarlierShown.isShown(seq) {
                let pinned = pins.contains { $0.seq == seq }
                Button { board.pin(seq, on: !pinned) } label: {
                    MossGlyph(pinned ? .unpin : .pin, size: 19).frame(width: 44, height: 44).contentShape(.rect)
                }.accessibilityLabel(pinned ? phoneText("Unpin answer") : phoneText("Pin answer")).disabled(board.busy)
            }
            if let board, !message.coming {
                let reading = board.reader.reading == message.id
                Button { board.reader.toggle(message) } label: {
                    MossGlyph(reading ? .stop : .volume, size: 19).frame(width: 44, height: 44).contentShape(.rect)
                }.accessibilityLabel(reading ? phoneText("Stop reading") : phoneText("Read answer aloud"))
            }
        }
        .dynamicTypeSize(...ComposerMetrics.iconCap)
        .padding(.leading, -23)
    }
}
