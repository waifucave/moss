import XCTest
@testable import MossPhoneKit

@MainActor
final class SessionWorkTests: XCTestCase {
    func testJapaneseDeletionTranslatesTheQuestionButNeverItsTarget() {
        let words = PhoneWords.current
        let previous = words.choice
        defer { words.choose(previous) }
        words.choose("ja")
        var row = SessionRow(id: "Archive", computer: "Settings", title: "Delete", status: .idle, startedAt: 0, updatedAt: 1)
        let identity = "Delete\nSettings · Archive\n\n"
        XCTAssertTrue(row.deletionDescription.hasPrefix(identity + "実行中の作業は停止します。"))
        XCTAssertTrue(row.deletionDescription.hasSuffix("作業フォルダ内のファイルは残ります。この操作は取り消せません。"))
        XCTAssertEqual(row.deletionRefusal("Settings is offline, so this session can’t be deleted now."), "Settingsはオフラインのため、今はこのセッションを削除できません。")
        XCTAssertEqual(row.deletionRefusal("Check the session in your list and try again."), "一覧でセッションを確認してから、もう一度お試しください。")
        row.codingProject = CodingProject(id: row.id, name: "Settings")
        XCTAssertTrue(row.deletionDescription.contains("プロジェクトも削除されます。"))
        row.codingProject = nil
        row.chat = true
        XCTAssertTrue(row.deletionDescription.contains("このチャットのすべてのバージョンとチャット用フォルダが削除されます。"))
        XCTAssertFalse(row.deletionDescription.contains("作業フォルダ内"))
        words.choose("en")
        XCTAssertTrue(row.deletionDescription.hasPrefix(identity + "Work will stop. Messages, attachments"))
    }

    func testOnlyAConfirmedListedCodeSessionIsRemovedAndAStaleRowCannotReturn() async throws {
        let client = FakeEngineClient(scenario: .work)
        let model = SessionsListModel(client: client)
        await model.load()
        let row = try XCTUnwrap(model.rows.first { $0.id == "c3" })
        XCTAssertTrue(model.offersDeletion(row))
        var child = row; child.parent = "other"
        XCTAssertFalse(child.canDeleteFromCode)
        var side = row; side.sideOf = "other"
        XCTAssertFalse(side.canDeleteFromCode)
        var bot = row; bot.kind = "agent"; bot.bot = "alpha"
        XCTAssertFalse(bot.canDeleteFromCode)
        XCTAssertTrue(row.deletionDescription.contains(row.title ?? row.untitled))
        XCTAssertTrue(row.deletionDescription.contains(row.id))
        let old = SessionsListModel(client: FakeEngineClient(scenario: .quiet))
        await old.load()
        XCTAssertFalse(old.offersDeletion(row))
        do { _ = try await model.delete(row, confirmed: false); XCTFail("No confirmation") } catch {}
        let before = await client.deletedCodingSessions
        XCTAssertTrue(before.isEmpty)
        let others = model.rows.map(\.id).filter { $0 != row.id }
        _ = try await model.delete(row, confirmed: true)
        model.apply(.sessionChanged(row))
        XCTAssertEqual(model.rows.map(\.id), others)
        await model.load()
        XCTAssertFalse(model.sessions.contains(where: { $0.id == row.id }))
        let sent = await client.deletedCodingSessions
        XCTAssertEqual(sent, [row.id])
    }

    func testOnlyTheActiveAgentCallStaysVisibleOutsideCompletedRuns() {
        var call = ChatMessage(id: "c3#1", role: .note, text: "", at: 1)
        call.step = WorkStep(call: "split", name: "Workflow")
        XCTAssertTrue(workRows([call], agentCall: "other").isEmpty)
        for style in ["short", "standard", "all"] {
            XCTAssertEqual(workRows([call], style: style, agentCall: "split").first?.step?.call, "split")
        }
        let rows = ["earlier", "split", "later"].flatMap { id -> [ChatMessage] in
            var start = ChatMessage(id: id, role: .note, text: "", at: 1)
            start.step = WorkStep(call: id, name: "Workflow")
            var end = ChatMessage(id: id + "-result", role: .note, text: "", at: 2)
            end.step = WorkStep(call: id, name: nil, failed: false)
            return [start, end]
        }
        XCTAssertEqual(workRows(rows).count, 1)
        XCTAssertEqual(workRows(rows, agentCall: "split").map(\.id), ["earlier", "split", "later"])
    }

    func testAgentProgressFollowsTheVisibleCallAndOpensItsGroup() {
        let board = WorkBoard("c3", FakeEngineClient(scenario: .work))
        board.agentStep("first", visible: true)
        board.agentStep("next", visible: true)
        board.agentStep("first", visible: false)
        XCTAssertEqual(board.visibleAgentCall, "next")
        board.agentStep("next", visible: false)
        XCTAssertNil(board.visibleAgentCall)
        board.openAgents()
        XCTAssertEqual(board.showing?.id, "tasks")
        var group = SessionWork.Row(id: "picker", kind: "agent", title: "Check folders", state: "running",
                                    startedAt: 1, canStop: false, many: .init(running: 1, finished: 2))
        let count = phoneText("{0} running · {1} finished", 1, 2)
        XCTAssertEqual(group.detail, count)
        board.list = SessionWork(tasks: [group], running: 1, finished: 0)
        board.openAgents()
        XCTAssertEqual(board.showing?.id, "job-picker")
        group.state = "failed"
        XCTAssertEqual(group.detail, phoneText("Failed") + " · " + count)
    }

    func testOnlyAnUnambiguousRunningGroupOpensDirectly() {
        let group = SessionWork.Row(id: "group", kind: "agent", title: "Check folders", state: "running",
                                    startedAt: 1, canStop: false, many: .init(running: 1, finished: 0))
        let child = SessionWork.Row(id: "one", kind: "agent", title: "Check keys", state: "running",
                                    startedAt: 2, canStop: false, of: "group")
        var list = SessionWork(tasks: [group, child], running: 2, finished: 0)
        XCTAssertEqual(list.activeGroup, group)
        XCTAssertEqual(list.top, [group])
        XCTAssertEqual(list.agents(of: group.id), [child])
        list.tasks.append(.init(id: "other", kind: "agent", title: "Check files", state: "running",
                                startedAt: 3, canStop: false, many: .init(running: 0, finished: 0)))
        XCTAssertNil(list.activeGroup)
        list.tasks[0].state = "done"
        XCTAssertEqual(list.activeGroup?.id, "other")
    }

    func testStandardGroupsCompletedReadsAndKeepsFailuresDistinct() {
        let rows = (1...3).flatMap { n -> [ChatMessage] in
            var start = ChatMessage(id: "c3#\(n * 2)", role: .note, text: "", at: 2)
            start.step = WorkStep(call: "read-\(n)", name: "Read")
            var end = ChatMessage(id: "c3#\(n * 2 + 1)", role: .note, text: "", at: 3)
            end.step = WorkStep(call: "read-\(n)", name: nil, failed: n == 3)
            return [start, end]
        }
        XCTAssertEqual(workRows(rows).map(\.stepsTogether.count), [2, 0])
        XCTAssertEqual(workRows(rows).last?.step?.failed, true)
        XCTAssertEqual(workRows(rows, style: "all").count, 3)
        XCTAssertEqual(workRows(rows, style: "short").map { $0.step?.call }, ["read-3"])
    }

    func testAMessageToAnotherAgentSaysSoAndKeepsItsSummary() {
        let rows = workRows(SampleData.sentMessages).compactMap(\.step)
        XCTAssertEqual(rows.map(\.displayWords), ["Messaged an agent", "Messaged an agent", "Messaged an agent"])
        XCTAssertEqual(rows.map(\.summary), ["Ask how many crates of spring pears are still in the shed", nil, "Ask for the labels"])
        XCTAssertEqual(rows.map(\.failed), [false, false, true])
        let running = Array(SampleData.sentMessages.prefix(2))
        XCTAssertEqual(workRows(running, style: "all").last?.step?.displayWords, "Messaging an agent")
        let stop = ChatMessage(id: "c3#3", role: .note, text: DeliveryWords.interrupted, at: 3)
        XCTAssertEqual(workRows(running + [stop], style: "all")[1].step?.displayWords, "Messaged an agent (1 stopped)")
        // Those that follow each other share one row.
        let two = SampleData.sentMessages.filter { [2, 3, 5, 6].contains(EarlierShown.seq(ofMessage: $0.id) ?? 0) }
        XCTAssertEqual(workRows(two).map(\.stepsTogether.count), [2])
    }

    func testElapsedClockOnlyUsesALiveStartFromThisSession() {
        let row = SessionRow(id: "c3", computer: "Studio", status: .idle, startedAt: 0, updatedAt: 1)
        let chat = ConversationModel(source: .session(row), client: FakeEngineClient(scenario: .work))
        chat.apply(.statusLine(subject: "c3", line: "Working"))
        chat.apply(.turnClock(subject: "c2", at: 9))
        XCTAssertNil(chat.turnClock)
        chat.apply(.turnClock(subject: "c3", at: 10))
        XCTAssertEqual(chat.turnClock, 10)
        chat.apply(.statusLine(subject: "c3", line: nil))
        XCTAssertNil(chat.turnClock)
    }

    func testOneCodingFailureKeepsTheDetailsAndOnlyTheCompletionCanRetry() async {
        let client = FakeEngineClient(scenario: .work)
        let row = SessionRow(id: "c3", computer: "Studio", status: .idle, startedAt: 0, updatedAt: 1)
        let chat = ConversationModel(source: .session(row), client: client)
        let board = WorkBoard("c3", client)
        board.conversation = chat
        board.features = ["worktree"]
        var reason = ChatMessage.turnError(id: "c3#11", text: "Offline", at: 1)
        reason.failureDetails = "Details of this failure"
        chat.apply(.message(subject: "c3", reason))
        XCTAssertFalse(board.canRetry(reason))
        let acts = await client.acts
        XCTAssertTrue(acts.isEmpty)
        var end = ChatMessage(id: "c3#12", role: .note, text: "Error", at: 2)
        end.failedTurn = true
        chat.apply(.message(subject: "c3", end))
        XCTAssertEqual(chat.messages.map(\.id), [end.id])
        guard let failure = chat.messages.first else { return XCTFail("Missing failure") }
        XCTAssertEqual(failure.text, "Offline")
        XCTAssertEqual(failure.failureDetails, reason.failureDetails)
        XCTAssertTrue(board.canRetry(failure))
        await board.retry(failure)
        await board.retry(failure)
        let ids = await client.retries
        XCTAssertEqual(ids, ["c3"])
        reason.shortenChat = true
        XCTAssertFalse(board.canRetry(workRows([reason, end]).last!))
    }

    func testRetryNamesOnlyTheLatestIdleFailedSessionOnce() async {
        let client = FakeEngineClient(scenario: .work)
        let row = SessionRow(id: "c3", computer: "Studio", status: .idle, startedAt: 0, updatedAt: 1)
        let chat = ConversationModel(source: .session(row), client: client)
        let board = WorkBoard("c3", client)
        board.conversation = chat
        var note = ChatMessage(id: "c3#12", role: .note, text: "Error", at: 2)
        note.failedTurn = true
        chat.apply(.message(subject: "c3", note))
        XCTAssertFalse(board.canRetry(note))
        board.features = ["worktree"]
        XCTAssertTrue(board.canRetry(note))
        chat.apply(.statusLine(subject: "c3", line: "Working"))
        XCTAssertFalse(board.canRetry(note))
        chat.apply(.statusLine(subject: "c3", line: nil))
        await board.retry(note)
        await board.retry(note)
        let ids = await client.retries
        XCTAssertEqual(ids, ["c3"])
        chat.apply(.message(subject: "c3", ChatMessage(id: "c3#13", role: .user, text: "Continue", at: 3)))
        XCTAssertFalse(board.canRetry(note))
    }

    func testARefusalsWordsAreShownForThatRefusalAlone() async {
        let board = WorkBoard("c3", FakeEngineClient(scenario: .work))
        func settled() async { for _ in 0..<200 where board.busy { try? await Task.sleep(for: .milliseconds(10)) } }
        board.change { throw EnvironmentRefused(words: "This session is working.") }
        await settled()
        XCTAssertTrue(board.failed); XCTAssertEqual(board.refusal, "This session is working.")
        board.failed = false
        board.change { throw SessionPanelUnavailable() }
        await settled()
        XCTAssertTrue(board.failed); XCTAssertNil(board.refusal)
        board.fails(nil)
        XCTAssertNil(board.refusal)
    }

    func testPinsStayWhenTheyCantBeReadAgain() async {
        let client = FakeEngineClient(scenario: .work)
        let board = WorkBoard("c3", client)
        await board.readPins()
        let before = board.pins
        XCTAssertNotNil(before)
        let away = WorkBoard("c3", FakeEngineClient(scenario: .quiet))
        away.pins = before
        await away.readPins()
        XCTAssertEqual(away.pins?.map(\.seq), before?.map(\.seq))
    }

    func testATaskListFailureDoesNotTakeAwayTheTerminalOrCommands() async {
        let client = FakeEngineClient(scenario: .quiet)
        let board = WorkBoard("c3", client)
        XCTAssertFalse(board.offersPanels)
        board.features = ["terminals"]
        await board.refresh()
        XCTAssertNil(board.list)
        XCTAssertTrue(board.offersPanels)
        board.features = []
        board.list = SessionWork(tasks: [], running: 0, finished: 0)
        XCTAssertTrue(board.offersPanels)
    }

    func testLibraryFromPanelsCanReturnToTheFileSource() throws {
        let board = WorkBoard("c3", FakeEngineClient(scenario: .work))
        var selected: String?
        board.showing = .library
        let screen = board.library(sessions: SampleData.sessions) { selected = $0.id }
        XCTAssertNil(screen.session)
        let source = try XCTUnwrap(screen.sessions.first { $0.id == "c1" })
        try XCTUnwrap(screen.select)(source)
        XCTAssertEqual(selected, "c1")
        XCTAssertNil(board.showing)
        XCTAssertEqual(board.library(sessions: [], outputsOnly: true) { _ in }.session, "c3")
    }

    func testPanelsFollowFeaturesAndRememberEachTabOnce() {
        let board = WorkBoard("c3", FakeEngineClient(scenario: .work))
        board.showing = .files
        board.showing = .panels
        board.showing = .overview
        board.showing = .file(.init(path: "notes.txt", folder: false, line: nil, text: nil))
        XCTAssertEqual(board.tabs, [.files, .overview])
        XCTAssertFalse(PanelChoice.simulator.offered([]))
        XCTAssertFalse(PanelChoice.terminal.offered(["plugins"]))
        XCTAssertTrue(PanelChoice.terminal.offered(["terminals"]))
        XCTAssertEqual(Set(PanelChoice.allCases.map { $0.data.key }).count, PanelChoice.allCases.count)
    }

    func testSeveralPanelsStandSideBySideAPluginsAmongThem() async {
        let board = WorkBoard("c3", FakeEngineClient(scenario: .work))
        board.features = ["terminals", "pluginPanels"]
        await board.loadPluginPanels()
        XCTAssertEqual(board.pluginPanels.map(\.title), ["Task board", "Notes"])
        let added = WorkBoard.Place.plugin(board.pluginPanels[0])
        for place in [.files, .terminal, added] as [WorkBoard.Place] { board.showing = place }
        XCTAssertEqual(board.openTabs, [.files, .terminal, added])
        XCTAssertEqual(added.tabTitle, "Task board")
        // One that isn't offered any more stands aside until it is again.
        board.features = ["pluginPanels"]
        XCTAssertEqual(board.openTabs, [.files, added])
        board.closeTab(added)
        XCTAssertEqual(board.showing, .files)
        board.closeTab(.files)
        XCTAssertNil(board.showing)
        XCTAssertEqual(board.tabs, [.terminal])
    }

    func testWhatIsShownOverPanelsBesideTheChatLeadsBackToThem() {
        let board = WorkBoard("c3", FakeEngineClient(scenario: .work))
        board.beside = true
        board.showing = .overview
        board.showing = .commands
        XCTAssertFalse(board.shownAsTabs)
        board.leave()
        XCTAssertEqual(board.showing, .overview)
        board.leave()
        XCTAssertNil(board.showing)
        board.beside = false
        board.showing = .overview; board.showing = .commands
        board.leave()
        XCTAssertNil(board.showing)
    }

    func testAPluginsPanelIsOpenedAtThePagesSizeAndWatchedAsATab() async throws {
        XCTAssertEqual(PluginPanel.size(in: CGSize(width: 361.6, height: 90)).width, 361)
        XCTAssertEqual(PluginPanel.size(in: CGSize(width: 361.6, height: 90)).height, 280)
        let client = FakeEngineClient(scenario: .work)
        let tab = try await client.host(.openPanel("mcp-board#board", of: "c3", width: 361, height: 560))
        XCTAssertEqual(tab.title, "Task board")
        XCTAssertEqual(tab.owner, .other)
        XCTAssertEqual([tab.width, tab.height], [361, 560])
        _ = try await client.watchTab(id: tab.id, on: nil)
    }

    func testFailedCommandsComeFirstWithoutChangingTheLiveCount() async throws {
        let client = FakeEngineClient(scenario: .work)
        var index = try await client.work("c3")
        var failed = try XCTUnwrap(index.ended.first)
        let previous = index.ended.map(\.id)
        failed.state = "failed"
        let finished = SessionWork.Row(id: "done", kind: "command", title: "Complete", state: "done", startedAt: 1, endedAt: 2, canStop: false)
        index.tasks = [finished, failed] + index.tasks.filter(\.running)
        XCTAssertEqual(index.ended.map(\.id), previous + ["done"])
        XCTAssertEqual(index.activeCommands, 1)
        XCTAssertEqual(index.commandCount, "1 command")
        index.tasks = []
        XCTAssertNil(index.commandCount)
    }

    func testCodeAppearanceKeepsTheSourceAndSeparatesSavedPalettes() {
        let source = "let value = 5"
        let warm = CodeColours.coloured(source, "swift", theme: "warm")
        let cool = CodeColours.coloured(source, "swift", theme: "cool")
        XCTAssertNotEqual(warm, cool)
        XCTAssertEqual(String(warm.characters), source)
        XCTAssertEqual(CodeColours.coloured(source, "swift", theme: "plain"), AttributedString(source))
        let appearance = CodeAppearance(entries: [
            .init(id: "ui.codeTheme", section: "appearance", title: "Theme", kind: "choice", value: .text("strong")),
            .init(id: "ui.codeFont", section: "appearance", title: "Font", kind: "text", value: .text("missing-phone-font"))
        ])
        XCTAssertEqual(appearance.theme, "strong")
        XCTAssertNil(appearance.name)
    }

    func testTerminalRedrawsTheScreenAndReturnsToTheShell() {
        var t = TerminalBuffer()
        t.resize(cols: 12, rows: 4)
        t.receive(TerminalText("prompt\u{1b}[?1049h\u{1b}[?1h\u{1b}[3"))
        t.receive(TerminalText("1mfirst\u{1b}[0m\u{1b}[3;2Habc\u{1b}[2D!\u{1b}[K"))
        XCTAssertTrue(t.alternate && t.applicationKeys)
        XCTAssertEqual(t.display, "first\n\n a!")
        XCTAssertEqual(t.spans.first?.ink.foreground, .palette(1))
        t.receive(TerminalText("\u{1b}[2J\u{1b}[Hnew\u{1b}]8;;hidden\u{1b}\\"))
        XCTAssertEqual(t.display, "new")
        t.receive(TerminalText("\u{1b}[?1l\u{1b}[?1049l"))
        XCTAssertFalse(t.alternate || t.applicationKeys)
        XCTAssertEqual(t.display, "prompt")
    }

    func testSplitPatchNeverPairsAcrossContextOrDropsUnmatchedLines() {
        let rows = PatchPair.rows([
            .init(old: 1, kind: "del", text: "one"),
            .init(old: 2, kind: "del", text: "two"),
            .init(new: 1, kind: "add", text: "both"),
            .init(old: 3, new: 2, kind: "context", text: "same"),
            .init(new: 3, kind: "add", text: "three")
        ])
        XCTAssertEqual(rows.map { $0.before?.text }, ["one", "two", "same", nil])
        XCTAssertEqual(rows.map { $0.after?.text }, ["both", nil, "same", "three"])
    }

    func testActionSearchAndOlderEngineChoices() {
        XCTAssertTrue(CodeAction.commandsOnly("  > set"))
        XCTAssertTrue(CodeAction.commandsOnly("/usage"))
        XCTAssertFalse(CodeAction.commandsOnly("a/b"))
        XCTAssertEqual(CodeAction.matching("> ses new", available: []), [.newSession])
        XCTAssertFalse(CodeAction.matching(">", available: []).contains(.plugins))
        XCTAssertEqual(CodeAction.matching("plug", available: ["plugins"]), [.plugins])
        XCTAssertTrue(CodeAction.matching("/archive", available: []).isEmpty)
    }

    func testPluginListShowsAttentionBeforeMineAndFiltersByContribution() {
        let all: [HostPlugin] = [
            .init(id: "a", name: "Alpha", labels: ["Tools"]),
            .init(id: "b", name: "Beta", state: .invalid, labels: ["Tools"]),
            .init(id: "g", name: "Gamma", source: "local", labels: ["Tools", "Skills"]),
            .init(id: "t", name: "Theme", labels: ["Theme"])
        ]
        let mine = InstalledList(all, query: " ", kind: "Tools", mineFirst: true)
        XCTAssertEqual(mine.needs.map(\.id), ["b"])
        XCTAssertEqual(mine.rest.map(\.id), ["g", "a"])
        XCTAssertEqual(mine.labels.first, "Tools")
        XCTAssertEqual(InstalledList(all, query: "AMM", kind: "Skills", mineFirst: false).rest.map(\.id), ["g"])
        XCTAssertEqual(InstalledList(all, query: "", kind: "Tools", mineFirst: false).rest.map(\.id), ["a", "g"])
    }

    func testReportOpensOnlyItsNamedAvailableConversation() {
        var source = SessionRow(id: "child", computer: "Studio", status: .idle, startedAt: 0, updatedAt: 1)
        let report = ChatMessage.report(id: "p#1", title: "From another session", text: "Done", at: 1, session: "child")
        let agent = AgentReport.message(id: "p#2", backend: nil, text: "Done", at: 2, agent: "child")
        XCTAssertEqual(report.reportSource(in: [source], current: "p")?.id, source.id)
        XCTAssertEqual(agent?.reportSource(in: [source], current: "p")?.id, source.id)
        XCTAssertNil(report.reportSource(in: [source], current: "child"))
        source.archived = true
        XCTAssertNil(report.reportSource(in: [source], current: "p"))
        let task = SessionRow(id: "child", kind: "side-thread", computer: "Studio", status: .idle, startedAt: 0, updatedAt: 1, backend: "fork")
        XCTAssertNil(report.reportSource(in: [task], current: "p"))
    }

    func testConnectorResultFinishesItsCallAndAlwaysShowsItsPage() {
        var call = ChatMessage(id: "c", role: .note, text: "", at: 1)
        call.step = WorkStep(call: "one", name: "Walks")
        var result = ChatMessage(id: "r", role: .agent, text: "", at: 2)
        result.step = WorkStep(call: "one", name: nil, failed: false, edited: true)
        result.page = SentPage(call: "one", from: "")
        for style in ["standard", "all", "short"] {
            let rows = workRows([call, result], style: style)
            XCTAssertEqual(rows.compactMap(\.page).map(\.call), ["one"])
            XCTAssertEqual(rows.last?.changedCalls, ["one"])
            XCTAssertNil(rows.last?.step)
            if style != "short" { XCTAssertEqual(rows.first?.step?.failed, false) }
        }
    }

    func testLibraryFiltersAndSortsOnTheEnvironmentBeforePaging() async {
        let client = FakeEngineClient(scenario: .keptFiles)
        let files = (1...65).map { n in
            LibraryItem(id: "f\(n)", name: "Note \(n)", kind: "document", at: Int64(66 - n), on: "Studio", session: "s1")
        }
        await client.setLibrary(files + [.init(id: "other", name: "A", kind: "document", at: 1, on: "Studio", session: "s2")])
        let model = LibraryModel(client: client, session: "s1")
        model.ask.sort = .oldest
        await model.load()
        XCTAssertEqual(model.items.first?.id, "f65")
        XCTAssertEqual(model.items.count, 60)
        await model.more()
        XCTAssertEqual(model.items.last?.id, "f1")
        XCTAssertEqual(model.items.count, 65)
        model.ask.kinds = ["picture"]
        await model.load()
        XCTAssertTrue(model.items.isEmpty)
        XCTAssertFalse(model.hasMore)
    }

    func testCodeSettingsSnapshotExcludesSecretsUnknownControlsAndBotSettings() throws {
        let document = try CodeConfiguration(entries: [
            .init(id: "showLabels", section: "coding", title: "Labels", kind: "toggle", value: .bool(true)),
            .init(id: "hidden", section: "keys", title: "Hidden", kind: "secret", set: true),
            .init(id: "unhandled", section: "other", title: "Unknown", kind: "custom", value: .text("ignored")),
            .init(id: "botsOnly", section: "look", title: "Bots only", apps: ["moss"], kind: "text", value: .text("ignored"))
        ])
        let values = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(document.text.utf8)) as? [String: Bool])
        XCTAssertEqual(values, ["showLabels": true])
    }

    func testEffortHelpOnlyExplainsRecognisedChoices() {
        XCTAssertNotNil(ModelEffortSheet.explanation("high"))
        XCTAssertEqual(ModelEffortSheet.explanation("provider-specific"), phoneText("Higher effort gives the model more time to reason and may use more tokens."))
    }

    func testOnlyFinishedSuccessfulCommandsFoldTogether() {
        func step(_ n: Int, result: Bool? = nil) -> ChatMessage {
            var message = ChatMessage(id: "c3#\(n)", role: .note, text: "", at: Int64(n))
            message.step = WorkStep(call: "t\(n)", name: result == nil ? "Bash" : nil, failed: result)
            return message
        }
        let messages = [step(1), step(1, result: false), step(2), step(2, result: false), step(3), step(3, result: true), step(4)]
        let rows = workRows(messages)
        XCTAssertEqual(rows.map(\.stepsTogether.count), [2, 0, 0])
        XCTAssertEqual(workRows(messages, style: "all").count, 4)
        XCTAssertEqual(rows[1].step?.failed, true)
        XCTAssertNil(rows[2].step?.failed)
    }

    func testSimulatorTouchesUseThePictureAndIgnoreTheMargins() {
        let map = SimulatorGeometry(image: CGSize(width: 400, height: 800), view: CGSize(width: 500, height: 500))
        XCTAssertNil(map.point(CGPoint(x: 100, y: 200)))
        XCTAssertEqual(map.point(CGPoint(x: 250, y: 125)), CGPoint(x: 0.5, y: 0.25))
    }

    func testReadOnlySimulatorPicturesHandleFragmentedDescriptionsAndFrames() throws {
        var frames = SimulatorFrames()
        let config: [UInt8] = [1, 100, 0, 30, 255, 225, 0, 2, 103, 1, 1, 0, 2, 104, 2]
        XCTAssertEqual(try frames.add(Data([0, 0, 0])), [])
        XCTAssertEqual(try frames.add(Data([16, 1] + config + [0, 0, 0, 7, 2, 0])), [])
        let result = try frames.add(Data([0, 0, 2, 101, 3]))
        XCTAssertEqual(result, [.picture(Data([0, 0, 0, 1, 103, 1, 0, 0, 0, 1, 104, 2, 0, 0, 0, 1, 101, 3]), key: true)])
        XCTAssertThrowsError(try frames.add(Data([255, 255, 255, 255])))
    }

    func testLibraryPagesKeepSourceSeparateAndDrawBoardAndTableWordsAsText() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        func open(_ ext: String, _ text: String) throws -> MadeContent {
            let file = directory.appendingPathComponent("Example." + ext)
            try Data(text.utf8).write(to: file)
            return try MadeContent.open(file)
        }
        let table = try open("datapage", #"{"version":1,"columns":["Tasks"],"rows":[["<item>"],[2]]}"#)
        XCTAssertTrue(table.preview.contains("&lt;item&gt;"))
        XCTAssertTrue(table.text.contains("<item>"))
        let board = try open("whiteboard", #"{"version":1,"items":[{"kind":"note","id":"a","text":"One & two","x":0,"y":0,"w":150,"h":60}],"arrows":[]}"#)
        XCTAssertTrue(board.preview.contains("One &amp; two"))
        XCTAssertTrue(board.preview.contains("viewBox="))
        let page = try open("html", "<h1>A report</h1>")
        let drawing = try open("svg", "<svg><text>Example</text></svg>")
        XCTAssertTrue(drawing.preview.contains("data:image/svg+xml;base64,"))
        XCTAssertFalse(drawing.preview.contains("<text>Example</text>"))
        XCTAssertEqual(drawing.text, "<svg><text>Example</text></svg>")
        XCTAssertTrue(page.preview.contains("default-src 'none'"))
        XCTAssertEqual(page.text, "<h1>A report</h1>")
        XCTAssertThrowsError(try open("whiteboard", "{}"))
        let original = directory.appendingPathComponent("Demo.swift")
        try Data("a🪴🎨b".utf8).write(to: original)
        var at: Int? = 0, text = ""
        while let offset = at {
            let page = try CodeTextPage.read(original, at: offset, limit: 4)
            text += page.text
            at = page.next
        }
        XCTAssertEqual(text, "a🪴🎨b")
    }

    func testReminderUsesExactUTF16QuestionEvenWhenItOccursTwice() {
        let start = "🌱 Which one?\n" + String(repeating: "A long paragraph. ", count: 100)
        let q = InputQuestion(seq: 1, start: Int64(start.utf16.count), end: Int64(start.utf16.count + 10))
        let passage = QuestionPassage(q, in: start + "Which one? Then we can start.")
        XCTAssertEqual(passage?.before, start)
        XCTAssertEqual(passage?.question, "Which one?")
        XCTAssertEqual(passage?.after, " Then we can start.")
        XCTAssertNil(QuestionPassage(q, in: "short"))
    }

    func testPlaceHistoryReturnsToSheetsAndTabsWithoutReplayingAnAction() throws {
        var trail = SessionTrail()
        trail.open(.home); trail.open(.canvas); trail.open(.library); trail.open(.canvas)
        let ahead = try XCTUnwrap(trail.destination(1, among: []))
        XCTAssertEqual(ahead.place, .library)
        trail.go(to: ahead.index)
        trail.open(.settings([.phone])); trail.open(.settings([.phone, .about]))
        XCTAssertEqual(trail.destination(-1, among: [])?.place, .settings([.phone]))
        trail.open(.settings([.phone])); trail.open(.notices)
        XCTAssertNil(trail.destination(1, among: []))
    }

    func testSessionHistorySkipsArchivedSessionsAndDropsForwardAfterAnotherChoice() throws {
        var trail = SessionTrail()
        var rows = ["a", "b", "c", "d"].map { SessionRow(id: $0, computer: "Studio", status: .idle, startedAt: 0, updatedAt: 1) }
        trail.open(.session("a")); trail.open(.session("b")); trail.open(.session("c"))
        rows[1].archived = true
        let earlier = try XCTUnwrap(trail.destination(-1, among: rows))
        XCTAssertEqual(earlier.place, .session("a"))
        trail.go(to: earlier.index); trail.open(earlier.place)
        XCTAssertEqual(trail.destination(1, among: rows)?.place, .session("c"))
        trail.open(.session("d"))
        XCTAssertNil(trail.destination(1, among: rows))
    }

    /// (That it ended is the conversation's quiet line, `QuietLinesTests`.)
    func testATaskThatEndsMovesInTheListWithoutFetchingItsOutput() async throws {
        let client = FakeEngineClient(scenario: .work)
        let board = WorkBoard("c3", client)
        await board.refresh()
        XCTAssertEqual(board.list?.ended.contains { $0.id == "tests" }, false)
        _ = try await client.stopTask("c3", task: "tests")
        await board.refresh()
        XCTAssertEqual(board.list?.ended.contains { $0.id == "tests" }, true)
        let count = await client.outputReads
        XCTAssertEqual(count, 0)
    }

    func testTurnEditsStayWithAnAnswerAndRequestedFilesStayInTheSession() {
        let first = ChatMessage(id: "c3#1", role: .user, text: "Check it.", at: 1)
        var result = ChatMessage(id: "c3#2", role: .note, text: "", at: 2)
        result.step = WorkStep(call: "write", name: nil, failed: false, edited: true)
        let reply = ChatMessage(id: "c3#3", role: .agent, text: "Changed.", at: 3)
        let next = ChatMessage(id: "c3#4", role: .user, text: "Next.", at: 4)
        let rows = workRows([first, result, reply, next])
        XCTAssertEqual(rows.map(\.changedCalls), [[], ["write"], []])
        let request = SessionRequest(n: 1, what: "file", path: "home/Studio/shop/lib/index.ts", url: nil, tab: nil)
        XCTAssertEqual(request.file(in: "home/Studio/shop")?.target.folder, "lib")
        XCTAssertNil(request.file(in: "home/Studio/other"))
        var row = SessionRow(id: "c3", computer: "Studio", status: .idle, startedAt: 0, updatedAt: 1)
        row.pulls = [.init(number: 7, repo: "team/shop", state: "open", checks: "passed")]
        XCTAssertEqual(row.pullSummary, "PR #7 · Open · Checks passed")
    }

    func testSessionFileSearchAndCreatingABlankFromLibrary() async throws {
        let client = FakeEngineClient(scenario: .work)
        let result = try await client.findFiles(session: "c3", query: "delay", mode: "content", cursor: nil)
        let first = try XCTUnwrap(result.hits.first)
        XCTAssertEqual(first.target.folder, "Sources")
        XCTAssertEqual(first.target.file, "Retry.swift")
        XCTAssertEqual(first.line, 1)
        let model = LibraryModel(client: client)
        let newFile = try await model.create("Roadmap", format: "pptx")
        XCTAssertTrue(model.items.contains { $0.id == newFile.id && $0.name == "Roadmap.pptx" && $0.own })
    }

    func testPluginRequestsIncludeTheExactSourceAndConfirmation() throws {
        let install = HostRequest<CatalogueInstall>.install(.index("notes", url: "https://example.com/index", version: "1.1.0"))
        let p = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(install.params.utf8)) as? [String: [String: String]])
        XCTAssertEqual(p["source"], ["from": "index", "id": "notes", "index": "https://example.com/index", "version": "1.1.0"])
        let installResult = try install.answer(#"{"id":"notes","state":"waiting","card":"confirm"}"#, visible: { $0 })
        XCTAssertEqual(installResult.card, "confirm")
        for request in [HostRequest<HostOutcome>.signOut("notes", index: 1), .removeIndex("https://example.com/index")] {
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(request.params.utf8)) as? [String: Any])
            XCTAssertEqual(body["card"] as? Bool, true)
            XCTAssertEqual(try request.answer(#"{"applied":false,"card":"pending"}"#, visible: { $0 }), .card("pending"))
        }
        XCTAssertNil(PluginCatalogueScreen.address("file:///folder"))
        XCTAssertNotNil(PluginCatalogueScreen.address("https://example.com/index"))
        let row = try HostRequest<PluginInfo>.pluginDetails("notes").answer(#"{"plugin":{"id":"notes","name":{"en":"Notes"},"scope":"agents","source":"index","version":"1.0.0","enabled":true,"pinned":false}}"#, visible: { $0 })
        XCTAssertEqual(row.name.text, "Notes")
        XCTAssertEqual(row.scope, "agents")
    }

    func testProposedSessionKeepsItsPlaceAndBothOutcomesAreHandled() async throws {
        var proposed = ChatMessage(id: "c3#8", role: .note, text: "", at: 20)
        proposed.proposal = WorkProposal(id: "offer", state: "open", title: "Check changes", task: "Review the patch.", root: "home/Studio/shop", session: nil, worktree: true, conversation: true)
        XCTAssertEqual(proposed.proposal?.knowledge, "Knows this conversation")
        XCTAssertEqual(proposed.proposal?.whereItWorks, "shop on Studio · New worktree")
        let fresh = WorkProposal(id: "other", state: "open", title: "Check", task: "Review.", root: nil, session: nil, worktree: false)
        XCTAssertEqual(fresh.knowledge, "Knows only its task")
        let client = FakeEngineClient(scenario: .work)
        let opened = try await client.answerProposal("c3", proposal: "offer", start: true)
        XCTAssertEqual(opened, "c1")
        var receipt = ChatMessage(id: "c3#15", role: .note, text: "", at: 30)
        receipt.proposal = WorkProposal(id: "offer", state: "started", title: "Check changes", task: nil, root: nil, session: opened, worktree: false)
        let lines = workRows([proposed, receipt])
        XCTAssertEqual(lines.count, 1)
        XCTAssertEqual(lines.first?.id, proposed.id)
        XCTAssertEqual(lines.first?.proposal?.session, "c1")
        XCTAssertTrue(lines.first?.proposal?.conversation == true)
        let declined = try await client.answerProposal("c3", proposal: "other", start: false)
        XCTAssertNil(declined)
    }

    func testCodingScheduleEditsAndRunControlsAreSeparate() async throws {
        var draft = CodeScheduleDraft()
        draft.name = "Review"
        draft.computer = "Studio"
        draft.root = "home/Studio/shop"
        draft.instructions = "Review the changes"
        draft.model = "first"
        let client = FakeEngineClient(scenario: .work)
        let saved = try await client.saveSchedule(draft, editing: nil)
        let page = try await client.codeSchedule(saved)
        draft.model = ""
        let data = try draft.request(editing: page)
        let p = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let fields = try XCTUnwrap(p["patch"] as? [String: Any])
        XCTAssertEqual(Array(fields.keys), ["model"])
        XCTAssertTrue(fields["model"] is NSNull)
        _ = try await client.scheduleAction(saved, .pause(true))
        let started = try await client.scheduleAction(saved, .run)
        let active = try await client.codeSchedule(saved)
        XCTAssertTrue(active.routine.paused)
        XCTAssertEqual(active.routine.running, started)
        _ = try await client.scheduleAction(saved, .stop)
        let stopped = try await client.codeSchedule(saved)
        XCTAssertNil(stopped.routine.running)
        _ = try await client.scheduleAction(saved, .remove)
        let left = try await client.codeSchedules()
        XCTAssertTrue(left.routines.isEmpty)
    }

    func testProjectEditsAreFieldSpecificAndOpeningAMemberIsSeparateFromMovingIt() async throws {
        let client = FakeEngineClient(scenario: .work)
        let projects = try await client.codeProjects()
        let original = try XCTUnwrap(projects.projects.first)
        var changed = original
        changed.goal = "Prepare the next version"
        let data = try changed.patch(from: original)
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(sent["patch"] as? [String: String], ["goal": "Prepare the next version"])
        try await client.editProject(original, to: changed)
        let page = try await client.codeProject(original.id)
        XCTAssertEqual(page.project.goal, changed.goal)
        XCTAssertFalse(page.suggestions.isEmpty)
        try await client.openMember(original.id, session: "c3")
        try await client.moveMember("c1", to: original.id)
        let group = try await client.codeProject(original.id)
        XCTAssertTrue(group.sessions.contains { $0.id == "c1" })
        try await client.moveMember("c1", to: nil)
        let ungrouped = try await client.codeProject(original.id)
        XCTAssertFalse(ungrouped.sessions.contains { $0.id == "c1" })
        try await client.saveInstructions(project: original.root, note: nil, text: "Use the project conventions.")
        let global = try await client.instructionText(project: nil, note: nil)
        XCTAssertEqual(global, "")
    }

    func testSessionMarkdownContainsMessagesAndStepTitlesOnly() throws {
        let row = SessionRow(id: "c3", computer: "Studio", status: .idle, startedAt: 0, updatedAt: 1)
        var call = ChatMessage(id: "c3#1", role: .note, text: "hidden arguments", at: 1)
        call.step = WorkStep(call: "one", name: "Read")
        var result = ChatMessage(id: "c3#2", role: .note, text: "hidden result", at: 2)
        result.step = WorkStep(call: "one", name: nil, failed: true)
        var back = ChatMessage(id: "c3#3", role: .user, text: "hidden message", at: 3)
        back.delivery = .takenBack
        let thought = ChatMessage(id: "c3#4", role: .thinking, text: "hidden reasoning", at: 4)
        var answer = ChatMessage(id: "c3#5", role: .agent, text: "Finished the work", at: 5)
        answer.files = [.init(n: 1, name: "folder/report.pdf", picture: false, state: "ok", preview: "hidden preview")]
        let export = SessionDocument(row: row, messages: [call, result, back, thought, answer])
        XCTAssertTrue(export.text.contains("Read (failed)"))
        XCTAssertTrue(export.text.contains("Finished the work"))
        XCTAssertTrue(export.text.contains("report.pdf"))
        XCTAssertFalse(export.text.contains("folder/"))
        XCTAssertFalse(export.text.contains("hidden"))
    }

    func testSuggestionsAndShortcutsStayScopedToTheSession() async throws {
        let client = FakeEngineClient(scenario: .work)
        let prompts = try await client.nextMessages("c3")
        let other = try await client.nextMessages("c1")
        XCTAssertEqual(prompts.count, 2)
        XCTAssertTrue(other.isEmpty)
        let box = MessageBox(folders: [])
        var offers = ComposerOffers()
        offers.plans = true
        let commands = SlashCommands.all(box: box, offers: offers, sideChat: false, work: true, startOver: true, rewind: true).map(\.name)
        XCTAssertTrue(["copy", "export", "environment", "add-dir", "plan", "clear", "rewind", "help"].allSatisfy(commands.contains))
        let side = SlashCommands.all(box: box, offers: offers, sideChat: true, work: true, startOver: true, rewind: true)
        XCTAssertFalse(side.contains { $0.name == "clear" || $0.name == "export" })
    }

    func testTerminalReadsOnlyItsOwnTabAndEndsOnClose() async throws {
        let client = FakeEngineClient(scenario: .work)
        let tab = try await client.openTerminal("c3", on: "Studio", cols: 80, rows: 24)
        let (first, stream) = try await client.watchTerminal("c3", tab: tab)
        XCTAssertEqual(first.data, "$ ")
        try await client.terminalAction("c3", tab: tab, .resize(cols: 60, rows: 15))
        try await client.terminalAction("c3", tab: tab, .write("hello\r", paste: false))
        try await client.terminalAction("c3", tab: tab, .close)
        var output = ""
        for await part in stream { output += part.data }
        XCTAssertEqual(output, "hello\r\n$ ")
        do {
            _ = try await client.watchTerminal("c3", tab: tab)
            XCTFail("Closed terminal was still available")
        } catch is SessionPanelUnavailable {}
    }

    func testTerminalShowsOnlyTextAndChecksTheExactFencedLine() {
        var output = TerminalBuffer()
        output.receive(TerminalText("\u{1B}[32mRunning\rDone\u{1B}[K\r\n\u{1B}]0;hidden"))
        output.receive(TerminalText("title\u{7}reax\u{8}d"))
        XCTAssertEqual(output.display, "Done\nread")
        var message = ChatMessage(id: "c3#17", role: .bot, text: "🪴\n~~~sh\necho abc\n~~~\n", at: 0)
        let found = ReplyCommand.choices(message)
        XCTAssertEqual(found.map(\.at), [3])
        XCTAssertEqual(found.map(\.seq), [17])
        XCTAssertEqual(found.map(\.line), ["echo abc"])
        for bad in ["echo\u{202e} abc", "echo a\necho b", "a\u{00AD}b", "   "] {
            message.text = "~~~sh\n\(bad)\n~~~"
            XCTAssertTrue(ReplyCommand.choices(message).isEmpty)
        }
    }

    func testSessionPageUsesTheRemoteTabAndOnlyWebAddresses() async throws {
        XCTAssertNil(SessionBrowser.webAddress("file:///example.html"))
        XCTAssertNil(SessionBrowser.webAddress("about:blank"))
        let url = try XCTUnwrap(SessionBrowser.webAddress(" https://example.com/ "))
        let client = FakeEngineClient(scenario: .work)
        let tab = try await client.openPage("c3", url: url)
        XCTAssertEqual(tab.owner, .session("c3"))
        XCTAssertEqual(tab.url, "https://example.com/")
    }

    func testMessageSearchOpensTheMatchingStepAndOlderMessagesAreSeparate() async throws {
        let client = FakeEngineClient(scenario: .work)
        let result = try await client.findSessions("12 tests passed")
        XCTAssertEqual(result.hits.first(where: { $0.session == "c3" })?.seq, 4)
        let earlier = try await client.earlierSessions("keyboard", cursor: nil)
        let old = try XCTUnwrap(earlier.sessions.first)
        let messages = try await client.earlierMessages(old.id, cursor: nil)
        XCTAssertEqual(messages.events.count, old.messages)
        let totals = try await client.usageTotals(on: nil, from: 0, to: SampleData.now, group: "source", bot: nil)
        XCTAssertNil(totals.groups.first?.costUsd)
        XCTAssertEqual(totals.groups.first?.outputTokens, 444_000)
        let own = try await client.usageTotals(on: nil, from: 0, to: SampleData.now, group: "kind", bot: "alpha")
        XCTAssertEqual(own.groups.map(\.key), ["-", "own", "service:Voice"])
    }

    func testCompareAndMarkTheSameRevision() async throws {
        let client = FakeEngineClient(scenario: .work)
        let result = try await client.compare("c3", base: "release", target: "last commit")
        XCTAssertEqual(result.base, "release")
        XCTAssertEqual(result.target, "last commit")
        let file = try XCTUnwrap(result.files.first)
        let mark = try XCTUnwrap(file.mark)
        try await client.repositoryAction("c3", .seen(path: file.path, mark: mark, seen: true))
        let read = try await client.changes(session: "c3")
        XCTAssertEqual(read.files.first?.seen, true)
        let preview = try await client.restorePreview("c3", point: "first")
        XCTAssertEqual(preview.files.first?.path, file.path)
        try await client.repositoryAction("c3", .restore(point: "first", now: preview.now))
        do {
            try await client.repositoryAction("c3", .restore(point: "first", now: "earlier"))
            XCTFail("An outdated preview cannot be used")
        } catch is SessionPanelUnavailable {}
    }

    func testSessionControlsAreReadBackAndHiddenWhereUnavailable() async throws {
        let client = FakeEngineClient(scenario: .work)
        let old = try JSONDecoder().decode(MessageBox.self, from: Data(#"{"joins":false,"compacts":false,"commands":[],"waiting":[]}"#.utf8))
        XCTAssertNil(old.work)
        let names = SlashCommands.all(box: old, offers: .init(), sideChat: false).map(\.name)
        XCTAssertFalse(names.contains("tasks"))
        XCTAssertFalse(names.contains("terminal"))
        XCTAssertTrue(SlashCommands.all(box: old, offers: .init(), sideChat: false, work: true, terminal: true).contains { $0.name == "terminal" })
        try await client.changeWork("c3", .many(true))
        try await client.changeWork("c3", .style("Brief"))
        try await client.changeWork("c3", .compactAt(64000))
        let now = try await client.messageBox(session: "c3")
        XCTAssertEqual(now.work?.manyAgents?.on, true)
        XCTAssertEqual(now.work?.style?.now, "Brief")
        XCTAssertEqual(now.work?.compactAt?.size, 64000)
        let actions = SlashCommands.all(box: now, offers: .init(), sideChat: false, work: true).map(\.name)
        XCTAssertTrue(["tasks", "agents", "context", "output-style"].allSatisfy(actions.contains))
        let id = try await client.beginPrivate(computer: "Studio", model: nil, effort: nil)
        let chats = try await client.phoneControls().privateChats
        let listed = try await client.sessions()
        XCTAssertEqual(chats, [id])
        XCTAssertFalse(listed.contains { $0.id == id })
        try await client.endPrivate(id)
        let closed = try await client.phoneControls().privateChats
        XCTAssertTrue(closed.isEmpty)
    }

    func testReadAndGroupingEditsUseOnlyTheirOwnField() throws {
        let encoder = JSONEncoder()
        XCTAssertEqual(String(decoding: try encoder.encode(SessionEdit.label(nil)), as: UTF8.self), #"{"label":null}"#)
        XCTAssertEqual(String(decoding: try encoder.encode(SessionEdit.unread), as: UTF8.self), #"{"unread":true}"#)
        XCTAssertEqual(String(decoding: try encoder.encode(SessionEdit.transcript("all")), as: UTF8.self), #"{"transcript":"all"}"#)
        var tool = ChatMessage(id: "c3#1", role: .note, text: "", at: 1)
        tool.step = WorkStep(call: "read", name: "Read")
        XCTAssertTrue(workRows([tool]).isEmpty)
        XCTAssertEqual(workRows([tool], style: "all"), [tool])
    }

    func testWorktreeUsesTheSelectedRepositoryAndResetsWhenTheFolderChanges() async throws {
        let client = FakeEngineClient(scenario: .work)
        let start = NewSessionModel(client: client, computer: "Studio")
        await start.load()
        let page = try await client.startDirectory(on: "Studio", root: "home/Studio/shop")
        start.choose(page, worktree: true, base: "release")
        start.typedFolder = "tools"
        XCTAssertFalse(start.worktree)
        XCTAssertNil(start.base)
        start.choose(page, worktree: true, base: "release")
        let id = await start.start()
        XCTAssertNotNil(id)
        let made = await client.started.last
        XCTAssertEqual(made?.root, page.root)
        XCTAssertEqual(made?.base, "release")
        XCTAssertEqual(made?.worktree, true)
        let clone = try await client.clone(on: "Studio", repo: "sample/shop")
        let result = try await client.cloneStatus(on: "Studio", id: clone)
        XCTAssertEqual(result.folder?.root, "home/Studio/MOSS/shop")
        try await client.stopClone(on: "Studio", id: clone)
        let stopped = try await client.cloneStatus(on: "Studio", id: clone)
        XCTAssertEqual(stopped.state, "stopped")
    }

    func testOlderEngineOffersNoListAndWorkReadsNoOutputUntilOpened() async throws {
        let old = WorkBoard("c3", FakeEngineClient(scenario: .quiet))
        await old.refresh()
        XCTAssertNil(old.list)
        let client = FakeEngineClient(scenario: .work)
        let board = WorkBoard("c3", client)
        await board.refresh()
        let list = try XCTUnwrap(board.list)
        XCTAssertEqual(list.live("watch")?.id, "tests")
        XCTAssertNil(list.live("unrelated"))
        let reads = await client.outputReads
        XCTAssertEqual(reads, 0)
        let output = try await client.taskPrint("c3", task: "tests")
        XCTAssertTrue(output.command?.hasSuffix("--reporter verbose") == true)
        XCTAssertTrue(output.text.contains("12 passed"))
        let stopped = try await client.stopTask("c3", task: "tests")
        XCTAssertEqual(stopped, 1)
        await board.refresh()
        XCTAssertNil(board.list?.live("watch"))
        XCTAssertEqual(board.list?.running, 1)
        try await client.clearTasks("c3")
        await board.refresh()
        XCTAssertEqual(board.list?.tasks.map(\.id), ["review"])
    }

    func testOnlyRunningOutputWithAnExactStepGetsALink() throws {
        let text = #"{"tasks":[{"id":"a","kind":"command","state":"running","title":"One","step":"s","canStop":false,"failed":0,"startedAt":1}],"running":1,"finished":0}"#
        var list = try JSONDecoder().decode(SessionWork.self, from: Data(text.utf8))
        XCTAssertNil(list.live("s"))
        list.tasks[0].output = true
        XCTAssertEqual(list.live("s")?.id, "a")
        list.tasks[0].endedAt = 3
        XCTAssertNil(list.live("s"))
    }

    func testStartReportsOnlyWhatWasConfirmedAndFoldsAPagedResult() {
        func message(_ name: String?, _ failed: Bool?, _ mark: WorkStep.Mark?) -> ChatMessage {
            var row = ChatMessage(id: name == nil ? "s#2" : "s#1", role: .note, text: "", at: 1)
            row.step = WorkStep(call: "one", name: name, failed: failed, mark: mark)
            return row
        }
        let call = message("Sessions", nil, .starting)
        XCTAssertEqual(workRows([call]).first?.step?.words, "Starting a session")
        let failed = message(nil, true, nil)
        XCTAssertTrue(workRows([failed]).isEmpty)
        XCTAssertEqual(workRows([call, failed]).map { $0.step?.words }, ["Couldn't start a session"])
        XCTAssertEqual(workRows([call, message(nil, false, nil)]).first?.step?.words, "Tried to start a session")
        XCTAssertEqual(workRows([call, message(nil, false, .started("s2"))]).first?.step?.started, "s2")
        XCTAssertEqual(workRows([call, message(nil, true, .unsent)]).first?.step?.words, "Couldn't send the task to the new session")
        XCTAssertEqual(workRows([call, message(nil, true, .stopped)]).first?.step?.words, "Tried to start a session (1 stopped)")
    }

    func testOverviewKeepsTheChosenPositions() {
        XCTAssertEqual(OverviewOrder.sections(""), OverviewOrder.names)
        XCTAssertEqual(OverviewOrder.keepingUnknown("tasks,other,environment", in: OverviewOrder.names), "environment,other,agents,connectors,outputs,changes,pins,tasks")
        XCTAssertEqual(OverviewOrder.sections("tasks,environment,unknown,tasks"), ["tasks", "environment", "agents", "connectors", "outputs", "changes", "pins"])
    }
}
