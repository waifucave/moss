import Foundation
import XCTest
@testable import MossPhoneKit

/// The mark on the person's own message over a log's events (the desktop's `project.ts` rules), in the phone's words.
final class DeliveryTests: XCTestCase {
    func testQueuedThenTakenIsAcknowledged() {
        var t = DeliveryTracker()
        XCTAssertEqual(t.message(seq: 12, queued: true), .queued)
        XCTAssertEqual(t.delivery([12], .taken, why: nil, at: 13), [MarkChange(seq: 12, mark: .taken)])
        XCTAssertEqual(t.mark(12), .taken)
    }

    func testTurnAcknowledgesBothQueuedAndDirectMessages() {
        var t = DeliveryTracker()
        t.message(seq: 12, queued: true)
        t.message(seq: 13, queued: false)
        XCTAssertEqual(t.turnStarted([12, 13], at: 14), [MarkChange(seq: 12, mark: .taken), MarkChange(seq: 13, mark: .taken)])
        XCTAssertEqual(t.mark(12), .taken)
    }

    /// An environment that tells the two apart: a turn's start ends the waiting, and the message is seen once its request went out.
    func testAMessageIsSeenOnceItsRequestWentOut() {
        var t = DeliveryTracker()
        t.message(seq: 12, queued: true)
        t.message(seq: 13, queued: false)
        XCTAssertEqual(t.turnStarted([12, 13], at: 14, tellsSent: true), [MarkChange(seq: 12, mark: nil)])
        XCTAssertNil(t.mark(12))
        XCTAssertNil(t.mark(13))
        XCTAssertEqual(t.delivery([12, 13], .taken, why: nil, at: 15), [MarkChange(seq: 12, mark: .taken), MarkChange(seq: 13, mark: .taken)])
        // Back in line and out again: its second request says so anew.
        _ = t.delivery([13], .waiting, why: nil, at: 16)
        XCTAssertEqual(t.turnStarted([13], at: 17, tellsSent: true), [MarkChange(seq: 13, mark: nil)])
        XCTAssertEqual(t.mark(12), .taken)
        // Paged back to later, the turn's start changes nothing that came after it.
        XCTAssertTrue(t.turnStarted([12, 13], at: 14, tellsSent: true).isEmpty)
        XCTAssertEqual(t.mark(12), .taken)
    }

    func testOnlyExplicitlyTakenNewestBotMessageSaysSeen() {
        var t = DeliveryTracker()
        XCTAssertNil(t.message(seq: 4, queued: false))
        XCTAssertTrue(t.turnStarted([], at: 5).isEmpty)
        XCTAssertNil(t.mark(4))
        _ = t.turnStarted([4], at: 6)
        XCTAssertEqual(t.mark(4)?.visible(in: .bot, newest: true)?.label, "Seen")
        XCTAssertNil(t.mark(4)?.visible(in: .bot, newest: false))
        XCTAssertNil(t.mark(4)?.visible(in: .codingSession, newest: true))
        _ = t.delivery([4], .waiting, why: nil, at: 7)
        XCTAssertEqual(t.mark(4)?.visible(in: .bot, newest: true), .queued)
        _ = t.delivery([4], .taken, why: nil, at: 8)
        _ = t.delivery([4], .notDelivered, why: "failed", at: 9)
        XCTAssertEqual(t.mark(4)?.visible(in: .bot, newest: true), .notDelivered(why: "failed"))
        XCTAssertEqual(t.mark(4)?.visible(in: .bot, newest: false), .notDelivered(why: "failed"))
        XCTAssertTrue(t.turnStarted([4], at: 6).isEmpty)
    }

    func testWaitingThenNotDeliveredSaysWhy() {
        var t = DeliveryTracker()
        t.message(seq: 12, queued: false)
        XCTAssertEqual(t.delivery([12], .waiting, why: nil, at: 13), [MarkChange(seq: 12, mark: .queued)])
        _ = t.delivery([12], .notDelivered, why: "its turn failed", at: 14)
        XCTAssertEqual(t.mark(12)?.label, "Not delivered: its turn failed")
        XCTAssertEqual(t.mark(12)?.word, "Not delivered")
    }

    func testTheStopWhyReadsNotRun() {
        var t = DeliveryTracker()
        t.message(seq: 12, queued: true)
        _ = t.delivery([12], .notDelivered, why: DeliveryWords.stoppedBeforeRunWhy, at: 13)
        XCTAssertEqual(t.mark(12)?.label, "Not run: you pressed Stop before it ran")
        XCTAssertEqual(t.mark(12)?.word, "Not run")
    }

    func testADroppedMessageWithNoWhyIsJustNotDelivered() {
        var t = DeliveryTracker()
        t.message(seq: 1, queued: false)
        _ = t.delivery([1], .notDelivered, why: nil, at: 2)
        XCTAssertEqual(t.mark(1)?.label, "Not delivered")
    }

    func testTakenClearsAnyEarlierMarkWhenItsSeqIsNewer() {
        var t = DeliveryTracker()
        t.message(seq: 1, queued: false)
        _ = t.delivery([1], .notDelivered, why: "x", at: 2)
        XCTAssertEqual(t.delivery([1], .taken, why: nil, at: 3), [MarkChange(seq: 1, mark: .taken)])
        XCTAssertEqual(t.mark(1), .taken)
    }

    func testAChangeReadBeforeItsMessageAppliesWhenTheMessageComes() {
        // Pages are read newest first: the turn start is known before the queued message.
        var t = DeliveryTracker()
        XCTAssertEqual(t.turnStarted([7], at: 9), [])
        XCTAssertEqual(t.message(seq: 7, queued: true), .taken)
    }

    func testTheLatestEventBySeqWinsWhicheverPageReadItLast() {
        // Not delivered at seq 20, then a `waiting` at seq 15 read later (an older page): the mark stays "Not delivered".
        var t = DeliveryTracker()
        t.message(seq: 8, queued: true)
        _ = t.delivery([8], .notDelivered, why: "newer", at: 20)
        XCTAssertEqual(t.delivery([8], .waiting, why: nil, at: 15), [])
        XCTAssertEqual(t.mark(8)?.label, "Not delivered: newer")
        // The same when the message itself is read last.
        var u = DeliveryTracker()
        _ = u.delivery([8], .notDelivered, why: "newer", at: 20)
        _ = u.delivery([8], .waiting, why: nil, at: 15)
        XCTAssertEqual(u.message(seq: 8, queued: true)?.label, "Not delivered: newer")
    }

    func testATurnStartClearsAnyEarlierMarkButNeverPutsOneBack() {
        var t = DeliveryTracker()
        t.message(seq: 5, queued: false)
        XCTAssertEqual(t.turnStarted([5], at: 6), [MarkChange(seq: 5, mark: .taken)])
        XCTAssertEqual(t.mark(5), .taken)
        _ = t.delivery([5], .notDelivered, why: "x", at: 7)
        XCTAssertEqual(t.turnStarted([5], at: 9), [MarkChange(seq: 5, mark: .taken)])
        // An older change read later changes nothing.
        _ = t.delivery([5], .waiting, why: nil, at: 8)
        XCTAssertEqual(t.mark(5), .taken)
    }

    func testAMessageReadAgainFromAnOlderPageKeepsWhatANewerEventSettled() {
        // Queued at seq 5, then not delivered at seq 7 live; the message is read again from a page without seq 7.
        var t = DeliveryTracker()
        XCTAssertEqual(t.message(seq: 5, queued: true), .queued)
        XCTAssertEqual(t.delivery([5], .notDelivered, why: "its turn failed", at: 7), [MarkChange(seq: 5, mark: .notDelivered(why: "its turn failed"))])
        XCTAssertEqual(t.message(seq: 5, queued: true)?.label, "Not delivered: its turn failed")
        XCTAssertEqual(t.mark(5)?.label, "Not delivered: its turn failed")
        // Cleared by a newer event, it stays cleared when the message is read again.
        _ = t.turnStarted([5], at: 9)
        XCTAssertEqual(t.message(seq: 5, queued: true), .taken)
    }

    func testTheStopWhyIsComparedTrimmed() {
        var t = DeliveryTracker()
        t.message(seq: 2, queued: true)
        _ = t.delivery([2], .notDelivered, why: "  \(DeliveryWords.stoppedBeforeRunWhy)\n", at: 3)
        XCTAssertEqual(t.mark(2)?.label, "Not run: you pressed Stop before it ran")
        XCTAssertFalse(Delivery.notDelivered(why: " \(DeliveryWords.stoppedBeforeRunWhy) ").danger)
    }

    func testOnlyAFaultIsInDangerTone() {
        XCTAssertTrue(Delivery.notDelivered(why: "its turn failed").danger)
        XCTAssertFalse(Delivery.notDelivered(why: DeliveryWords.stoppedBeforeRunWhy).danger)
        XCTAssertFalse(Delivery.queued.danger)
    }

    func testTheLabelsAreOnePlace() {
        XCTAssertEqual(Delivery.queued.label, "Queued")
        XCTAssertNil(Delivery.queued.word)
        XCTAssertEqual(DeliveryWords.agentNotStarted(backend: "Codex", reason: "nope"), "Codex wasn't started: nope")
        XCTAssertTrue(AgentReport.notStarted(id: "m1", backend: "codex", reason: "nope", at: 1).forBot, "the bot is told; its chat doesn't show it")
        guard case .session(let all)? = BasicPart.parse(AgentReport.opened(id: "m2", session: "c_1", backend: "codex", title: nil, at: 2).text.replacingOccurrences(of: "```moss-bot", with: "").replacingOccurrences(of: "```", with: "")) else { return XCTFail("a session's block") }
        XCTAssertEqual(all, [.init(title: "Codex", id: "c_1")])
        XCTAssertEqual(DeliveryWords.interrupted, "Interrupted")
    }

    @MainActor func testTheConversationUpdatesAMessagesMarkInPlace() async {
        let c = FakeEngineClient(scenario: .delivery)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.load()
        XCTAssertEqual(m.messages.first { $0.id == "d3" }?.delivery, .queued)
        m.apply(.delivered(subject: "s_alpha", id: "d3", mark: nil))
        XCTAssertNil(m.messages.first { $0.id == "d3" }?.delivery)
        let words = m.messages.first { $0.role == .bot }!
        m.apply(.corrected(subject: "s_alpha", id: words.id, text: "It leaves at 9:40."))
        XCTAssertEqual(m.messages.first { $0.id == words.id }?.text, "It leaves at 9:40.")
        m.apply(.delivered(subject: "s_alpha", id: words.id, mark: .takenBack))
        // Its place stays, with none of its words.
        XCTAssertEqual(m.messages.first { $0.id == words.id }.map { [$0.takenBack, $0.text.isEmpty] }, [true, true])
        XCTAssertEqual(m.messages.first { $0.id == "d4" }?.delivery?.label, "Not delivered: its turn failed")
        XCTAssertEqual(m.messages.first { $0.id == "d5" }?.delivery?.label, "Not run: you pressed Stop before it ran")
    }

    /// A bot's conversation as the engine names its messages: corrected, reacted to and taken back where they stand; the files sent with one go with it.
    @MainActor func testWhatBecomesOfAMessageInABotsConversation() async {
        let c = FakeEngineClient()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c), s = "s_alpha"
        func said(_ id: String, _ text: String, files: Bool = false) {
            var x = ChatMessage(id: id, role: .bot, text: text, at: 9_000_000_000_000, files: files ? [ChatReplyFile(n: 1, name: "plan.pdf", picture: false, state: "ok")] : [])
            x.message = "m1-\(id)"; x.withMessage = files
            m.apply(.message(subject: s, x))
        }
        func now(_ id: String) -> ChatMessage? { m.messages.first { $0.id == id } }
        said("a", "It leaves at 9:14."); said("f", "", files: true)
        m.apply(.corrected(subject: s, id: "a", text: "It leaves at 9:40."))
        XCTAssertEqual(now("a")?.edited, true)
        m.apply(.reacted(subject: s, id: "a", mine: false, piece: "0", emoji: "✅"))
        m.apply(.reacted(subject: s, id: "a", mine: true, piece: "1", emoji: "👍"))
        m.apply(.reacted(subject: s, id: "f", mine: true, piece: "f1", emoji: "❤️"))
        XCTAssertEqual(now("a")?.reaction, "✅")
        XCTAssertEqual(now("a")?.reactions, ["1": "👍"])
        XCTAssertEqual(now("f")?.reactions, ["f1": "❤️"])
        m.apply(.reacted(subject: s, id: "a", mine: true, piece: "1", emoji: nil))
        XCTAssertEqual(now("a")?.reactions, [:])
        for id in ["a", "f"] { m.apply(.delivered(subject: s, id: id, mark: .takenBack)) }
        XCTAssertEqual(now("a")?.takenBack, true); XCTAssertNil(now("f"))
    }

    /// Bubbles that come as an answer say which message they answer, from the first one on.
    @MainActor func testBubblesSayWhichMessageTheyAnswer() async {
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: FakeEngineClient()), s = "s_alpha"
        let to = ReplyLink(id: "q", thread: "p", said: .init(mine: true, text: "at what time?"))
        m.apply(.replyBubble(subject: s, text: "At nine.\n\n", first: true, answers: to))
        m.apply(.replyBubble(subject: s, text: "Shall I remind you?\n\n", first: false))
        let coming = m.messages.last
        XCTAssertEqual(coming?.coming, true)
        XCTAssertEqual([coming?.replyTo, coming?.thread, coming?.replied?.text], ["q", "p", "at what time?"])
    }

    /// The person answers a message, reads its thread, and reacts to one bubble; one the environment doesn't take goes again.
    @MainActor func testThePersonRepliesAndReacts() async throws {
        let c = FakeEngineClient()
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.load()
        let events = await c.events()
        let to = try XCTUnwrap(m.messages.last { $0.role == .bot })
        var named = to; named.id = "named"; named.message = to.id; named.at += 1
        m.apply(.message(subject: "s_alpha", named))
        m.draft = "at what time?"; m.answering = "named"
        let went = await m.send()
        XCTAssertTrue(went)
        XCTAssertNil(m.answering)
        for await e in events { if case .message(_, let sent) = e { XCTAssertEqual([sent.replyTo, sent.thread], [to.id, to.id]); break } }
        let thread = await m.wholeThread(of: "named")
        XCTAssertEqual(thread?.map(\.text), [to.text, "at what time?"])
        await m.react("👍", to: "named", piece: "0", words: "Shall I?")
        XCTAssertEqual(m.messages.first { $0.id == "named" }?.reactions, ["0": "👍"])
        let told = await c.reacted
        XCTAssertEqual(told.map(\.words), ["Shall I?"])
        await c.setFail(.init("unreachable"))
        await m.react(nil, to: "named", piece: "0", words: "")
        XCTAssertEqual(m.messages.first { $0.id == "named" }?.reactions, ["0": "👍"])
        XCTAssertEqual(m.errorText, "Your reaction wasn't sent.")
    }

    /// A thread is every message with the same first one, also where what is between isn't loaded; the line over a reply says how the one it answers begins,
    /// and what of it isn't here is read from the environment.
    @MainActor func testAThreadHoldsWhatIsntLoaded() async throws {
        let c = FakeEngineClient(), s = "s_alpha"
        let first = ChatMessage(id: "t1", role: .user, text: "Is one of the two by the window?", at: 1)
        var second = ChatMessage(id: "t2", role: .bot, text: "Both are now.", at: 2), third = ChatMessage(id: "t3", role: .user, text: "And the way back?", at: 3)
        second.answers(ReplyLink(id: "t1", thread: "t1", said: .init(mine: true, text: first.text)))
        third.answers(ReplyLink(id: "t2", thread: "t1", said: .init(mine: false, text: second.text)))
        await c.setConversation(s, [first, second, third])
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        third.message = "t3"
        m.apply(.message(subject: s, third))
        XCTAssertEqual(RowBlocks().of(m.messages, whole: false).last?.quotes, ["t3": "Both are now."])
        m.open(threadOf: "t3")
        XCTAssertEqual(m.openThread, "t1")
        for _ in 0..<200 where m.thread.messages.count < 3 { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertEqual(m.thread.messages.map(\.id), ["t1", "t2", "t3"])
        // The next message answers the last of them.
        m.draft = "Good."
        let went = await m.send()
        XCTAssertTrue(went)
        let told = try await c.thread(session: s, message: "t1").messages.last
        XCTAssertEqual([told?.text, told?.replyTo, told?.thread], ["Good.", "t3", "t1"])
        m.closeThread()
        XCTAssertNil(m.restoreReplyLine)
        m.threadGone()
        XCTAssertEqual(m.restoreReplyLine, "t3")
        m.open(threadOf: "t3", answer: true)
        XCTAssertNil(m.restoreReplyLine)
        m.threadGone()
        XCTAssertNil(m.restoreReplyLine)
    }

    /// The bubble that was held is the one that is answered: the line says its words, and in the thread it is the one that stands out. A reply from before
    /// that says how the message begins, and so does one whose message was taken back.
    @MainActor func testAReplyToOneBubble() async throws {
        let c = FakeEngineClient(), s = "s_alpha", on = HeldBubble(piece: "1", words: "Can you sign in there today?\nIt takes a minute.")
        var report = ChatMessage(id: "r1", role: .bot, text: "It runs at the new place.\n\nCan you sign in there today?\nIt takes a minute.", at: 1)
        report.message = "r1"
        await c.setConversation(s, [report])
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        m.apply(.message(subject: s, report))
        m.open(threadOf: "r1", answer: true, on: on)
        XCTAssertEqual(m.answered, ["r1": ["1"]])
        m.draft = "Yes, tonight."
        let went = await m.send()
        XCTAssertTrue(went)
        XCTAssertNil(m.answeringOn)
        let sent = try await c.thread(session: s, message: "r1").messages.last
        var answer = try XCTUnwrap(sent)
        XCTAssertEqual(answer.repliedOn, on)
        answer.message = answer.id
        m.apply(.message(subject: s, answer))
        XCTAssertEqual(m.answered, ["r1": ["1"]])
        func line() -> String? { RowBlocks().of(m.messages, whole: false).last?.quotes[answer.id] }
        XCTAssertEqual(line(), "Can you sign in there today?")
        var before = answer
        before.repliedOn = nil
        XCTAssertEqual(RowBlocks().of([report, before], whole: false).last?.quotes[answer.id], "It runs at the new place.")
        report.takeBack()
        XCTAssertEqual(RowBlocks().of([report, answer], whole: false).last?.quotes[answer.id], "A message that was taken back")
    }

    /// A thread about an older message has a newer one of the bot's beside it from the start; what the bot says beside it later is another one.
    @MainActor func testWhatTheBotSaysBesideAThreadIsSeenAsNew() async throws {
        let c = FakeEngineClient(), s = "s_alpha"
        let first = ChatMessage(id: "u1", role: .bot, text: "Booked.", at: 1), beside = ChatMessage(id: "u2", role: .bot, text: "It rains on Friday.", at: 2)
        await c.setConversation(s, [first, beside])
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        for x in [first, beside] { m.apply(.message(subject: s, x)) }
        XCTAssertNil(m.saidBeside, "no thread is open")
        m.open(threadOf: "u1")
        let atFirst = m.saidBeside
        XCTAssertEqual(atFirst, "u2")
        var reply = ChatMessage(id: "u3", role: .bot, text: "Seats 31 and 32.", at: 3)
        reply.answers(ReplyLink(id: "u1", thread: "u1", said: .init(mine: false, text: first.text)))
        m.apply(.message(subject: s, reply))
        XCTAssertNil(m.saidBeside, "the bot answers in the thread")
        m.apply(.message(subject: s, ChatMessage(id: "u4", role: .bot, text: "Your parcel is here.", at: 4)))
        XCTAssertEqual(m.saidBeside, "u4")
    }

    /// The phone's Stop-why equals the protocol's `STOPPED_BEFORE_RUN_WHY` (lead L10's M18 adds it; until it is there, the row skips).
    func testTheStopWhyIsTheProtocols() throws {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }  // …/apps/ios/Packages/MossPhoneKit/Tests/MossPhoneKitTests/<file>
        let ts = try String(contentsOf: url.appendingPathComponent("packages/protocol/src/sessions.ts"), encoding: .utf8)
        let re = try NSRegularExpression(pattern: #"STOPPED_BEFORE_RUN_WHY\s*=\s*"((?:[^"\\]|\\.)*)""#)
        let range = NSRange(ts.startIndex..., in: ts)
        guard let m = re.firstMatch(in: ts, range: range), let r = Range(m.range(at: 1), in: ts) else {
            print("SKIPPED: STOPPED_BEFORE_RUN_WHY not in the protocol yet (lead L10 M18)")
            throw XCTSkip("STOPPED_BEFORE_RUN_WHY not in the protocol yet (lead L10 M18)")
        }
        XCTAssertEqual(String(ts[r]), DeliveryWords.stoppedBeforeRunWhy)
    }
}
