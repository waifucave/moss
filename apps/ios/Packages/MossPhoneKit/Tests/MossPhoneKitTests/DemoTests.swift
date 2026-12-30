import SwiftUI
import XCTest
@testable import MossPhoneKit

/// The demo: each message the shops' reviewers are told to type gets its answer, in both languages, and nothing of it reaches a pairing.
final class DemoTests: XCTestCase {
    private func client(_ language: String = "en", leave: @escaping @Sendable () -> Void = {}) -> DemoEngineClient {
        DemoEngineClient(content: .read(language: language), pace: .zero, leave: leave)
    }
    private func ask(_ client: DemoEngineClient, _ session: String, _ words: String, images: [String] = []) async -> String {
        await client.send(session: session, text: words, clientMessageId: UUID().uuidString, images: images, files: [])
        for _ in 0..<400 {
            let row = await client.sessions().first { $0.id == session }, last = await client.history(session: session, before: nil, limit: 60).messages.last
            let asks = await !client.cards().isEmpty
            if asks { return "a card" }
            if let last, last.role != .user, row?.status != .prompting { return last.text }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return "nothing"
    }

    func testLeavingDuringAReplyEndsExistingAndLateSubscriptions() async {
        let c = DemoEngineClient(content: .read(language: "en"), pace: .seconds(60))
        await c.send(session: "demo-search", text: "Run the tests", clientMessageId: "start", images: [], files: [])
        let events = await c.events()
        await c.endVisit()
        let closed = expectation(description: "both subscriptions ended")
        Task {
            for await _ in events { XCTFail("late answer") }
            for await _ in await c.events() { XCTFail("late subscription") }
            closed.fulfill()
        }
        await fulfillment(of: [closed], timeout: 2)
        let history = await c.history(session: "demo-search", before: nil, limit: 20)
        XCTAssertTrue(history.messages.isEmpty)
    }

    func testNewBotKeepsItsInstructionsForThisVisit() async {
        let c = client()
        let bot = await c.createBot(name: "Cook", model: nil, instructions: "Plan meals")
        let task = await c.task(for: bot.id)
        XCTAssertEqual(task, "Plan meals")
        await c.saveTask("Write a list", for: bot.id)
        let edited = await c.task(for: bot.id)
        XCTAssertEqual(edited, "Write a list")
        let fresh = await client().task(for: bot.id)
        XCTAssertEqual(fresh, "")
    }

    func testEveryMessageOfTheReviewersNotesGetsItsAnswer() async {
        let rows: [(String, Bool, [(String, String)])] = [
            ("en", false, [("What is on my list today?", "Three things today"), ("Plan a quiet weekend by the sea", "Here is a quiet one")]),
            ("en", true, [("Run the tests", "24 tests"), ("Make the title larger", "The title is larger"), ("Add a dark mode", "a dark look")]),
            ("ja", false, [("今日の予定は？", "今日は3つ"), ("海辺で静かな週末を計画して", "静かなプラン")]),
            ("ja", true, [("テストを実行して", "24件のテスト"), ("タイトルを大きくして", "24から32")]),
        ]
        for (language, code, asked) in rows {
            let client = client(language)
            let session = code ? await client.startSession(StartRequest(backend: "moss-code", computer: "Demo computer", root: "/demo/garden-site")) : await client.bots()[0].mainSession
            for (words, answer) in asked {
                let said = await ask(client, session, words)
                XCTAssertTrue(said.contains(answer), "\(words): \(said)")
            }
        }
    }

    func testFileMatchesThePatchAndSessionEditsLastOneVisit() async throws {
        let c: any EngineClient = client(), id = "demo-search"
        let list = try await c.files(session: id, path: "", offset: 0)
        let name = try XCTUnwrap(list.entries?.first?.name)
        let file = try await c.files(session: id, path: name, offset: 0)
        let patch = try await c.changes(session: id).files.first
        XCTAssertEqual(patch?.path, name)
        XCTAssertEqual(file.data, patch?.hunks?.first?.lines.last?.text.data(using: .utf8))
        let original = try await c.sessions()
        XCTAssertEqual(original.first { $0.id == id }?.level, "ask-risky")
        _ = try await c.setSessionLevel(session: id, level: "ask", confirmed: false)
        try await c.organize(session: id, edit: .title("Notes"))
        try await c.setOption(session: id, .awake(true))
        let next: any EngineClient = client()
        let rows = try await c.sessions(), saved = try await c.options(session: id), fresh = try await next.options(session: id)
        XCTAssertEqual(rows.first { $0.id == id }?.level, "ask")
        XCTAssertEqual(rows.first { $0.id == id }?.title, "Notes")
        XCTAssertTrue(saved.awake)
        XCTAssertFalse(fresh.awake)
    }

    func testRepliesAndReactionsStayInTheirThread() async throws {
        let demo = client()
        let id = await demo.bots()[0].mainSession
        let messages = await demo.history(session: id, before: nil, limit: 20).messages
        let root = try XCTUnwrap(messages.last?.message)
        let engine: any EngineClient = demo
        try await engine.react(session: id, message: root, piece: "0", emoji: "👍", words: "")
        try await engine.send(session: id, text: "What is on my list today?", clientMessageId: "reply", images: [], files: [], replyTo: root, on: nil)
        for _ in 0..<100 {
            let thread = try await engine.thread(session: id, message: "reply").messages
            if thread.count == 3 {
                XCTAssertEqual(thread.first?.reactions["0"], "👍")
                XCTAssertEqual(thread.last?.thread, root)
                return
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("No answer in the thread")
    }

    func testACardIsAllowedOrDenied() async throws {
        let client = client()
        let bot = await client.bots()[0].mainSession
        for (session, words, yes, no) in [(bot, "Write to the hotel and ask for a late checkout", "Sent. I will tell you when they answer.", "All right, I sent nothing."),
                                          ("demo-search", "Delete the old build folder", "The old build folder is gone. It held 240 MB.", "All right, I left the folder where it is.")] {
            for (kind, said) in [(CardOption.Kind.approve, yes), (.deny, no)] {
                let asked = await ask(client, session, words)
                XCTAssertEqual(asked, "a card")
                let cards = await client.cards(), card = try XCTUnwrap(cards.first)
                XCTAssertEqual(card.session, session)
                let runs = await client.sessions().contains { $0.id == session && $0.status == .prompting }
                XCTAssertFalse(runs)
                try await client.answer(card: card, option: XCTUnwrap(card.options.first { $0.kind == kind }), children: [])
                let last = await client.history(session: session, before: nil, limit: 60).messages.last?.text
                XCTAssertEqual(last, said)
            }
        }
    }

    @MainActor private func settled(_ done: @MainActor () async throws -> Bool) async rethrows -> Bool {
        for _ in 0..<400 { if try await done() { return true }; try? await Task.sleep(for: .milliseconds(10)) }
        return false
    }

    // (Through the interface, as the screens call it: beside it the interface's own refusals would be taken.)

    func testAKeyIsAskedForSavedByItsNameOrRefused() async throws {
        for (language, words, name, yes, no) in [("en", "Set up the weather forecast", "Weather service key", "the forecast is set up", "All right, no key."),
                                                 ("ja", "天気予報を設定して", "天気サービスのキー", "天気予報を設定しました", "キーがないので")] {
            let engine: any EngineClient = client(language)
            let bots = try await engine.bots(), bot = try XCTUnwrap(bots.first)
            for saves in [true, false] {
                try await engine.send(session: bot.mainSession, text: words, clientMessageId: "\(saves)", images: [], files: [])
                let came = try await settled { try await !engine.secretPending().isEmpty }
                XCTAssertTrue(came)
                let waiting = try await engine.secretPending(), prompt = try XCTUnwrap(waiting.first)
                XCTAssertEqual(prompt.bot, bot.id); XCTAssertEqual(prompt.name, name)
                XCTAssertTrue(prompt.purpose.contains(bot.name))
                let empty = try await engine.secretSubmit(prompt, value: "")
                XCTAssertFalse(empty)
                let taken = saves ? try await engine.secretSubmit(prompt, value: "made-up-word") : try await engine.secretRefuse(prompt)
                XCTAssertTrue(taken)
                let left = try await engine.secretPending(), page = try await engine.history(session: bot.mainSession, before: nil, limit: 60)
                let last = page.messages.last?.text ?? ""
                XCTAssertTrue(left.isEmpty)
                XCTAssertTrue(last.contains(saves ? yes : no), last)
            }
            let all = try await engine.history(session: bot.mainSession, before: nil, limit: 60).messages
            XCTAssertEqual(all.compactMap(\.savedSecret), [name])
            XCTAssertFalse(all.contains { String(describing: $0).contains("made-up-word") }, "what was typed is nowhere")
        }
    }

    func testABotHasTwoLevelsAndFullyAutomaticAsksNobody() async throws {
        let demo = client(), engine: any EngineClient = demo
        let bot = await demo.bots()[0].mainSession
        let entries = try await engine.settingsList(computer: nil).flatMap(\.entries), entry = try XCTUnwrap(entries.first)
        XCTAssertEqual(entries.map(\.id), ["computer.level"])
        XCTAssertEqual(entry.choices?.map(\.title), ["Ask if risky", "Fully automatic"])
        XCTAssertEqual(entry.value, .text("ask-risky"))
        do { _ = try await engine.settingsSet(computer: "Demo computer", id: entry.id, value: .text("automatic"), confirmed: false); XCTFail("without a confirmation") } catch { XCTAssertTrue(error is SettingsRefused) }
        do { _ = try await engine.settingsSet(computer: "Demo computer", id: entry.id, value: .text("read-only"), confirmed: true); XCTFail("a third level") } catch {}
        let set = try await engine.settingsSet(computer: "Demo computer", id: entry.id, value: .text("automatic"), confirmed: true)
        XCTAssertEqual(set.value, .text("automatic"))
        let said = await ask(demo, bot, "Write to the hotel and ask for a late checkout")
        XCTAssertEqual(said, "Sent. I will tell you when they answer.")
        // A session has its own level.
        let session = await ask(demo, "demo-search", "Delete the old build folder")
        XCTAssertEqual(session, "a card")
    }

    func testAChatIsExported() async throws {
        let engine: any EngineClient = client()
        let rows = try await engine.sessions(), chat = try XCTUnwrap(rows.first { $0.chat })
        let messages = try await engine.exportMessages(chat.id)
        let file = SessionDocument(row: chat, messages: messages).text
        XCTAssertTrue(file.contains("Suggest three short names") && file.contains("Little Gale"), file)
        let files = try await engine.files(session: chat.id, path: "", offset: 0).entries
        XCTAssertEqual(files?.count, 0)
        let roots = try await engine.recentStart().roots
        XCTAssertFalse(roots.contains(chat.root ?? ""))
    }

    func testAnythingElseSaysWhatCanBeTriedAndAnAttachmentStaysHere() async {
        let client = client(), bot = await client.bots()[0].mainSession
        let joke = await ask(client, bot, "Tell me a joke")
        XCTAssertTrue(joke.contains("What is on my list today?"))
        let picture = await ask(client, bot, "What is this?", images: [await client.stageImage(session: bot, data: Data([1]))])
        XCTAssertTrue(picture.contains("stayed on this phone"))
    }

    func testAPairingIsRefusedAndUnpairingOnlyLeaves() async {
        let left = expectation(description: "left")
        let client = client { left.fulfill() }
        do { _ = try await client.beginPairing(code: "anything"); XCTFail("paired") } catch { XCTAssertTrue(error is PairingError) }
        await client.unpair()
        await fulfillment(of: [left], timeout: 2)
    }

    /// The one question of a pairing is the environment's: a link that arrives closes the demo and goes on by itself. The demo lies over the first screen,
    /// which hears the link (`PairingLinkOpening`) and closes it.
    @MainActor func testAPairingLinkClosesTheDemoAndIsNotAskedAbout() async throws {
        for app in [PhoneApp.moss, .code] {
            let engine = FakeEngineClient(scenario: .unpaired), pairing = PairingModel(client: engine, app: app), door = DemoDoor()
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
            window.rootViewController = UIHostingController(rootView: PairingScreen(model: pairing, appName: "MOSS", simulatedCamera: true, welcome: true) { _ in }.environment(\.demoDoor, door))
            window.isHidden = false
            window.layoutIfNeeded()
            door.isOpen = true
            try await Task.sleep(for: .milliseconds(300))
            let before = await engine.pairingDials
            XCTAssertTrue(door.isOpen)
            XCTAssertEqual(before, 0)
            let taken = await pairing.opened(PairingAddress.sample(for: app))
            XCTAssertTrue(taken)
            let closed = await settled { !door.isOpen }
            XCTAssertTrue(closed, "the demo is left")
            let dials = await engine.pairingDials
            XCTAssertEqual(dials, 1, "its environment is dialled once, with nothing asked here")
            XCTAssertNil(door.visit)
            window.isHidden = true
        }
    }

    /// The blocks under More, moved in the demo, stand in the real app as they were; the real app's own order is kept.
    @MainActor func testTheBlocksMovedInTheDemoAreNotKept() throws {
        let name = "moss.tests.blocks", kept = try XCTUnwrap(UserDefaults(suiteName: name))
        kept.removePersistentDomain(forName: name); defer { kept.removePersistentDomain(forName: name) }
        let demo = BotPlacesBar(store: nil)
        demo.order.swapAt(0, 1); demo.toggle(.screen)
        XCTAssertEqual(BotPlacesBar(store: kept).order, BotPlace.allCases)
        XCTAssertEqual(BotPlacesBar(store: kept).pinned, [.routines, .library])
        let real = BotPlacesBar(store: kept)
        real.order.swapAt(0, 1); real.toggle(.screen)
        XCTAssertEqual(BotPlacesBar(store: kept).order, real.order)
        XCTAssertEqual(BotPlacesBar(store: nil).order, BotPlace.allCases, "the demo begins with the usual ones")
    }

    /// Under the demo's line the app has the whole screen, and keeps the line's height free at its top.
    @MainActor func testTheAppHasTheWholeScreenUnderTheDemosLine() {
        final class Seen { var top: CGFloat = 0, whole: CGFloat = 0 }
        let seen = Seen(), window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.rootViewController = UIHostingController(rootView: WithTopRoom(top: 52) {
            Color.clear.onGeometryChange(for: [CGFloat].self) { [$0.safeAreaInsets.top, $0.size.height + $0.safeAreaInsets.top + $0.safeAreaInsets.bottom] } action: { seen.top = $0[0]; seen.whole = $0[1] }
        }.ignoresSafeArea())
        window.isHidden = false
        window.layoutIfNeeded()
        RunLoop.main.run(until: .now + 0.5)
        XCTAssertEqual(seen.top, window.safeAreaInsets.top + 52, accuracy: 0.5)
        XCTAssertEqual(seen.whole, 852, accuracy: 0.5)
        window.isHidden = true
    }

    /// An iPad shows the app twice: the demo opens in one window, and the other, on the person's own environment, stays as it is.
    @MainActor func testTheDemoInOneWindowLeavesTheOtherAsItIs() async {
        func shown(_ page: some View) -> UIWindow {
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 820, height: 1180))
            window.rootViewController = UIHostingController(rootView: page)
            window.isHidden = false
            window.layoutIfNeeded()
            return window
        }
        func close(_ window: UIWindow) { window.isHidden = true; window.rootViewController = nil }
        func kept() -> [String: String] {
            UserDefaults.standard.dictionaryRepresentation().filter { $0.key.hasPrefix("moss") }.mapValues { "\($0)" }
        }
        let engine = FakeEngineClient(scenario: .work)
        let own = shown(MossCodeRoot(engine: engine))
        defer { close(own) }
        for _ in 0..<100 where CodeWindows.shared.lead == nil { try? await Task.sleep(for: .milliseconds(50)) }
        try? await Task.sleep(for: .seconds(1))
        let lead = CodeWindows.shared.lead, sessions = try? await engine.sessions(), before = kept()
        XCTAssertNotNil(lead)
        CodeWindows.drafts.setDraft("Not sent yet", host: "own", session: "c1")
        defer { CodeWindows.drafts.setDraft("", host: "own", session: "c1") }

        let demo = shown(DemoPhone(app: .code, engine: client()) {})
        try? await Task.sleep(for: .seconds(2))
        XCTAssertEqual(CodeWindows.shared.lead, lead, "the person's own window still answers what comes from outside")
        XCTAssertEqual(CodeWindows.drafts.draft(host: "own", session: "c1"), "Not sent yet")
        XCTAssertEqual(kept(), before, "nothing of the demo is kept on the phone")
        close(demo)
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(CodeWindows.shared.lead, lead)
        let after = try? await engine.sessions()
        XCTAssertEqual(after, sessions)
    }
}
