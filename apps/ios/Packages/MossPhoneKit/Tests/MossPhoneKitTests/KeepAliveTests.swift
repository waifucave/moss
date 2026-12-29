import XCTest
@testable import MossPhoneKit

/// The time the system grants, as a test sees it: how often it was asked for and given back.
@MainActor
final class FakeGrace: GraceHolder {
    var begun = 0
    var ended = 0
    func begin() { begun += 1 }
    func end() { ended += 1 }
}

/// Putting an app away and coming back: the grace is held while away, the phone dials the computer at once on the return, and
/// until the link is up the screens keep what they showed with a quiet "Reconnecting…" line and no "Can't reach" notice.
@MainActor
final class KeepAliveTests: XCTestCase {
    func testMissedEventsRestoreBotOrderAndNoticesEvenWithoutADisconnect() async throws {
        let c = FakeEngineClient(scenario: .notices)
        let bots = BotsListModel(client: c, store: MemoryPinStore())
        let notices = NoticesModel(client: c)
        bots.start()
        notices.start()
        defer { bots.stop(); notices.stopListening() }
        await barEventually("the lists") { bots.loaded && notices.loaded }
        XCTAssertFalse(bots.isPinned("pip"))
        XCTAssertEqual(notices.notices.count, 3)
        await c.setMuted(true)
        await c.orderElsewhere(BotOrder(pinned: ["pip"]))
        try await c.noticesDismiss(id: "n2")
        await c.setMuted(false)
        await c.missEvents()
        await barEventually("both lists reflect the missed changes") {
            bots.isPinned("pip") && notices.notices.map(\.id) == ["n3", "n1"]
        }
    }

    func testBotOpenedOfflineGetsItsPageQuestionAndAttachmentsWithoutSendingTheDraft() async throws {
        let c = FakeEngineClient(scenario: .idle)
        let bot = try XCTUnwrap(SampleData.bots.first { $0.mainSession == "s_luna" })
        let m = ConversationModel(source: .bot(bot), client: c)
        await c.setConversation(bot.mainSession, [ChatMessage(id: "earlier", role: .bot, text: "Hello", at: 1)])
        await c.dropLink()
        await m.load()
        await m.loadComposer()
        XCTAssertTrue(m.initialLoadFailed)
        XCTAssertNil(m.offers)
        m.draft = "Keep this"
        await m.send()
        let retry = try XCTUnwrap(m.failedSend?.id)
        await c.comeBack()
        m.apply(.connection(.connected))
        await barEventually("the page and composer both come back") {
            !m.messages.isEmpty && m.question != nil && m.offers?.pictures == true && m.offers?.files == true
        }
        XCTAssertEqual(m.draft, "Keep this")
        XCTAssertEqual(m.failedSend?.id, retry)
        XCTAssertEqual(m.errorText, "Your message wasn't sent. It is still here.")
        let sent = await c.sent
        XCTAssertTrue(sent.isEmpty)
        await m.retry()
        let retried = await c.sent, answers = await c.questionsAnswered
        XCTAssertEqual(retried.map(\.clientMessageId), [retry])
        XCTAssertTrue(answers.isEmpty, "Retry is not an answer to a question that arrived later")
        XCTAssertNotNil(m.question)
    }

    func testBotKeepsItsQuestionThroughAFailedReadAndDropsItAfterAMissedAnswer() async throws {
        let c = FakeEngineClient(scenario: .idle)
        let bot = try XCTUnwrap(SampleData.bots.first { $0.mainSession == "s_luna" })
        let m = ConversationModel(source: .bot(bot), client: c)
        await m.load()
        await m.loadComposer()
        let question = try XCTUnwrap(m.question)
        await c.dropLink()
        await m.loadComposer()
        XCTAssertEqual(m.question, question)
        XCTAssertEqual(m.offers?.pictures, true)
        await c.closeQuestionElsewhere(session: bot.mainSession, callId: question.callId)
        await c.comeBack()
        m.apply(.eventsMissed)
        await barEventually("the answered question leaves") { m.question == nil }
    }

    func testMossBackFromTheBackgroundDialsAtOnceAndKeepsTheBotsAndTheConversation() async {
        let c = FakeEngineClient(scenario: .idle)
        let grace = FakeGrace()
        let link = LinkKeeper(client: c, grace: grace)
        link.start()
        let bots = BotsListModel(client: c, store: MemoryPinStore())
        bots.start()
        await barEventually("the bots") { bots.loaded && !bots.rows.isEmpty }
        let alpha = bots.rows.first { $0.id == "alpha" }!.bot
        let conversation = ConversationModel(source: .bot(alpha), client: c)
        conversation.link = link
        conversation.start()
        await barEventually("the conversation") { conversation.loaded && !conversation.messages.isEmpty }
        let rows = bots.rows.map(\.id)
        let messages = conversation.messages.map(\.id)

        // Put away: the grace is held; the computer then closes the link as silent, and answers the phone's dial only later.
        link.wentToBackground()
        XCTAssertEqual(grace.begun, 1)
        await c.setHoldsDial(true)
        await c.dropLink()
        await barEventually("the link gone") { bots.connection != .connected }
        // A read while the link is down fails, and what is shown stays.
        await bots.load()
        await conversation.load()

        // Back in front.
        await link.returnedToFront()
        XCTAssertEqual(grace.ended, 1, "the time is given back")
        let dials = await c.networkChangedCount
        XCTAssertEqual(dials, 1, "dialled once, at once, on the return")
        XCTAssertTrue(link.reconnecting)
        XCTAssertEqual(LinkNotice.of(connection: bots.connection, loadFailed: bots.loadFailed, reconnecting: link.reconnecting), .reconnecting, "the quiet line, not the notice")
        XCTAssertEqual(bots.rows.map(\.id), rows, "the bots as they were")
        XCTAssertEqual(conversation.messages.map(\.id), messages, "the conversation as it was")
        XCTAssertEqual(conversation.statusLine, reconnectingText)
        XCTAssertTrue(conversation.reconnecting, "shown in the fixed bar under the top, wherever the person is")
        XCTAssertNil(conversation.errorText, "no error under it")
        XCTAssertFalse(conversation.isRunning, "the quiet line is not a turn")

        // The computer answers: live again, the line goes.
        await c.comeBack()
        await barEventually("live again") { !link.reconnecting && bots.connection == .connected && !bots.loadFailed }
        XCTAssertEqual(LinkNotice.of(connection: bots.connection, loadFailed: bots.loadFailed, reconnecting: link.reconnecting), LinkNotice.none)
        XCTAssertNil(conversation.statusLine)
        XCTAssertEqual(bots.rows.map(\.id), rows)
    }

    func testMossCodeBackFromTheBackgroundDialsAtOnceAndKeepsTheSessionsAndTheConversation() async {
        let (c, list, bar) = await makeBar()
        let grace = FakeGrace()
        let link = LinkKeeper(client: c, grace: grace, dial: { await bar.returnedToFront() })
        bar.link = link
        link.start()
        // The sessions screen follows the list (it reads it again when the link is back), as the app's screen starts it.
        list.start()
        let conversation = bar.conversation(for: bar.items[0].row)
        await barEventually("the conversation") { conversation.loaded && !conversation.messages.isEmpty }
        let sessions = list.sessions.map(\.id)
        let messages = conversation.messages.map(\.id)

        link.wentToBackground()
        XCTAssertEqual(grace.begun, 1)
        await c.setHoldsDial(true)
        await c.dropLink()
        await barEventually("the link gone") { list.connection != .connected }
        await list.load()

        await link.returnedToFront()
        XCTAssertEqual(grace.ended, 1)
        let dials = await c.networkChangedCount
        XCTAssertEqual(dials, 1, "dialled once, at once, on the return")
        XCTAssertEqual(LinkNotice.of(connection: list.connection, loadFailed: list.loadFailed, reconnecting: link.reconnecting), .reconnecting)
        XCTAssertEqual(list.sessions.map(\.id), sessions, "the sessions as they were")
        XCTAssertEqual(conversation.messages.map(\.id), messages, "the conversation as it was")
        XCTAssertEqual(conversation.statusLine, reconnectingText)
        XCTAssertTrue(conversation.reconnecting, "shown in the fixed bar under the top, wherever the person is")
        XCTAssertNil(conversation.errorText)

        await c.comeBack()
        await barEventually("live again") { !link.reconnecting && list.connection == .connected && !list.loadFailed }
        XCTAssertNil(conversation.statusLine)
        XCTAssertEqual(list.sessions.map(\.id), sessions)
    }

    /// The quiet line stands in for the notice only for a while: a link still down after the window shows the notice again,
    /// and coming back to the front starts the window again.
    func testTheQuietLineLastsTheWindowThenTheNoticeIsBack() async {
        let c = FakeEngineClient(scenario: .idle)
        await c.setHoldsDial(true)
        let link = LinkKeeper(client: c, window: .milliseconds(300))
        link.heard(.connected)
        XCTAssertFalse(link.reconnecting)
        link.heard(.unreachable(since: nil))
        XCTAssertTrue(link.reconnecting, "dropped: coming back")
        await barEventually("past the window", timeout: 3) { !link.reconnecting }
        XCTAssertEqual(LinkNotice.of(connection: .unreachable(since: nil), loadFailed: true, reconnecting: link.reconnecting), .unreachable)
        await link.returnedToFront()
        XCTAssertTrue(link.reconnecting, "back in front: the window starts again")
        link.heard(.connected)
        XCTAssertFalse(link.reconnecting)
    }

    /// Past the window the quiet line stays while the link says it is too soon to tell, and the notice comes once it can't be reached.
    func testTheNoticeComesWhenItIsTrueNotWhenATimeIsUp() async {
        let c = FakeEngineClient(scenario: .idle)
        await c.setReach(.trying)
        let link = LinkKeeper(client: c, window: .milliseconds(100))
        link.start()
        await c.dropLink()
        await barEventually("the quiet line") { link.reconnecting }
        try? await Task.sleep(for: .milliseconds(700))
        XCTAssertTrue(link.reconnecting)
        await c.setReach(.cantReach)
        await barEventually("the notice") { !link.reconnecting }
        link.stop()
    }
}
