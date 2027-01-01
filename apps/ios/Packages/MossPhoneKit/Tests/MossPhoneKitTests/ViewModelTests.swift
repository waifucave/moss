import ImageIO
import UIKit
import XCTest
@testable import MossPhoneKit

@MainActor
final class ViewModelTests: XCTestCase {
    /// Polls every 20 ms until the condition holds or the timeout passes; returns whether it held.
    func waitUntil(timeout: Duration = .seconds(10), _ condition: @MainActor () -> Bool) async -> Bool {
        let deadline = ContinuousClock.now + timeout
        while !condition() {
            if ContinuousClock.now >= deadline { return false }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return true
    }

    func fake(_ s: FakeEngineClient.Scenario = .idle) -> FakeEngineClient { FakeEngineClient(scenario: s) }

    func testBotsListPinsAndOrders() async {
        let m = BotsListModel(client: fake(), store: MemoryPinStore(["pip", "alpha"]))
        await m.load()
        XCTAssertEqual(m.pinned.map(\.id), ["pip", "alpha"])        // in the order pinned
        XCTAssertFalse(m.others.contains { $0.id == "alpha" })
        XCTAssertEqual(m.others.first?.id, "luna")                   // newest conversation first
        m.togglePin("juniper")
        XCTAssertEqual(m.pinned.map(\.id), ["pip", "alpha", "juniper"])
        XCTAssertEqual(m.unreadCount, 3)
    }

    func testSessionsGroupedByProject() async {
        let m = SessionsListModel(client: fake())
        await m.load()
        XCTAssertEqual(m.groups.map(\.project), ["moss", "website", "tools"])
        let moss = m.groups[0].sessions
        XCTAssertEqual(moss.map(\.id), ["c1", "c2", "c3"])   // newest first
        XCTAssertEqual(moss.first { $0.id == "c1" }?.badge, .running)
        XCTAssertEqual(moss.first { $0.id == "c2" }?.badge, .needsYou)
        XCTAssertEqual(moss.first { $0.id == "c3" }?.badge, .waiting)
        XCTAssertEqual(m.needsYouCount, 2)
    }

    func testSendClearsDraftAndShowsStatusLineThenReply() async {
        let c = fake()
        let bot = SampleData.bots[0]
        let m = ConversationModel(source: .bot(bot), client: c, makeID: { "id-1" })
        await m.load()
        let events = await c.events()
        m.draft = "  Hello  "
        await m.send()
        XCTAssertEqual(m.draft, "")
        let sent = await c.sent
        XCTAssertEqual(sent.first?.text, "Hello"); XCTAssertEqual(sent.first?.clientMessageId, "id-1")
        var it = events.makeAsyncIterator()
        while let e = await it.next() { m.apply(e); if m.statusLine != nil { break } }
        XCTAssertEqual(m.statusLine, "Alpha is thinking"); XCTAssertTrue(m.isRunning)
        await c.finishTurn(session: bot.mainSession)
        while let e = await it.next() { m.apply(e); if m.statusLine == nil { break } }
        XCTAssertFalse(m.isRunning)
        XCTAssertEqual(m.messages.last?.role, .bot)
    }

    /// The keyboard stays up after a send, so the next message can be begun while the first is on its way: its words stay, alone.
    func testWordsTypedWhileAMessageIsOnItsWayStayForTheNextOne() async {
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.load()
        m.draft = "Hello"
        await c.holdSend()
        let sending = Task { await m.send() }
        await c.sendIsOnItsWay()
        XCTAssertEqual(m.draft, "Hello", "still on its way")
        m.draft += " and the next"
        await c.letSendGo()
        let went = await sending.value
        XCTAssertTrue(went)
        XCTAssertEqual(m.draft, " and the next")
        let sent = await c.sent
        XCTAssertEqual(sent.map(\.text), ["Hello"])
    }

    func testOneSendAtATimeAndOnlyItsAttachmentsLeaveTheBox() async throws {
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.loadComposer()
        m.draft = "Here"
        await m.stage(Data([1]), thumbnail: Data([1]))
        await m.stageFile(name: "first.txt", size: 1, data: Data([1]))
        let first = try XCTUnwrap(m.staged.first)
        await c.holdSend()
        let sending = Task { await m.send() }
        await c.sendIsOnItsWay()
        XCTAssertFalse(m.canSend, "Return or a second tap must not send the same message again")
        await m.stage(Data([2]), thumbnail: Data([2]))
        await m.stageFile(name: "next.mov", size: 1, data: Data([2]))
        m.draft += "Next"
        await c.letSendGo()
        let went = await sending.value
        XCTAssertTrue(went)
        XCTAssertEqual(m.draft, "Next")
        XCTAssertNil(m.copy(of: first.path))
        XCTAssertEqual(m.staged.map(\.thumbnail), [Data([2])])
        XCTAssertEqual(m.stagedFiles.map(\.name), ["next.mov"])
        for path in m.staged.map(\.path) + m.stagedFiles.map(\.path) { XCTAssertNotNil(m.copy(of: path)) }
        XCTAssertTrue(m.canSend)
        await m.send()
        let sent = await c.sent
        XCTAssertEqual(sent.map(\.text), ["Here", "Next"])
        XCTAssertTrue(m.staged.isEmpty && m.stagedFiles.isEmpty)
    }

    // MARK: Read again (a set-aside, missed events)

    private func said(_ m: ConversationModel) -> [String] { m.messages.map(\.text) }
    private func rec(_ seq: Int64, _ text: String, at: Int64, role: MessageRole = .user, device: String? = nil) -> ChatMessage {
        ChatMessage(id: "s_alpha#\(seq)", role: role, text: text, at: at, device: device)
    }

    /// An open conversation while the computer sets its records aside (the runner's record lands where they were) and
    /// later gets them back (each late copy at the place it was shown under): every record once, in the computer's order,
    /// and the conversation is never blank on the way.
    func testAnOpenConversationAcrossASetAsideAndADeliveryShowsEveryRecordOnceInOrder() async {
        let c = fake(.quiet)
        let base = EarlierShown.base
        await c.setConversation("s_alpha", [rec(0, "one", at: 1), rec(1, "two", at: 2)])
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.load()
        XCTAssertEqual(said(m), ["one", "two"])
        // The set-aside: the computer's log now holds the runner's "three" at 1; "two" is shown behind the note.
        let three = rec(1, "three", at: 3, device: "Studio")
        await c.setConversation("s_alpha", [rec(0, "one", at: 1), three, rec(base, "Earlier on iPhone", at: 4, role: .note), rec(base + 1, "two", at: 2)])
        m.apply(.message(subject: "s_alpha", three))
        XCTAssertEqual(said(m), ["one", "two"], "what was shown stays until the page replaces it")
        await m.rereadTask?.value
        XCTAssertEqual(said(m), ["one", "three", "Earlier on iPhone", "two"])
        // The delivery: the late copies come back at the places they were shown under, then a new message.
        m.apply(.message(subject: "s_alpha", rec(base, "Earlier on iPhone", at: 4, role: .note)))
        m.apply(.message(subject: "s_alpha", rec(base + 1, "two", at: 2)))
        m.apply(.message(subject: "s_alpha", rec(4, "four", at: 5)))
        await m.rereadTask?.value
        XCTAssertEqual(said(m), ["one", "three", "Earlier on iPhone", "two", "four"])
        // Read again later (the log as it is after the delivery): the same, each once.
        await c.setConversation("s_alpha", [rec(0, "one", at: 1), three, rec(2, "Earlier on iPhone", at: 4, role: .note), rec(3, "two", at: 2), rec(4, "four", at: 5)])
        m.apply(.eventsMissed)
        await m.rereadTask?.value
        XCTAssertEqual(said(m), ["one", "three", "Earlier on iPhone", "two", "four"])
    }

    /// A record the computer shows as set aside, heard live by a conversation that never read it: the page is read again.
    func testAShownSetAsideRecordHeardLiveReadsThePageAgain() async {
        let c = fake(.quiet)
        await c.setConversation("s_alpha", [rec(0, "one", at: 1)])
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.load()
        let shown = rec(EarlierShown.base + 1, "two", at: 2)
        await c.setConversation("s_alpha", [rec(0, "one", at: 1), rec(EarlierShown.base, "Earlier on iPhone", at: 3, role: .note), shown])
        m.apply(.message(subject: "s_alpha", shown))
        await m.rereadTask?.value
        XCTAssertEqual(said(m), ["one", "Earlier on iPhone", "two"])
    }

    /// A conversation being opened: what is heard while its first page is on its way stays, once, after the page.
    func testWhatIsHeardWhileTheFirstPageIsOnItsWayStaysAfterIt() async {
        let c = fake(.quiet)
        await c.setConversation("s_alpha", [rec(0, "one", at: 1), rec(1, "two", at: 2)])
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await c.holdPage()
        let loading = Task { await m.load() }
        await c.pageIsOnItsWay()
        m.apply(.message(subject: "s_alpha", rec(1, "two", at: 2)))
        m.apply(.message(subject: "s_alpha", rec(2, "three", at: 3, role: .bot)))
        await c.letPageGo()
        await loading.value
        XCTAssertEqual(said(m), ["one", "two", "three"])
        XCTAssertNil(m.rereadTask, "nothing is read again for it")
        m.apply(.message(subject: "s_alpha", rec(3, "four", at: 4)))
        XCTAssertEqual(said(m), ["one", "two", "three", "four"])
    }

    /// Events went past unread (`Lagged`): an open conversation fills its gap from the page; a re-read that fails keeps
    /// what is shown.
    func testMissedEventsFillAnOpenConversationsGap() async {
        let c = fake(.quiet)
        await c.setConversation("s_alpha", [rec(0, "one", at: 1)])
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.load()
        await c.setConversation("s_alpha", [rec(0, "one", at: 1), rec(1, "missed", at: 2), rec(2, "heard", at: 3)])
        m.apply(.message(subject: "s_alpha", rec(2, "heard", at: 3)))
        XCTAssertEqual(said(m), ["one", "heard"], "the gap before the next record heard")
        await c.setFail(.init("down"))
        m.apply(.eventsMissed)
        await m.rereadTask?.value
        XCTAssertEqual(said(m), ["one", "heard"], "a failed read keeps what is shown")
        m.apply(.eventsMissed)
        await m.rereadTask?.value
        XCTAssertEqual(said(m), ["one", "missed", "heard"])
    }

    func testSendFailureKeepsTheWords() async {
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.load()
        m.draft = "keep me"
        await c.setFail(.init("down"))
        await m.send()
        XCTAssertEqual(m.draft, "keep me"); XCTAssertNotNil(m.errorText)
    }

    func testResendIsNotASecondMessage() async throws {
        let c = fake()
        try await c.send(session: "s_alpha", text: "a", clientMessageId: "x")
        try await c.send(session: "s_alpha", text: "a", clientMessageId: "x")
        let n = await c.sent.count
        XCTAssertEqual(n, 1)
    }

    func testStopCallsClient() async {
        let c = fake(.midTurn)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.stop()
        let s = await c.stopped
        XCTAssertEqual(s, ["s_alpha"])
    }

    func testCardsSplitByAppAndFallBackWhenTheOtherAppIsMissing() async {
        let c = fake()
        let bots = CardsModel(client: c, app: .moss, now: { SampleData.now })
        let code = CardsModel(client: c, app: .code, now: { SampleData.now })
        await bots.load(); await code.load()
        XCTAssertEqual(Set(bots.cards.map(\.id)), ["card_0a1b2c3d", "card_55aa66bb"])
        XCTAssertEqual(code.cards.map(\.id), ["card_9f8e7d6c"])
        await c.setOtherAppInstalled(false)
        await bots.load(); await code.load()
        XCTAssertEqual(bots.cards.count, 3); XCTAssertEqual(code.cards.count, 3)
        let card = bots.cards.first { $0.id == "card_0a1b2c3d" }!
        bots.seenOnScreen(card)   // the view's report: the card was on screen from its heading
        await bots.answer(card, with: card.options[0])
        XCTAssertFalse(bots.cards.contains { $0.id == card.id })
        let a = await c.answered
        XCTAssertEqual(a.first?.card, card.id); XCTAssertEqual(a.first?.option, card.options[0].id)
    }

    func testCardFailureKeepsCardAndOffersRetry() async {
        let c = fake()
        let m = CardsModel(client: c, app: .moss, now: { SampleData.now })
        await m.load()
        let card = m.cards[0]
        m.seenOnScreen(card)
        await c.setFail(.init("down"))
        await m.answer(card, with: card.options[0])
        XCTAssertEqual(m.cards.count, 2); XCTAssertEqual(m.note(for: card), .failed)
        m.clearFailure(card)
        XCTAssertNil(m.note(for: card))
    }

    /// A card that is no bot's and no session's names the environment that asks, and nothing where there is only one.
    func testACardOfNobodyStandsUnderItsEnvironmentWhereThereIsMoreThanOne() async {
        let card = SampleData.proposalCards[0]
        let one = CardsModel(client: fake(.proposal), app: .code, now: { SampleData.now }), more = CardsModel(client: fake(.multiHost), app: .code, now: { SampleData.now })
        await one.load(); await more.load()
        XCTAssertNil(one.place(of: card))
        XCTAssertEqual(more.place(of: card), "Studio")
    }

    func testExpiredAndAnsweredElsewhereCards() async {
        let c = FakeEngineClient(scenario: .cardStates)
        let m = CardsModel(client: c, app: .moss, now: { SampleData.now })
        await m.load()
        let expired = m.cards.first { $0.id == "card_0a1b2c3d" }!
        XCTAssertEqual(m.note(for: expired), .expired)
        await m.answer(expired, with: expired.options[0])          // refused here, never sent
        let sent = await c.answered
        XCTAssertTrue(sent.isEmpty)
        await m.apply(.cardResolved(id: "card_55aa66bb"))           // another device answered it
        XCTAssertEqual(m.note(for: m.cards.first { $0.id == "card_55aa66bb" }!), .answeredElsewhere)
        XCTAssertEqual(m.waitingCount, 0)
        m.dismiss(expired)
        XCTAssertEqual(m.cards.count, 1)
    }

    func testAnsweringARaceLostCardSaysAnsweredElsewhere() async {
        let c = FakeEngineClient(scenario: .cardStates)
        let m = CardsModel(client: c, app: .moss, now: { SampleData.now })
        await m.load()
        let card = m.cards.first { $0.id == "card_55aa66bb" }!
        m.seenOnScreen(card)
        await m.answer(card, with: card.options[0])
        XCTAssertEqual(m.note(for: card), .answeredElsewhere)
    }

    func testReplySendsOneBoundedQuoteAndPreservesItOnFailure() async {
        let c = fake()
        let bot = SampleData.bots[0]
        let m = ConversationModel(source: .bot(bot), client: c)
        let quote = MessageQuote("First line\n\nSecond line")
        m.reply = quote
        m.draft = "My reply"
        await m.send()
        let sent = await c.sent
        XCTAssertEqual(sent.first?.text, "> First line Second line\n\nMy reply")
        let parts = MessageQuote.split(sent.first?.text ?? "")
        XCTAssertEqual(parts.quote, quote.excerpt)
        XCTAssertEqual(parts.body, "My reply")
        XCTAssertNil(m.reply)
        XCTAssertEqual(MessageQuote(String(repeating: "a", count: 250)).excerpt.count, 200)
        XCTAssertNil(MessageQuote.split("> literal").quote)
        let failed = ConversationModel(source: .bot(bot), client: fake(.sendFails))
        failed.reply = quote
        failed.draft = "Still here"
        await failed.send()
        XCTAssertEqual(failed.reply, quote)
        XCTAssertEqual(failed.draft, "Still here")
        let id = failed.failedSend?.id
        await failed.retry()
        XCTAssertEqual(failed.failedSend?.id, id)
    }

    func testFailedSendKeepsTextAndRetryUsesTheSameId() async {
        let c = FakeEngineClient(scenario: .sendFails)
        var n = 0
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c, makeID: { n += 1; return "id-\(n)" })
        await m.load()
        m.draft = "hello"
        await m.send()
        XCTAssertEqual(m.draft, "hello"); XCTAssertEqual(m.failedSend?.id, "id-1")
        await m.retry()
        XCTAssertEqual(m.failedSend?.id, "id-1")        // the same id: never two messages
        XCTAssertEqual(n, 1)
    }

    func testReplacingAnAttachmentAfterALostReceiptSendsANewMessage() async throws {
        let c = fake()
        var n = 0
        let bot = SampleData.bots[0]
        let m = ConversationModel(source: .bot(bot), client: c, makeID: { n += 1; return "id-\(n)" })
        await m.stage(Data([1]), thumbnail: Data([1]))
        let first = try XCTUnwrap(m.staged.first)
        await c.setFail(.init("down"))
        await m.send()
        let id = try XCTUnwrap(m.failedSend?.id)
        // The environment kept the picture even though its answer never arrived.
        try await c.send(session: bot.mainSession, text: "", clientMessageId: id, images: [first.path], files: [])
        m.unstage(first)
        await m.stage(Data([2]), thumbnail: Data([2]))
        await m.send()
        let sent = await c.sent
        XCTAssertEqual(sent.map(\.clientMessageId), ["id-1", "id-2"])
    }

    func testSameWordsToADifferentReplyGetANewID() async {
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: fake(.sendFails))
        var a = rec(1, "Which?", at: 1, role: .bot)
        a.message = "first"
        m.apply(.message(subject: "s_alpha", a))
        m.draft = "This"
        await m.send()
        let original = m.failedSend?.id
        m.answering = a.id
        await m.send()
        XCTAssertNotNil(m.failedSend)
        XCTAssertNotEqual(m.failedSend?.id, original)
    }

    func testUnreachableComputerShowsInEveryList() async {
        let c = FakeEngineClient(scenario: .unreachable)
        let b = BotsListModel(client: c, store: MemoryPinStore())
        await b.load()
        XCTAssertTrue(b.loadFailed); XCTAssertTrue(b.loaded)
        XCTAssertEqual(b.connection, .unreachable(since: SampleData.now - 7_200_000))
        let s = SessionsListModel(client: c)
        await s.load()
        XCTAssertTrue(s.loadFailed)
    }

    func testEmptyListsAreEmptyNotFailed() async {
        let c = FakeEngineClient(scenario: .empty)
        let b = BotsListModel(client: c, store: MemoryPinStore())
        await b.load()
        XCTAssertTrue(b.loaded); XCTAssertFalse(b.loadFailed); XCTAssertTrue(b.rows.isEmpty)
        let s = SessionsListModel(client: c)
        await s.load()
        XCTAssertTrue(s.groups.isEmpty)
    }

    func testNewSessionUsesTheSelectedComputerAndFolder() async {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.load()
        m.environment = "Workstation"
        m.pickedFolder = "home/Workstation/project"
        let id = await m.start()
        XCTAssertNotNil(id)
        let requests = await c.started
        XCTAssertEqual(requests.last?.computer, "Workstation")
        XCTAssertEqual(requests.last?.root, "home/Workstation/project")
    }

    /// Another environment starts it with its own agents and folders, a chat as well, and says itself why it can't.
    func testAnotherEnvironmentIsAskedAndAnswersForItself() async {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.load()
        await m.move(to: "Workstation")
        var asked = await c.asked
        XCTAssertEqual(asked, [nil, "Workstation"])
        XCTAssertTrue(m.folders.allSatisfy { $0.hasPrefix("home/Workstation/") })
        m.typedFolder = "~/project"
        _ = await m.start()
        var requests = await c.started
        XCTAssertEqual(requests.last?.root, "home/Workstation/project")
        m.begin(chat: true)
        // Its agent's models are read first; the button rests until then.
        while m.loading { await Task.yield() }
        _ = await m.start()
        requests = await c.started
        XCTAssertEqual(requests.last?.computer, "Workstation")
        XCTAssertEqual(requests.last?.chat, true)
        await c.refuseStarts("Workstation can't be reached now.")
        let none = await m.start()
        XCTAssertNil(none)
        XCTAssertEqual(m.errorText, "Workstation can't be reached now.")
        await m.move(to: "Studio")
        XCTAssertNil(m.environment); XCTAssertNil(m.errorText)
        asked = await c.asked
        XCTAssertEqual(asked.last, .some(nil))
    }

    /// Started on an environment that can't be reached now: said as it is, not as an error, and what was started is kept instead of started again.
    func testAStartOnAnEnvironmentThatIsAwayIsSaidAndKept() async throws {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.load()
        m.firstMessage = "Fix the login"
        await c.startAway("Laptop can't be reached now, and your session was started there. It is in your list when it is back.")
        let none = await m.start()
        XCTAssertNil(none)
        XCTAssertNil(m.errorText)
        XCTAssertEqual(m.note, "Laptop can't be reached now, and your session was started there. It is in your list when it is back.")
        XCTAssertNotNil(m.pendingID, "the one that was started")
        XCTAssertEqual(m.firstMessage, "Fix the login")
        m.noted()
        XCTAssertNil(m.note); XCTAssertNil(m.pendingID)
    }

    func testCanvasLinksAndRoutineDatesDecodeFromEngineRecords() throws {
        let decoder = JSONDecoder()
        let session = try decoder.decode(SessionConnection.self, from: Data(#"{"from":{"end":"session","session":"a"},"to":{"session":"b"},"count":3}"#.utf8))
        XCTAssertEqual(session.from.session, "a")
        XCTAssertEqual(session.to.session, "b")
        let person = try decoder.decode(SessionConnection.self, from: Data(#"{"from":{"end":"user"},"to":{"session":"b"}}"#.utf8))
        XCTAssertNil(person.from.session)
        let routine = try decoder.decode(PhoneRoutine.self, from: Data(#"{"id":"r","name":"Report","bot":"a","state":"active","triggers":[],"lastRunAt":1234}"#.utf8))
        XCTAssertEqual(routine.lastRunAt, 1234)
        XCTAssertNil(routine.nextRunAt)
    }

    func testNewSessionPreselectsLastUsedAndStarts() async throws {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.load()
        XCTAssertEqual(m.backend, "claude-code")                   // the last used agent
        XCTAssertEqual(m.model, "claude-sonnet"); XCTAssertEqual(m.effort, "medium")
        XCTAssertEqual(m.folders.first, "home/Studio/moss")       // folders of existing sessions first
        XCTAssertEqual(m.folder, "home/Studio/moss")
        m.typedFolder = "  home/Studio/new-thing "
        XCTAssertEqual(m.folder, "home/Studio/new-thing")
        let id = await m.start()
        XCTAssertNotNil(id)
        let started = await c.started
        XCTAssertEqual(started.first, StartRequest(backend: "claude-code", computer: "Studio", root: "home/Studio/new-thing", model: "claude-sonnet", effort: "medium"))
        let list = try await c.sessions()
        XCTAssertTrue(list.contains { $0.id == id })
    }

    func testNewSessionDefaultsFollowTheAgentChosen() async {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.load()
        m.backend = "moss-code"
        for _ in 0..<150 where m.options?.backend != "moss-code" { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(m.model, "kimi-k3"); XCTAssertEqual(m.effort, "medium")   // no recent choice: the defaults
        m.backend = "gemini"
        for _ in 0..<150 where m.options?.backend != "gemini" { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(m.options?.known, false); XCTAssertNil(m.model)
    }

    func testNewSessionKeepsThePersonsAgentThroughAReload() async {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.load()
        XCTAssertEqual(m.backend, "claude-code")                   // the last used agent
        m.backend = "moss-code"                                     // the person picks another one
        for _ in 0..<150 where m.options?.backend != "moss-code" { try? await Task.sleep(for: .milliseconds(20)) }
        await m.load()                                              // the picker's page returns, or the list is read again
        XCTAssertEqual(m.backend, "moss-code")
        XCTAssertEqual(m.options?.backend, "moss-code")
        XCTAssertEqual(m.model, "kimi-k3"); XCTAssertEqual(m.effort, "medium")
        let id = await m.start()
        XCTAssertNotNil(id)
        let started = await c.started
        XCTAssertEqual(started.first?.backend, "moss-code"); XCTAssertEqual(started.first?.model, "kimi-k3")
    }

    func testRetryKeepsStartChoices() async {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.open()
        m.model = "claude-opus"
        m.effort = "low"
        m.pickedFolder = m.folders.last
        let folder = m.folder
        await c.setFail(.init("down"))
        await m.load()
        XCTAssertTrue(m.loadFailed)
        await m.load()
        XCTAssertFalse(m.loadFailed)
        XCTAssertEqual(m.model, "claude-opus")
        XCTAssertEqual(m.effort, "low")
        XCTAssertEqual(m.folder, folder)
    }

    func testNewSessionOpenedAfreshStartsOnTheLastUsedAgent() async {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.open()
        m.backend = "codex"                                         // picked, then the screen was closed without starting
        for _ in 0..<150 where m.options?.backend != "codex" { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(m.model, "gpt-5-codex"); XCTAssertEqual(m.effort, "high")   // its own last choice
        await m.open()
        XCTAssertEqual(m.backend, "claude-code")                   // the last used agent again
        XCTAssertEqual(m.options?.backend, "claude-code")
        XCTAssertEqual(m.model, "claude-sonnet"); XCTAssertEqual(m.effort, "medium")
    }

    func testNewSessionRefusesTheMossHomeAndEmptyFolders() async {
        let c = fake()
        let m = NewSessionModel(client: c, computer: "Studio")
        await m.load()
        m.typedFolder = "home/.moss"
        let id = await m.start()
        XCTAssertNil(id); XCTAssertNotNil(m.errorText)
        m.typedFolder = "../x"
        let id2 = await m.start()
        XCTAssertNil(id2)
    }

    func testSettingsLastSeenAndUnpair() async {
        let c = FakeEngineClient(scenario: .unreachable)
        let m = SettingsModel(client: c, version: "1.0 (1)")
        await m.load()
        XCTAssertEqual(m.computer?.name, "Studio")
        XCTAssertEqual(m.lastSeenText(now: SampleData.now), "Last seen 2 hours ago")
        await m.unpair()
        XCTAssertNil(m.computer)
        let p = await c.pairedComputer
        XCTAssertNil(p)
        let n = await c.unpairCount
        XCTAssertEqual(n, 1)
    }

    func testPairingHappyPath() async {
        let c = fake(.unpaired)
        let p = PairingModel(client: c, app: .moss)
        await p.scanned("moss-pair:abc")
        guard case .confirming(let prop) = p.step else { return XCTFail("\(p.step)") }
        XCTAssertEqual(prop.words.count, 4)
        await p.confirm()
        XCTAssertEqual(p.step, .paired(PairedComputer(name: "Studio", deviceName: "Phone")))
        let paired = await c.pairedComputer
        XCTAssertNotNil(paired)
    }

    func testPairingRejectsForeignCodeAndCanCancel() async {
        let c = fake(.unpaired)
        let p = PairingModel(client: c, app: .moss)
        await p.scanned("https://example.com")
        XCTAssertEqual(p.step, .failed(.unreadableCode))
        p.retry()
        await p.scanned("moss-pair:abc")
        await p.cancel()
        XCTAssertEqual(p.step, .scanning)
        let paired = await c.pairedComputer
        XCTAssertNil(paired)
    }

    func testComposerOffersOnlyWhatIsBehindADoor() async {
        let c = fake()
        let bot = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await bot.loadComposer()
        XCTAssertEqual(bot.offers?.pictures, true)
        XCTAssertTrue(bot.offers?.models.isEmpty ?? false)           // a bot's phone composer has no Model row
        XCTAssertTrue(bot.offers?.efforts.isEmpty ?? false)          // and no Effort row
        let code = ConversationModel(source: .session(SampleData.sessions[1]), client: c)
        await code.loadComposer()
        XCTAssertFalse(code.offers?.models.isEmpty ?? true)
        let first = code.offers!.efforts[0]
        await code.setEffort(first)
        XCTAssertEqual(code.offers?.effort, first)
    }

    func testReturnCanRetryABotsAnswersAfterALostConnection() async {
        var attempts: [[String: String]] = []
        let run = QuestionRun(SampleData.twoQuestions, onSubmit: { _, answers in
            attempts.append(answers)
            return attempts.count == 2
        }, onSkip: nil)
        run.cards = true
        XCTAssertTrue(run.pick(number: 1))
        XCTAssertTrue(run.pick(number: 2))
        // The second question takes several choices. Return submits the picks.
        run.goOn()
        await barEventually("the first send finishes") { !run.sending }
        XCTAssertEqual(attempts.count, 1)
        XCTAssertEqual(run.turn, 1)
        XCTAssertTrue(run.draft.isPicked(0, in: 0))
        XCTAssertTrue(run.draft.isPicked(1, in: 1))
        run.goOn()
        await barEventually("the retry finishes") { !run.sending }
        XCTAssertEqual(attempts.count, 2)
        XCTAssertEqual(attempts.first, attempts.last)
        XCTAssertNil(run.turn)
    }

    func testASuccessfulAnswerClearsTheEarlierFailure() async throws {
        let c = fake()
        let m = ConversationModel(source: .session(SampleData.sessions.first { $0.id == "c4" }!), client: c)
        await m.loadComposer()
        let q = try XCTUnwrap(m.question)
        await c.setFail(.init("offline"))
        let refused = await m.answerQuestion(["Tag colour": "Green"], to: q)
        XCTAssertFalse(refused)
        XCTAssertNotNil(m.errorText)
        let accepted = await m.answerQuestion(["Tag colour": "Green"], to: q)
        XCTAssertTrue(accepted)
        XCTAssertNil(m.errorText)
    }

    func testQuestionIsAnsweredOnce() async {
        let c = fake()
        let m = ConversationModel(source: .session(SampleData.sessions.first { $0.id == "c4" }!), client: c)
        await m.loadComposer()
        XCTAssertNotNil(m.question)
        let ok = await m.answerQuestion(["Tag colour": "Green"], to: m.question!)
        XCTAssertTrue(ok); XCTAssertNil(m.question)
        await m.loadComposer()
        XCTAssertNil(m.question)
    }

    /// A question can be skipped (a bot's stays open across turns until answered or skipped), and one closed on another
    /// device leaves this phone live: the next press says so instead of "still waiting".
    func testAQuestionIsSkippedHereOrLeavesWhenClosedElsewhere() async {
        let c = fake()
        let m = ConversationModel(source: .session(SampleData.sessions.first { $0.id == "c4" }!), client: c)
        await m.loadComposer()
        let q = try? XCTUnwrap(m.question)
        XCTAssertNotNil(q)
        XCTAssertTrue(m.canSkipQuestion)
        let skipped = await m.skipQuestion(m.question!)
        XCTAssertTrue(skipped); XCTAssertNil(m.question, "skipped: the composer is back")
        let sent = await c.questionsSkipped
        XCTAssertEqual(sent, ["ask_1"])

        // An agent's question from an environment that doesn't say it takes a skip: none is offered, nothing is sent.
        let older = fake()
        let m0 = ConversationModel(source: .session(SampleData.sessions.first { $0.id == "c5" }!), client: older)
        await m0.loadComposer()
        XCTAssertNotNil(m0.question); XCTAssertFalse(m0.canSkipQuestion)
        let none = await m0.skipQuestion(m0.question!)
        let nothing = await older.questionsSkipped
        XCTAssertFalse(none); XCTAssertNotNil(m0.question); XCTAssertEqual(nothing, [])

        let c2 = fake()
        let m2 = ConversationModel(source: .session(SampleData.sessions.first { $0.id == "c4" }!), client: c2)
        await m2.loadComposer()
        XCTAssertNotNil(m2.question)
        await c2.closeQuestionElsewhere(session: "c4", callId: "ask_1")
        m2.apply(.questionChanged(subject: "c4"))
        for _ in 0..<50 where m2.question != nil { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(m2.question, "closed on another device: it leaves this phone without a reopen")
    }

    /// A question drawn where it was asked takes how it ended, live; the person's answer names it.
    func testAQuestionWhereItWasAskedShowsHowItEnded() async {
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        let sid = SampleData.bots[0].mainSession
        await m.load()
        let asked = ChatMessage(id: "q1", role: .question, text: "Which colour?", at: 1,
                                question: AskedQuestion(callId: "ask_9", header: "Tag", text: "Which colour?", options: ["Green", "Amber"]))
        m.apply(.message(subject: sid, asked))
        XCTAssertEqual(m.messages.last?.question?.state, .open)
        m.apply(.questionResolved(subject: sid, callId: "ask_9", state: .skipped))
        XCTAssertEqual(m.messages.first { $0.id == "q1" }?.question?.state, .skipped, "skipped on another device: drawn closed and Skipped")
        m.apply(.questionResolved(subject: "elsewhere", callId: "ask_9", state: .answered))
        XCTAssertEqual(m.messages.first { $0.id == "q1" }?.question?.state, .skipped, "another conversation's event changes nothing here")
    }

    /// A coding session's answer stands with its question: several choices are one text, in the order they were offered.
    func testACodingSessionsAnswerStandsWithItsQuestion() async {
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: fake())
        let sid = SampleData.bots[0].mainSession
        await m.load()
        let part = AskedQuestion.Part(text: "Which parts?", options: ["Search", "Orders", "All (Recommended)"], multi: true)
        m.apply(.message(subject: sid, ChatMessage(id: "q1", role: .question, text: part.text, at: 1, question: AskedQuestion(callId: "ask_9", parts: [part]))))
        m.apply(.questionResolved(subject: sid, callId: "ask_9", state: .answered, given: [.init(question: part.text, answer: "Orders, Search, the footer, too")]))
        XCTAssertEqual(m.messages.first { $0.id == "q1" }?.question?.given?.first.map { part.given($0.answer) }, "Search, Orders, the footer, too")
        XCTAssertEqual(part.given("All (Recommended)"), "All")
        XCTAssertEqual(part.given("Search and Orders"), "Search and Orders", "own words that begin as a choice does")
    }

    /// A bot deleted on the computer: its conversation says so and sends nothing more; lists drop deleted bots and sessions.
    func testADeletedBotOrSessionLeavesTheListsAndItsConversation() async {
        let c = fake()
        let bot = SampleData.bots[0]
        let m = ConversationModel(source: .bot(bot), client: c)
        await m.load()
        m.apply(.botRemoved(id: bot.id))
        XCTAssertTrue(m.gone)
        XCTAssertNotNil(m.errorText)
        m.draft = "still there?"
        let sent = await m.send()
        XCTAssertFalse(sent, "nothing is sent to a deleted bot")

        let code = ConversationModel(source: .session(SampleData.sessions[0]), client: c)
        await code.load()
        code.apply(.sessionRemoved(id: "not-this-one"))
        XCTAssertFalse(code.gone)
        code.apply(.sessionRemoved(id: SampleData.sessions[0].id))
        XCTAssertTrue(code.gone)

        let sessions = SessionsListModel(client: c)
        await sessions.load()
        let first = try? XCTUnwrap(sessions.sessions.first)
        if let first {
            sessions.apply(.sessionRemoved(id: first.id))
            XCTAssertFalse(sessions.sessions.contains { $0.id == first.id }, "a deleted session leaves the list live")
        }
    }

    /// One question replaced by another while the person is choosing: an answer (or a skip) made for the first is refused,
    /// nothing reaches the computer, and the second one waits for its own answer.
    func testAnAnswerForAReplacedQuestionAnswersNothing() async {
        let c = fake(.questionSwitch)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.loadComposer()
        let first = try? XCTUnwrap(m.question)
        XCTAssertEqual(first?.callId, "ask_four")
        await c.switchQuestion(SampleData.bots[0].mainSession)
        await m.refreshQuestion()
        XCTAssertEqual(m.question?.callId, "ask_two")
        let answered = await m.answerQuestion([SampleData.fourOptionQuestion.text: "Thursday"], to: SampleData.fourOptionQuestion)
        XCTAssertFalse(answered, "an answer chosen for the first question is not sent to the second")
        let skipped = await m.skipQuestion(SampleData.fourOptionQuestion)
        XCTAssertFalse(skipped)
        let sent = await c.questionsAnswered.count
        let skips = await c.questionsSkipped
        XCTAssertEqual(sent, 0); XCTAssertTrue(skips.isEmpty)
        XCTAssertEqual(m.question?.callId, "ask_two", "the second question still waits")
        XCTAssertNotNil(m.errorText, "the person is told nothing was sent")
    }

    /// What is picked and written on a question that waits stands when the person opens another session and comes back: the conversation is made
    /// anew then. Answered, skipped or replaced, nothing of it is left.
    func testAWaitingQuestionsPicksStandWhenAnotherSessionWasOpened() async throws {
        let c = fake(), drafts = HostDraftStore()
        func open(_ id: String, _ host: String = "default") async -> ConversationModel {
            let m = ConversationModel(source: .session(SampleData.sessions.first { $0.id == id }!), client: c, hostID: host, draftStore: drafts)
            await m.loadComposer()
            return m
        }
        /// The card as its view makes it.
        func card(_ m: ConversationModel) throws -> QuestionRun {
            let q = try XCTUnwrap(m.question)
            return QuestionRun(q, kept: m.work(on: q), onKeep: { m.keep($0) }, onSubmit: { await m.answerQuestion($1, to: $0) }, onSkip: { await m.skipQuestion($0) })
        }
        let first = await open("c4")
        try card(first).write("Teal, like the sea")
        let other = await open("c5")
        XCTAssertEqual(try card(other).other(0), "", "another session's question has its own")
        let elsewhere = await open("c4", "other-host")
        XCTAssertEqual(try card(elsewhere).other(0), "", "and so has another environment's")
        let again = await open("c4")
        XCTAssertEqual(try card(again).other(0), "Teal, like the sea")
        let taken = await again.answerQuestion(["Which colour should the new tag have?": "Teal"], to: try XCTUnwrap(again.question))
        XCTAssertTrue(taken)
        XCTAssertNil(drafts.work(host: "default", session: "c4"), "answered: nothing is left")
        try card(other).mark(1)
        XCTAssertNotNil(drafts.work(host: "default", session: "c5"))
        drafts.clear(host: "default")
        XCTAssertNil(drafts.work(host: "default", session: "c5"))
    }

    /// A bot's question of several: the picks, and which of them have their answer, stand; the words of a plan too. Another question begins anew.
    func testABotsPicksAndAPlansWordsStand() async throws {
        let c = fake(.questionSwitch), drafts = HostDraftStore(), bot = SampleData.bots[0]
        func open() async -> ConversationModel {
            let m = ConversationModel(source: .bot(bot), client: c, draftStore: drafts)
            await m.loadComposer()
            return m
        }
        let m = await open(), q = try XCTUnwrap(m.question)
        var draft = QuestionDraft(q); draft.toggle(3, in: 0)
        m.keep(QuestionWork(draft: draft, at: 0, ended: [0]))
        let again = await open()
        let run = QuestionRun(q, kept: again.work(on: q), onSubmit: { _, _ in true }, onSkip: nil)
        XCTAssertTrue(run.draft.isPicked(3, in: 0)); XCTAssertEqual(run.ended, [0])
        again.keep(words: "Smaller steps", on: q)
        XCTAssertEqual(again.work(on: q)?.draft.other[0], "Smaller steps")
        await c.switchQuestion(bot.mainSession)
        await again.refreshQuestion()
        XCTAssertNil(again.work(on: try XCTUnwrap(again.question)), "another question begins anew")
        again.keep(QuestionWork(draft: draft))
        XCTAssertNil(drafts.work(host: "default", session: bot.mainSession), "and one that is over keeps nothing")
    }

    /// How a closed question reads, in its four classes: the person's answer, a plugin's (with its id), one of the engine's
    /// endings, and anything unknown, which is neither answered nor withdrawn.
    func testAClosedQuestionReadsAsItsClass() {
        XCTAssertEqual(AskedQuestion.State.answered.status?.title, "Answered")
        let plugin = AskedQuestion.State.answeredByPlugin("acme.tools").status
        XCTAssertEqual(plugin?.title, "Answered by a plugin"); XCTAssertEqual(plugin?.detail, "acme.tools")
        XCTAssertEqual(AskedQuestion.State.withdrawn.status?.title, "Withdrawn")
        XCTAssertEqual(AskedQuestion.State.engineStopped.status?.title, "Ended: your environment stopped")
        let unknown = AskedQuestion.State.closed.status?.title
        XCTAssertEqual(unknown, "Closed")
        XCTAssertNotEqual(unknown, "Answered"); XCTAssertNotEqual(unknown, "Withdrawn")
        XCTAssertEqual(AskedQuestion.State.skipped.status?.title, "Skipped")
        XCTAssertNil(AskedQuestion.State.open.status)
    }

    /// A call of several questions is answered together: nothing goes until each has an answer, one question's pick never
    /// touches another's, a single-choice question keeps one pick, and each answer is keyed by its own question's text.
    func testACallOfSeveralQuestionsIsAnsweredTogether() async {
        let q = SampleData.twoQuestions
        var d = QuestionDraft(q)
        XCTAssertNil(d.answers); XCTAssertEqual(d.unanswered, 2)
        d.toggle(0, in: 0)
        XCTAssertNil(d.answers, "the second question has no answer yet")
        XCTAssertEqual(d.unanswered, 1)
        d.toggle(1, in: 0)
        XCTAssertEqual(d.answer(for: 0), "Saturday", "a single-choice question keeps one pick")
        XCTAssertFalse(d.isPicked(1, in: 1), "a pick in one question never shows in another")
        d.toggle(0, in: 1); d.toggle(2, in: 1)
        d.other[1] = "  near the door "
        XCTAssertEqual(d.answers, [q.questions[0].text: "Saturday", q.questions[1].text: "Window, Table, near the door"])
        d.toggle(9, in: 1); d.toggle(0, in: 7)
        XCTAssertEqual(d.answer(for: 1), "Window, Table, near the door", "an option or a question that isn't there changes nothing")

        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[2]), client: c)
        await m.loadComposer()
        XCTAssertEqual(m.question?.questions.count, 2, "every question of the call reaches the phone")
        let ok = await m.answerQuestion(try! XCTUnwrap(d.answers), to: q)
        XCTAssertTrue(ok)
        let sent = await c.questionsAnswered.last?.answers
        XCTAssertEqual(sent?.count, 2, "both answers go in one answer")

        // Two questions that read the same share the engine's one entry for that text: it holds both answers, each by its place.
        let twice = AskQuestion(callId: "ask_twice", questions: [
            .init(text: "Continue?", options: [.init(label: "Yes"), .init(label: "No")]),
            .init(text: "Continue?", options: [.init(label: "Yes"), .init(label: "No")]),
        ])
        XCTAssertTrue(twice.answerableHere)
        var t = QuestionDraft(twice)
        t.toggle(0, in: 0)
        XCTAssertNil(t.answers, "the second still needs its answer")
        t.toggle(1, in: 1)
        XCTAssertEqual(t.answers, ["Continue?": "Question 1: Yes\nQuestion 2: No"])
        var named = twice; named.questions[0].header = "Saturday"; named.questions[1].header = "Sunday"
        var n = QuestionDraft(named)
        n.toggle(0, in: 0); n.toggle(1, in: 1)
        XCTAssertEqual(n.answers, ["Continue?": "Saturday: Yes\nSunday: No"])
    }

    /// A picture from the camera or the library is staged as the desktop stages one: unchanged when it fits a staging
    /// request, scaled to a 1568-point long edge and written as JPEG only when it doesn't; something that isn't a
    /// picture is refused with a plain line.
    func testAChosenPhotoCannotBeLeftBehindWhileThePickerLoadsIt() async {
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        m.draft = "See this"
        await m.pickPicture {
            XCTAssertFalse(m.canSend)
            let went = await m.send()
            XCTAssertFalse(went)
            return nil
        }
        XCTAssertEqual(m.errorText, "That picture couldn't be added.")
        XCTAssertEqual(m.draft, "See this")
        XCTAssertTrue(m.canSend)
        let sent = await c.sent
        XCTAssertTrue(sent.isEmpty)
    }

    /// A HEIC can be shown to a model by a Mac alone, and a TIFF or BMP has no name the phone gives it: each goes as a JPEG.
    func testAPictureOfAnotherKindGoesAsAJPEG() throws {
        let format = UIGraphicsImageRendererFormat.default(); format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 20), format: format).image { ctx in
            UIColor.gray.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 40, height: 20))
        }
        for type in ["public.tiff", "com.microsoft.bmp", "public.heic"] {
            let other = NSMutableData()
            let destination = try XCTUnwrap(CGImageDestinationCreateWithData(other, type as CFString, 1, nil))
            CGImageDestinationAddImage(destination, try XCTUnwrap(image.cgImage), nil)
            XCTAssertTrue(CGImageDestinationFinalize(destination))
            let ready = try PicturePrep.prepare(other as Data)
            XCTAssertTrue(ready.data.starts(with: [0xFF, 0xD8, 0xFF]), "\(type) goes as a JPEG")
            XCTAssertEqual(UIImage(data: ready.data)?.size, CGSize(width: 40, height: 20))
        }
    }

    /// A photo held upright is stored lying, with a tag. Written again, its pixels stand upright and it has no tag to need.
    func testATurnedPhotoThatIsWrittenAgainStandsUpright() throws {
        let format = UIGraphicsImageRendererFormat.default(); format.scale = 1
        // Grainy: a flat one this small weighs no less when it is written again.
        let lying = UIGraphicsImageRenderer(size: CGSize(width: 80, height: 40), format: format).image { ctx in
            for y in 0..<40 {
                for x in 0..<80 {
                    UIColor(white: CGFloat((x * 37 + y * 91 + x * y * 13) % 101) / 100, alpha: 1).setFill(); ctx.fill(CGRect(x: x, y: y, width: 1, height: 1))
                }
            }
        }
        let photo = try XCTUnwrap(UIImage(cgImage: try XCTUnwrap(lying.cgImage), scale: 1, orientation: .right).jpegData(compressionQuality: 1))
        let ready = try PicturePrep.prepare(photo, maxBytes: photo.count - 1)
        let source = try XCTUnwrap(CGImageSourceCreateWithData(ready.data as CFData, nil))
        let said = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        XCTAssertEqual(said[kCGImagePropertyPixelWidth] as? Int, 40)
        XCTAssertEqual(said[kCGImagePropertyPixelHeight] as? Int, 80)
        XCTAssertEqual(said[kCGImagePropertyOrientation] as? Int ?? 1, 1)
    }

    /// A picked file stands in the box while it goes to the environment, and its cross takes it out again. An empty one is said to be empty.
    func testAPickedFileIsShownOnItsWayAndItsCrossStopsIt() async throws {
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.loadComposer()
        m.draft = "Look"
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        for stop in [false, true] {
            let url = folder.appending(path: "walk-\(stop).mp4")
            try Data("walk".utf8).write(to: url)
            await c.holdUpload()
            let going = Task { await m.pickFile(at: url) }
            await c.uploadIsOnItsWay()
            XCTAssertEqual(m.uploading.map(\.name), [url.lastPathComponent])
            XCTAssertFalse(m.canSend, "nothing is sent without it")
            if stop {
                m.stopComing(m.uploading[0])
                XCTAssertTrue(m.canSend, "Send doesn't wait for what was taken out")
            }
            await c.letUploadGo()
            await going.value
            XCTAssertTrue(m.uploading.isEmpty)
        }
        XCTAssertEqual(m.stagedFiles.map(\.name), ["walk-false.mp4"])
        let empty = folder.appending(path: "empty.txt")
        try Data().write(to: empty)
        await m.pickFile(at: empty)
        XCTAssertEqual(m.errorText, "That file is empty.")
        XCTAssertEqual(m.stagedFiles.count, 1)
    }

    func testAPictureIsReadiedAwayFromTheScreensThread() async throws {
        XCTAssertTrue(Thread.isMainThread)
        let out = try await PicturePrep.ready(Data("x".utf8)) { data in
            XCTAssertFalse(Thread.isMainThread)
            return (data, Data())
        }
        XCTAssertEqual(out.data, Data("x".utf8))
    }

    func testAPictureIsReadiedAsTheDesktopReadiesOne() async throws {
        let size = CGSize(width: 3136, height: 1000)
        let format = UIGraphicsImageRendererFormat.default(); format.scale = 1
        let image = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            for x in stride(from: 0, to: 3136, by: 16) {
                UIColor(hue: CGFloat(x) / 3136, saturation: 0.8, brightness: 0.9, alpha: 1).setFill()
                ctx.fill(CGRect(x: CGFloat(x), y: 0, width: 16, height: 1000))
            }
        }
        let png = try XCTUnwrap(image.pngData())
        let kept = try PicturePrep.prepare(png)
        XCTAssertEqual(kept.data, png, "it fits: its bytes go unchanged")
        XCTAssertFalse(kept.thumbnail.isEmpty)
        let shrunk = try PicturePrep.prepare(png, maxBytes: png.count - 1)
        XCTAssertTrue(shrunk.data.starts(with: [0xFF, 0xD8, 0xFF]), "written again as JPEG")
        XCTAssertLessThan(shrunk.data.count, png.count)
        XCTAssertEqual(UIImage(data: shrunk.data)?.size.width, 1568, "its long edge scaled to 1568")
        XCTAssertThrowsError(try PicturePrep.prepare(Data("not a picture".utf8)))

        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.loadComposer()
        await m.stagePicture(png)
        XCTAssertEqual(m.staged.count, 1, m.errorText ?? "")
        await m.stagePicture(Data("not a picture".utf8))
        XCTAssertEqual(m.errorText, "That picture couldn't be added.")
        XCTAssertEqual(m.staged.count, 1)
    }

    func testAReadErrorDoesNotSendTheBeginningOfAFileAsTheWholeFile() async {
        var calls = 0
        let bytes = ConversationModel.read(upTo: 100) { _ in
            calls += 1
            if calls == 1 { return Data([1, 2, 3]) }
            throw CocoaError(.fileReadUnknown)
        }
        XCTAssertNil(bytes)
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.stageFile(name: "Clip.mov", size: 12, data: bytes)
        XCTAssertEqual(m.errorText, "That file couldn't be read.")
        let staged = await c.stagedFiles
        XCTAssertTrue(staged.isEmpty)
    }

    func testAFileReadStopsOneByteOverTheLimitAndAcceptsEmptyFiles() {
        let over = ConversationModel.read(upTo: 3) { Data(count: $0) }
        XCTAssertEqual(over?.count, 4)
        let empty = ConversationModel.read(upTo: 3) { _ in nil }
        XCTAssertEqual(empty, Data())
    }

    func testFileOverTheLimitIsRefusedWithAPlainLine() async {
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.loadComposer()
        XCTAssertEqual(m.offers?.files, true)
        await m.stageFile(name: "big.zip", size: 60_000_000, data: Data())
        XCTAssertTrue(m.stagedFiles.isEmpty)
        XCTAssertTrue(m.errorText?.contains("too big") ?? false)
        await m.stageFile(name: "report.pdf", size: 1_200_000, data: Data(count: 1_200_000))
        XCTAssertEqual(m.stagedFiles.map(\.name), ["report.pdf"])
        m.unstageFile(m.stagedFiles[0])
        XCTAssertTrue(m.stagedFiles.isEmpty)
    }

    func testFilesAndPicturesCrossInChunksAndAMessageTakesTenFiles() async throws {
        let c = fake()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.loadComposer()
        await m.stageFile(name: "a.bin", size: 1_300_000, data: Data(count: 1_300_000))
        let received = await c.chunksReceived
        XCTAssertEqual(received, [524_288, 524_288, 251_424])
        XCTAssertTrue(received.allSatisfy { $0 <= StagingLimits.chunkSize })
        for i in 1..<10 { await m.stageFile(name: "f\(i)", size: 10, data: Data(count: 10)) }
        XCTAssertEqual(m.stagedFiles.count, 10)
        await m.stageFile(name: "eleventh", size: 10, data: Data(count: 10))
        XCTAssertEqual(m.stagedFiles.count, 10)
        XCTAssertTrue(m.errorText?.contains("10 files") ?? false)
        let path = try await c.stageImage(session: "s", data: Data(count: 1_100_000))
        XCTAssertFalse(path.isEmpty)
        let after = await c.chunksReceived
        XCTAssertEqual(after.suffix(3), [524_288, 524_288, 51_424])
    }

    func testAnswerNeedsTheCardThatWasDelivered() async throws {
        let c = fake()
        let shown = try await c.cards()
        var forged = shown[0]; forged.hash = "forged"
        do { try await c.answer(card: forged, option: forged.options[0]); XCTFail("answered a card it did not deliver") } catch {}
        var stranger = shown[0]; stranger.id = "card_unknown"
        do { try await c.answer(card: stranger, option: stranger.options[0]); XCTFail("answered an unknown card") } catch {}
        let ok = shown.first { $0.expiresAt > SampleData.now }!
        try await c.answer(card: ok, option: ok.options[0])
    }

    func testNewBotShowsTheEnginesRefusalInItsOwnWords() async {
        let c = fake(.botLimit)
        let m = NewBotModel(client: c)
        await m.load()
        m.name = "Hazel"
        let bot = await m.create()
        XCTAssertNil(bot)
        XCTAssertEqual(m.errorText, "This phone has made 5 bots today, the most a phone may make in a day. Try again tomorrow, or make it on \(SampleData.computerName).")
    }

    func testListsAreReadAgainWhenTheLinkComesBack() async throws {
        let c = fake()
        let bots = BotsListModel(client: c, store: MemoryPinStore())
        let sessions = SessionsListModel(client: c)
        let cards = CardsModel(client: c, app: .moss)
        bots.start(); sessions.start(); cards.start()
        // Loaded means the listener has subscribed to the events and read the lists once, so the reconnect below cannot be missed.
        let loaded = await waitUntil { bots.loaded && sessions.loaded && cards.loaded }
        XCTAssertTrue(loaded, "the lists never finished their first read")
        let before = bots.rows.count
        await c.setMuted(true)
        _ = try await c.createBot(name: "Gap", model: nil)      // changes while the link is down: no event reaches the app
        await c.setConnection(.unreachable(since: nil))
        await c.setMuted(false)
        await c.setConnection(.connected)
        _ = await waitUntil { bots.rows.count == before + 1 }
        XCTAssertEqual(bots.rows.count, before + 1)
        bots.stop(); sessions.stopListening(); cards.stopListening()
    }

    func testNewBotPreselectsTheDefaultModelAndCreates() async throws {
        let c = fake()
        let m = NewBotModel(client: c)
        await m.load()
        XCTAssertNotNil(m.model)
        XCTAssertFalse(m.canCreate)
        m.name = "Hazel"
        let bot = await m.create()
        XCTAssertEqual(bot?.name, "Hazel")
        let list = try await c.bots()
        XCTAssertTrue(list.contains { $0.name == "Hazel" })
    }

    func testWhatANewBotShouldDoIsItsInstructionsAndEmptyIsTheBotOfToday() async throws {
        let c = fake()
        let m = NewBotModel(client: c)
        await m.load()
        m.name = "Cook"; m.task = "  Plan our meals.\nWe don't eat fish.\n"
        let made = await m.create()
        let cook = try XCTUnwrap(made)
        let told = try await c.host(HostRequest.instructions(cook.id))
        XCTAssertEqual(told, "Plan our meals.\nWe don't eat fish.")
        XCTAssertEqual([m.name, m.task], ["", ""], "the next one starts empty")
        m.name = "Hazel"; m.task = " \n "
        let second = await m.create()
        let plain = try XCTUnwrap(second)
        let nothing = try await c.host(HostRequest.instructions(plain.id))
        XCTAssertEqual(nothing, "")
    }

    func testARefusedMakeKeepsTheNameAndTheWords() async {
        let m = NewBotModel(client: fake(.botLimit))
        await m.load()
        m.name = "Hazel"; m.task = "Water the plants."
        let bot = await m.create()
        XCTAssertNil(bot)
        XCTAssertEqual([m.name, m.task], ["Hazel", "Water the plants."])
    }
}
