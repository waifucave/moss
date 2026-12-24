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
        XCTAssertEqual(m.messages.first { $0.id == "d4" }?.delivery?.label, "Not delivered: its turn failed")
        XCTAssertEqual(m.messages.first { $0.id == "d5" }?.delivery?.label, "Not run: you pressed Stop before it ran")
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
