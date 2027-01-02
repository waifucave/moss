import SwiftUI
import XCTest
@testable import MossPhoneKit

/// Polls until the condition holds (the bar's models hear the engine on their own tasks).
@MainActor
func barEventually(_ what: String, timeout: Double = 8, file: StaticString = #filePath, line: UInt = #line, _ cond: @MainActor () -> Bool) async {
    let end = Date().addingTimeInterval(timeout)
    while Date() < end {
        if cond() { return }
        try? await Task.sleep(for: .milliseconds(10))
    }
    XCTFail("timed out waiting for: \(what)", file: file, line: line)
}

@MainActor
func makeBar(_ scenario: FakeEngineClient.Scenario = .tabBar, store: BarStore = MemoryBarStore(), computer: String = "Studio") async -> (FakeEngineClient, SessionsListModel, TabBarModel) {
    let c = FakeEngineClient(scenario: scenario)
    let list = SessionsListModel(client: c)
    let bar = TabBarModel(client: c, sessions: list, store: store, computer: computer)
    await bar.start()
    return (c, list, bar)
}

@MainActor
final class TabBarTests: XCTestCase {
    // MARK: What is on the bar

    func testCodeKeepsOnlyChosenSessionsBesideTheFixedDestinations() async throws {
        let client = FakeEngineClient(scenario: .tabBar)
        let list = SessionsListModel(client: client)
        let store = MemoryBarStore()
        let bar = TabBarModel(client: client, sessions: list, store: store, computer: "Studio")
        bar.fixedDestinations = true
        await bar.start()
        defer { bar.stop() }
        XCTAssertTrue(bar.items.isEmpty)
        bar.add("c1"); bar.add("c3")
        XCTAssertEqual(bar.items.map(\.id), ["c1", "c3"])
        let one = try XCTUnwrap(bar.keptConversation("c1"))
        one.draft = "Still here"
        bar.show("c3")
        XCTAssertEqual(bar.adjacentTab(1)?.id, "c1")
        bar.show("c1")
        XCTAssertEqual(bar.adjacentTab(-1)?.id, "c3")
        XCTAssertEqual(bar.keptConversation("c1")?.draft, "Still here")
        bar.show(nil)
        XCTAssertEqual(bar.adjacentTab(-1)?.id, "c3")
        bar.remove("c1")
        XCTAssertNil(bar.keptConversation("c1"))
        XCTAssertTrue(list.sessions.contains { $0.id == "c1" && $0.archived != true })
        let again = TabBarModel(client: client, sessions: list, store: store, computer: "Studio")
        again.fixedDestinations = true
        XCTAssertEqual(again.items.map(\.id), ["c3"])
    }

    func testUntilTheFirstEditTheBarShowsTheFourWithTheLatestActivity() async {
        let (c, list, bar) = await makeBar()
        XCTAssertEqual(bar.items.map(\.id), ["c1", "c2", "c3", "c4"], "the latest activity first")
        XCTAssertFalse(bar.edited)
        // c5 is the one with the latest activity now: it takes the first place, the oldest leaves.
        var c5 = list.sessions.first { $0.id == "c5" }!
        c5.updatedAt = SampleData.now
        await c.changeSession(c5)
        await barEventually("the bar follows the latest activity") { bar.items.map(\.id) == ["c5", "c1", "c2", "c3"] }
    }

    func testFromTheFirstEditOnItIsTheirOwnListKeptPerComputer() async {
        let store = MemoryBarStore()
        let (c, list, bar) = await makeBar(store: store)
        bar.move("c2", by: -1)
        XCTAssertTrue(bar.edited)
        XCTAssertEqual(bar.items.map(\.id), ["c2", "c1", "c3", "c4"])
        XCTAssertEqual(store.ids(computer: "Studio"), ["c2", "c1", "c3", "c4"])
        // It no longer follows: a session that stops stays, one that starts does not join.
        var c2 = list.sessions.first { $0.id == "c2" }!
        c2.status = .idle
        await c.changeSession(c2)
        var c5 = list.sessions.first { $0.id == "c5" }!
        c5.status = .prompting; c5.startedAt = SampleData.now
        await c.changeSession(c5)
        await barEventually("the list heard both") { list.sessions.first { $0.id == "c5" }?.status == .prompting }
        XCTAssertEqual(bar.items.map(\.id), ["c2", "c1", "c3", "c4"])
        // Another start of the app reads the same list; another computer has none of its own.
        let again = TabBarModel(client: c, sessions: list, store: store, computer: "Studio")
        XCTAssertEqual(again.items.map(\.id), ["c2", "c1", "c3", "c4"])
        let other = TabBarModel(client: c, sessions: list, store: store, computer: "Laptop")
        XCTAssertFalse(other.edited)
    }

    func testADeletedOrUnknownSessionDropsOut() async {
        let store = MemoryBarStore(["Studio": ["c1", "gone-for-good", "c3"]])
        let (_, list, bar) = await makeBar(store: store)
        XCTAssertEqual(bar.items.map(\.id), ["c1", "c3"], "an unknown id is not drawn")
        XCTAssertEqual(store.ids(computer: "Studio"), ["c1", "c3"], "and is forgotten once the list is read")
        bar.apply(.sessionRemoved(id: "c3"))
        XCTAssertEqual(bar.items.map(\.id), ["c1"])
        XCTAssertEqual(store.ids(computer: "Studio"), ["c1"])
        XCTAssertFalse(list.sessions.contains { $0.id == "c3" })
    }

    func testEditingMovesAndRemoves() async {
        let (_, _, bar) = await makeBar()
        bar.move(fromOffsets: [0], toOffset: 3)
        XCTAssertEqual(bar.items.map(\.id), ["c2", "c3", "c1", "c4"], "a drag to the place before the fourth")
        XCTAssertFalse(bar.canMove("c2", by: -1)); XCTAssertTrue(bar.canMove("c2", by: 1))
        bar.move("c2", by: 1)
        XCTAssertEqual(bar.items.map(\.id), ["c3", "c2", "c1", "c4"])
        bar.remove(atOffsets: [1])
        XCTAssertEqual(bar.items.map(\.id), ["c3", "c1", "c4"])
        bar.remove("c4")
        XCTAssertEqual(bar.items.map(\.id), ["c3", "c1"])
    }

    func testAStoredIdThatIsNotEligibleStaysWhereItIsThroughAMoveAndARemove() async {
        let c = FakeEngineClient(scenario: .tabBar)
        // An archived session (one the bar does not draw), or any other not eligible now, keeps its place in the stored list.
        await c.changeSession(SessionRow(id: "arch", computer: "Laptop", title: "Old one", status: .idle, startedAt: 1, updatedAt: 1, archived: true))
        let list = SessionsListModel(client: c)
        await list.load()
        let store = MemoryBarStore(["Studio": ["c1", "arch", "c2", "c3"]])
        let bar = TabBarModel(client: c, sessions: list, store: store, computer: "Studio")
        XCTAssertEqual(bar.items.map(\.id), ["c1", "c2", "c3"])
        bar.move("c3", by: -1)
        XCTAssertEqual(store.ids(computer: "Studio"), ["c1", "arch", "c3", "c2"])
        bar.remove("c1")
        XCTAssertEqual(store.ids(computer: "Studio"), ["arch", "c3", "c2"])
        bar.move(fromOffsets: [0], toOffset: 2)
        XCTAssertEqual(store.ids(computer: "Studio"), ["arch", "c2", "c3"])
        bar.add("c4")
        XCTAssertEqual(store.ids(computer: "Studio"), ["arch", "c2", "c3", "c4"])
        bar.remove(atOffsets: [0])
        XCTAssertEqual(store.ids(computer: "Studio"), ["arch", "c3", "c4"])
        XCTAssertEqual(bar.items.map(\.id), ["c3", "c4"])
    }

    func testLeavingAConversationLetsGoOfItButNeverOfABarSession() async {
        let (c, _, bar) = await makeBar()
        let c5 = SampleData.sessions.first { $0.id == "c5" }!
        _ = bar.conversation(for: c5)
        bar.show("c5")
        for _ in 0..<300 { if await c.kept.count == 4 { break }; try? await Task.sleep(for: .milliseconds(10)) }
        let kept = await c.kept
        XCTAssertEqual(kept, ["c1", "c2", "c3", "c4"], "the client is told which sessions the bar keeps")
        bar.show("c1")
        for _ in 0..<300 { if await c.stoppedFollowing.count == 1 { break }; try? await Task.sleep(for: .milliseconds(10)) }
        let stopped = await c.stoppedFollowing
        XCTAssertEqual(stopped, ["c5"], "the conversation that was only shown is let go, no bar session is")
    }

    /// Two windows over one link: what one lets go of stays followed while the other shows it, and each one's bar is kept.
    func testAnotherWindowKeepsItsSessionFollowed() async {
        let (c, list, bar) = await makeBar()
        let window = TabBarModel(client: c, sessions: list, store: MemoryBarStore(), computer: "Studio")
        window.fixedDestinations = true
        await window.start()
        defer { bar.stop(); window.stop() }
        let c5 = SampleData.sessions.first { $0.id == "c5" }!
        _ = window.conversation(for: c5); window.show("c5")
        _ = bar.conversation(for: c5); bar.show("c5")
        bar.show("c1")
        window.add("c5")
        for _ in 0..<300 { if await c.kept.contains("c5") { break }; try? await Task.sleep(for: .milliseconds(10)) }
        let kept = await c.kept, stopped = await c.stoppedFollowing
        XCTAssertEqual(Set(kept), ["c1", "c2", "c3", "c4", "c5"])
        XCTAssertEqual(stopped, [])
    }

    // MARK: Tap, long press, the fifth item

    func testATapSwitchesToThatSession() async {
        let (_, _, bar) = await makeBar()
        let c2 = bar.items.first { $0.id == "c2" }!.row, c3 = bar.items.first { $0.id == "c3" }!.row
        bar.show("c2")
        XCTAssertEqual(bar.shownID, "c2")
        XCTAssertEqual(bar.conversation(for: c2).title, c2.title)
        bar.show("c3")
        XCTAssertEqual(bar.shownID, "c3", "the shown conversation is replaced, not stacked")
        XCTAssertEqual(bar.conversation(for: c3).title, c3.title)
        XCTAssertTrue(bar.hasConversation("c2"), "a bar session keeps its conversation while another is shown")
    }

    func testTheBarNeverHoldsMoreThanFourSessions() async {
        // Unedited, with 66 sessions: four.
        let (_, _, many) = await makeBar(.tabBarMany)
        XCTAssertEqual(many.items.count, 4)
        // A fifth is refused, with the plain line in the editor.
        let (_, _, bar) = await makeBar()
        XCTAssertTrue(bar.isFull)
        bar.add("c5")
        XCTAssertEqual(bar.items.map(\.id), ["c1", "c2", "c3", "c4"], "a fifth is refused")
        XCTAssertFalse(bar.isOnBar("c5"))
        XCTAssertEqual(TabBarModel.fullLine, "The bar holds 4 sessions. Remove one to add another.")
        // Room again: it is added at the end.
        bar.remove("c2")
        bar.add("c5")
        XCTAssertEqual(bar.items.map(\.id), ["c1", "c3", "c4", "c5"])
        await barEventually("the added session is followed") { bar.hasConversation("c5") }
        // A longer list kept from before shows its first four and is not rewritten.
        let store = MemoryBarStore(["Studio": ["c6", "c5", "c4", "c3", "c2", "c1"]])
        let (_, _, kept) = await makeBar(store: store)
        XCTAssertEqual(kept.items.map(\.id), ["c6", "c5", "c4", "c3"])
        XCTAssertEqual(store.ids(computer: "Studio"), ["c6", "c5", "c4", "c3", "c2", "c1"], "the stored list stays as it is")
        XCTAssertEqual(TabBarModel.maxItems, 4)
    }

    func testLettingGoOfAnItemFreesItsConversationButNotTheOneShown() async {
        let (_, _, bar) = await makeBar()
        let c4 = bar.items.first { $0.id == "c4" }!.row
        _ = bar.conversation(for: c4)
        bar.show("c4")
        bar.remove("c4")
        XCTAssertTrue(bar.hasConversation("c4"), "the session shown is never dropped")
        bar.remove("c3")
        XCTAssertFalse(bar.hasConversation("c3"), "a removed item lets its model go")
        bar.show("c1")
        XCTAssertFalse(bar.hasConversation("c4"), "and once another is shown, so does the one that was")
    }

    // MARK: Live

    func testABarSessionHearsAnEventWhileAnotherIsShownAndSwitchingReadsNoHistory() async {
        let (c, _, bar) = await makeBar()
        let a = bar.items.first { $0.id == "c1" }!.row, b = bar.items.first { $0.id == "c3" }!.row
        let ma = bar.conversation(for: a), mb = bar.conversation(for: b)
        let everyOne = bar.items.map { bar.conversation(for: $0.row) }
        bar.show("c1")
        await barEventually("every bar conversation was read once") { everyOne.allSatisfy(\.loaded) }
        let reads = await c.historyCalls
        XCTAssertEqual(reads.filter { $0 == "c3" }.count, 1)
        await c.inject(session: "c3", text: "The tests are green.", id: "c3-new")
        await barEventually("the session on the bar heard it") { mb.messages.contains { $0.id == "c3-new" } }
        // The screen showing it appears and goes: it neither reads it again nor stops it.
        mb.start(); mb.stopListening()
        bar.show("c3")
        XCTAssertTrue(bar.conversation(for: b) === mb)
        XCTAssertTrue(bar.conversation(for: b).messages.contains { $0.id == "c3-new" }, "switching shows the current state")
        await c.inject(session: "c3", text: "Anything else?", id: "c3-newer")
        await barEventually("still heard after the screen left") { mb.messages.contains { $0.id == "c3-newer" } }
        let after = await c.historyCalls
        XCTAssertEqual(after, reads, "no history call on a switch")
    }

    func testCatchUpAfterAReturnToFrontReattachesEveryBarSessionFromItsLastSeqInOnePass() async {
        let (c, _, bar) = await makeBar()
        let models = bar.items.map { bar.conversation(for: $0.row) }
        await barEventually("every bar session was read") { models.allSatisfy(\.loaded) }
        bar.show("c1")
        // One event heard live (the last seq seen in c1 is 1), then the app is put away and the link drops.
        await c.inject(session: "c1", text: "first", id: "c1-live")
        await barEventually("heard live") { models[0].messages.contains { $0.id == "c1-live" } }
        let reads = await c.historyCalls
        await c.dropLink()
        await c.inject(session: "c1", text: "while away 1", id: "c1-away-1")
        await c.inject(session: "c1", text: "while away 2", id: "c1-away-2")
        await c.inject(session: "c3", text: "while away 3", id: "c3-away")
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(models[0].messages.contains { $0.id == "c1-away-1" }, "nothing was heard while the link was down")
        // Back in front.
        await bar.returnedToFront()
        await barEventually("what happened is there") {
            models[0].messages.contains { $0.id == "c1-away-2" } && models[2].messages.contains { $0.id == "c3-away" }
        }
        let passes = await c.attachPasses
        XCTAssertEqual(passes.count, 1, "one pass")
        XCTAssertEqual(Set(passes[0].map(\.session)), ["c1", "c2", "c3", "c4"], "every bar session in it")
        XCTAssertEqual(passes[0].first { $0.session == "c1" }?.since, 1, "from the last event seen in it")
        XCTAssertEqual(passes[0].first { $0.session == "c3" }?.since, 0)
        let ids = models[0].messages.map(\.id)
        XCTAssertEqual(ids.filter { $0 == "c1-live" }.count, 1, "nothing shows twice")
        let after = await c.historyCalls
        XCTAssertEqual(after, reads, "caught up from the events, not by reading the conversations again")
    }

    // MARK: The picker

    func testThePickerFindsASessionAmong300AcrossThreeComputersAndSectionsByComputerRunningFirst() async {
        let c = FakeEngineClient(scenario: .empty)
        let computers = ["Studio", "Laptop", "Mac mini"]
        var rows: [SessionRow] = []
        for i in 0..<300 {
            let computer = computers[i % 3]
            rows.append(SessionRow(id: "p\(i)", computer: computer, title: i == 217 ? "Chase the needle bug" : "Session number \(i)",
                                   status: i % 50 == 0 ? .prompting : .idle, startedAt: Int64(1_000 + i), updatedAt: Int64(5_000 + i),
                                   root: "home/\(computer)/proj\(i % 7)", branch: i == 123 ? "fix/zebra-crash" : nil))
        }
        await c.setSessions(rows)
        let list = SessionsListModel(client: c)
        await list.load()
        // The person's bar holds four of the six running, so 296 are left to pick from.
        let bar = TabBarModel(client: c, sessions: list, store: MemoryBarStore(["Studio": ["p250", "p200", "p150", "p100"]]), computer: "Studio")
        XCTAssertEqual(bar.items.map(\.id), ["p250", "p200", "p150", "p100"])
        let all = bar.pickerSections(query: "")
        XCTAssertEqual(all.reduce(0) { $0 + $1.rows.count }, 296)
        XCTAssertEqual(all.map(\.computer), ["Mac mini", "Studio", "Laptop"], "computers with a running session first, then by name")
        XCTAssertEqual(all[1].rows.prefix(2).map(\.id), ["p0", "p297"], "inside an environment: running first, then newest first")
        XCTAssertEqual(all[0].rows.prefix(2).map(\.id), ["p50", "p299"])
        XCTAssertTrue(all.flatMap(\.rows).allSatisfy { !bar.isOnBar($0.id) }, "what is on the bar is not offered")
        let byTitle = bar.pickerSections(query: "NEEDLE")
        XCTAssertEqual(byTitle.flatMap(\.rows).map(\.id), ["p217"])
        XCTAssertEqual(byTitle.map(\.computer), ["Laptop"])
        XCTAssertEqual(bar.pickerSections(query: "zebra").flatMap(\.rows).map(\.id), ["p123"], "by branch")
        let byFolder = bar.pickerSections(query: "proj3").flatMap(\.rows)
        XCTAssertFalse(byFolder.isEmpty)
        XCTAssertTrue(byFolder.allSatisfy { ($0.root ?? "").contains("proj3") }, "by folder")
        XCTAssertTrue(bar.pickerSections(query: "no such words anywhere").isEmpty)
        bar.remove("p100")
        bar.add("p217")
        XCTAssertTrue(bar.pickerSections(query: "needle").isEmpty, "once added it leaves the picker")
    }

    // MARK: Icons

    func testHomeTileKeepsItsSizeAndOriginalColours() {
        let tile = codeAppIcon(side: 23, scale: 3)
        XCTAssertEqual(tile.size, CGSize(width: 23, height: 23))
        XCTAssertEqual(tile.scale, 3)
        XCTAssertEqual(tile.renderingMode, .alwaysOriginal)
    }

    func testTabUsesBackendEvenAfterAnotherDeviceUpdatesTheOldIcon() async {
        let (client, _, bar) = await makeBar()
        let agent = { bar.items.first { $0.id == "c1" } }
        XCTAssertEqual(agent()?.tabAgent, "claude-code")
        XCTAssertNil(bar.items.first { $0.id == "c2" }?.tabAgent)
        await client.setIconElsewhere(session: "c1", icon: "moon")
        await barEventually("the old value reaches the row") { agent()?.row.icon == "moon" }
        XCTAssertEqual(agent()?.tabAgent, "claude-code")
        let calls = await client.iconCalls
        XCTAssertTrue(calls.isEmpty)
    }

    func testBothBuiltInsAndChatsKeepTheShardAndAnUnmarkedAgentGetsItsInitial() {
        var row = SampleData.tabBarSessions[0]
        for backend in [nil, "moss", "moss-code"] {
            row.backend = backend
            XCTAssertNil(BarItem(row: row).tabAgent)
        }
        row.backend = "orchid"
        XCTAssertEqual(AgentLook.of(BarItem(row: row).tabAgent).initial, "O")
    }

    func testTabStatusFollowsTheSessionAndNeedsYouWins() {
        var row = SampleData.tabBarSessions[0]
        XCTAssertEqual(BarItem(row: row).tabStatus, .running)
        row.status = .idle
        XCTAssertNil(BarItem(row: row).tabStatus)
        row.status = .failed
        XCTAssertEqual(BarItem(row: row).tabStatus, .failed)
        row.needsYou = NeedsYou(cards: 1, questions: 0)
        XCTAssertEqual(BarItem(row: row).tabStatus, .needsYou)
    }

    func testDoneOnlyWhileTheSessionActivitySaysDone() async {
        let (_, _, bar) = await makeBar()
        var row = SampleData.tabBarSessions[0]
        row.status = .idle
        bar.apply(.sessionChanged(row))
        func state() -> BarItem.Status? { bar.items.first { $0.id == row.id }?.tabStatus }
        func activity(_ value: String, _ since: Int64, kind: String = "sessions") {
            bar.apply(.activity(PhoneActivity(subject: .init(kind: kind, id: row.id), state: value, since: since)))
        }
        XCTAssertNil(state())
        activity("done", 1, kind: "bots")
        XCTAssertNil(state())
        activity("done", 2)
        XCTAssertEqual(state(), .done)
        activity("idle", 3)
        XCTAssertNil(state())
        activity("done", 2)
        XCTAssertNil(state(), "a late snapshot cannot bring back a cleared check")
    }

    func testTheDefaultIconIsStableForAnId() {
        // FNV-1a, 32 bits, over the UTF-8 bytes: the published test vectors, and the picks the Android app must match.
        XCTAssertEqual(SessionIcons.fnv1a32(""), 0x811c9dc5)
        XCTAssertEqual(SessionIcons.fnv1a32("a"), 0xe40c292c)
        XCTAssertEqual(SessionIcons.fnv1a32("foobar"), 0xbf9cf968)
        let picks = ["c1": "cloud", "c2": "star", "c3": "camera", "s_alpha": "code", "session-0001": "cloud", "m17": "rocket"]
        for (id, icon) in picks {
            XCTAssertEqual(SessionIcons.defaultID(for: id), icon, id)
            XCTAssertEqual(SessionIcons.defaultID(for: id), icon, "the same on a second ask")
        }
        XCTAssertEqual(SessionIcons.shown(icon: nil, session: "c1"), "cloud")
        XCTAssertEqual(SessionIcons.shown(icon: "rocket", session: "c1"), "rocket")
        XCTAssertEqual(SessionIcons.shown(icon: "an-icon-of-a-newer-app", session: "c1"), "cloud", "a name the set doesn't have falls back")
    }

    func testTheIconFilesCopyEqualsTheCanonicalFile() throws {
        let canonical = try Data(contentsOf: repoRoot().appendingPathComponent("packages/plugin-sdk/src/ui/session-icons/session-icons.json"))
        let url = try XCTUnwrap(Bundle.module.url(forResource: "session-icons", withExtension: "json"))
        XCTAssertEqual(try Data(contentsOf: url), canonical)
    }

    func testEveryIconParsesInsideTheGrid() throws {
        XCTAssertEqual(SessionIcons.all.count, 24)
        XCTAssertEqual(Set(SessionIcons.ids).count, 24, "ids are unique")
        let allowed = Set("MLHVCSQAZmlhvcsqaz0123456789.- ,")
        for d in SessionIcons.all {
            XCTAssertNotNil(d.id.range(of: "^[a-z][a-z0-9-]{0,31}$", options: .regularExpression), d.id)
            XCTAssertFalse(d.paths.isEmpty && (d.circles ?? []).isEmpty, d.id)
            for p in d.paths {
                XCTAssertTrue(p.allSatisfy { allowed.contains($0) }, "\(d.id) uses a command the set does not allow")
                let commands = try SVGPath.parse(p)          // anything left over is an error
                if case .move? = commands.first {} else { XCTFail("\(d.id) does not start with a move") }
            }
            let box = SessionIcons.path(for: d.id).cgPath.boundingBoxOfPath
            XCTAssertFalse(box.isNull || box.isEmpty, d.id)
            XCTAssertGreaterThanOrEqual(box.minX, 0, d.id); XCTAssertGreaterThanOrEqual(box.minY, 0, d.id)
            XCTAssertLessThanOrEqual(box.maxX, 24, d.id); XCTAssertLessThanOrEqual(box.maxY, 24, d.id)
        }
    }

    // MARK: The path reader

    func testRelativeAndAbsoluteCommandsAgree() throws {
        let a = try SVGPath.parse("M2 3 L5 3 H8 V9 Z"), b = try SVGPath.parse("m2 3 l3 0 h3 v6 z")
        XCTAssertEqual(a, [.move(CGPoint(x: 2, y: 3)), .line(CGPoint(x: 5, y: 3)), .line(CGPoint(x: 8, y: 3)), .line(CGPoint(x: 8, y: 9)), .close])
        XCTAssertEqual(a, b)
    }
    func testPairsAfterAMoveAreLines() throws {
        XCTAssertEqual(try SVGPath.parse("M0 0 10 0 10 10"), [.move(CGPoint(x: 0, y: 0)), .line(CGPoint(x: 10, y: 0)), .line(CGPoint(x: 10, y: 10))])
        XCTAssertEqual(try SVGPath.parse("M0,0,10,-5.5"), [.move(CGPoint(x: 0, y: 0)), .line(CGPoint(x: 10, y: -5.5))])
    }
    func testCurvesAndTheShorthandReflect() throws {
        let c = try SVGPath.parse("M0 0 C1 1 2 1 3 0 S5 -1 6 0 Q7 1 8 0")
        XCTAssertEqual(c[1], .cubic(c1: CGPoint(x: 1, y: 1), c2: CGPoint(x: 2, y: 1), to: CGPoint(x: 3, y: 0)))
        XCTAssertEqual(c[2], .cubic(c1: CGPoint(x: 4, y: -1), c2: CGPoint(x: 5, y: -1), to: CGPoint(x: 6, y: 0)), "the first control point is the last one reflected")
        XCTAssertEqual(c[3], .quad(c: CGPoint(x: 7, y: 1), to: CGPoint(x: 8, y: 0)))
    }
    func testAHalfCircleArcPassesThroughTheTop() throws {
        let box = try SVGPath.path("M0 12 A12 12 0 0 1 24 12").cgPath.boundingBoxOfPath
        XCTAssertEqual(box.minX, 0, accuracy: 0.01); XCTAssertEqual(box.maxX, 24, accuracy: 0.01)
        XCTAssertEqual(box.minY, 0, accuracy: 0.01, "sweep 1 goes clockwise on a screen: over the top")
        XCTAssertEqual(box.maxY, 12, accuracy: 0.01)
        let below = try SVGPath.path("M0 12 A12 12 0 0 0 24 12").cgPath.boundingBoxOfPath
        XCTAssertEqual(below.maxY, 24, accuracy: 0.01, "sweep 0 goes under")
    }
    func testArcFlagsMayTouchTheNextNumber() throws {
        XCTAssertEqual(try SVGPath.parse("M0 12 a12 12 0 0124 0"), try SVGPath.parse("M0 12 A12 12 0 0 1 24 12"))
    }
    func testNumbersThatOverflowDoNotCrashThePathReader() {
        XCTAssertThrowsError(try SVGPath.parse("M0 0 L1e999 1"), "an infinite number is refused")
        XCTAssertThrowsError(try SVGPath.parse("M0 0 A1e999 1 0 0 1 5 5"))
        // Finite but huge: the arc has nothing to measure and becomes a straight line; nothing traps.
        XCTAssertNoThrow(try SVGPath.parse("M0 0 A1e300 1e300 0 1 1 1e300 -1e300"))
        XCTAssertNoThrow(try SVGPath.parse("M0 0 A1e-300 1e-300 0 0 1 1e300 1e300"))
    }
    func testBadPathDataIsRefused() {
        for bad in ["L1 1", "M1", "M0 0 X", "M0 0 1 2 3", "M0 0 Z 5 5", "5 5", "M0 0 A1 1 0 2 0 1 1", "M0 0 L a"] {
            XCTAssertThrowsError(try SVGPath.parse(bad), bad)
        }
    }
}
