import XCTest
@testable import MossPhoneKit

/// A turn of hundreds of calls after the last message, over an engine whose pages are so many events: what the conversation shows when it is
/// opened, read again and read further back.
@MainActor
final class LongTurnTests: XCTestCase {
    private func row(_ seq: Int, _ text: String? = nil) -> ChatMessage {
        ChatMessage(id: "s_alpha#\(seq)", role: seq % 2 == 0 ? .user : .bot, text: text ?? "m\(seq)", at: Int64(seq) * 1000)
    }
    private func names(_ r: Range<Int>) -> [String] { r.map { "m\($0)" } }
    private func texts(_ m: ConversationModel) -> [String] { m.messages.map(\.text) }
    private func open(_ rows: [ChatMessage?]) async -> (FakeEngineClient, ConversationModel) {
        let c = FakeEngineClient(scenario: .quiet)
        await c.setLog("s_alpha", rows)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await m.load()
        return (c, m)
    }
    private func again(_ m: ConversationModel) async { m.apply(.eventsMissed); await m.rereadTask?.value }

    func testTheLatestMessagesShowHoweverLongTheTurnHasWorked() async {
        let (_, m) = await open((0..<130).map { row($0) } + FakeEngineClient.calls(300))
        XCTAssertEqual(texts(m), names(70..<130))
        XCTAssertTrue(m.hasEarlier)
        await m.loadEarlier()
        await m.loadEarlier()
        XCTAssertEqual(texts(m), names(0..<130))
        await m.loadEarlier()
        XCTAssertFalse(m.hasEarlier, "the start")
    }

    func testARefreshCannotUndoAnEditReactionReceiptOrRetractionHeardWhileItTravels() async {
        var rows = (0..<80).map { row($0) }
        rows[79].message = "last"
        let (c, m) = await open(rows)
        await c.holdPage()
        m.reread()
        await c.pageIsOnItsWay()
        m.apply(.corrected(subject: "s_alpha", id: rows[77].id, text: "Updated"))
        m.apply(.reacted(subject: "s_alpha", id: rows[77].id, mine: true, piece: "0", emoji: "👍"))
        m.apply(.delivered(subject: "s_alpha", id: rows[78].id, mark: .taken))
        m.apply(.delivered(subject: "s_alpha", id: rows[79].id, mark: .takenBack))
        await c.letPageGo()
        await m.rereadTask?.value
        let last = m.messages.suffix(3)
        XCTAssertEqual(last.map(\.text), ["Updated", "m78", ""])
        XCTAssertEqual(last.first?.reactions["0"], "👍")
        XCTAssertEqual(m.seenMessageID, rows[78].id)
        XCTAssertEqual(last.last?.takenBack, true)
    }

    func testAnEditCanArriveBeforeTheOlderPageThatHoldsItsMessage() async {
        let (c, m) = await open((0..<80).map { row($0) })
        await c.holdPage()
        let older = Task { await m.loadEarlier() }
        await c.pageIsOnItsWay()
        m.apply(.corrected(subject: "s_alpha", id: "s_alpha#1", text: "Updated"))
        await c.letPageGo()
        await older.value
        XCTAssertEqual(m.messages.count, 80)
        XCTAssertEqual(m.messages.first { $0.id == "s_alpha#1" }?.text, "Updated")
    }

    func testReadAgainWhileItRunsTakesNothingAway() async {
        let (c, m) = await open((0..<130).map { row($0) } + FakeEngineClient.calls(300))
        await m.loadEarlier()
        XCTAssertEqual(texts(m), names(10..<130))
        for _ in 0..<3 {
            await c.appendLog("s_alpha", FakeEngineClient.calls(30))
            await c.clearLogReads()
            await again(m)
            XCTAssertEqual(texts(m), names(10..<130))
            XCTAssertTrue(m.hasEarlier)
            // Only as far back as was read already: the page, and one more where it doesn't reach that.
            let reads = await c.logReads.count
            XCTAssertLessThanOrEqual(reads, 2)
        }
        // And the button goes on where the conversation begins.
        await m.loadEarlier()
        XCTAssertEqual(texts(m), names(0..<130))
        XCTAssertFalse(m.hasEarlier)
    }

    func testWithinItsStretchThePageIsRight() async {
        let rows = (0..<130).map { row($0) }
        let (c, m) = await open(rows)
        await m.loadEarlier()
        XCTAssertEqual(texts(m), names(10..<130))
        // Corrected, and gone: in the page. Before it: as it stands.
        var now: [ChatMessage?] = rows
        now[128] = row(128, "corrected"); now[127] = nil; now[20] = row(20, "corrected long ago")
        await c.setLog("s_alpha", now + [row(130)])
        await again(m)
        XCTAssertEqual(texts(m), names(10..<127) + ["corrected", "m129", "m130"])
    }

    func testWhatWasMissedIsFilledInBeforeWhatWasHeardSince() async {
        let (c, m) = await open((0..<70).map { row($0) })
        XCTAssertEqual(texts(m), names(10..<70))
        // 200 more, of which the phone heard only the last, right after it was told that it had missed some; the link is gone just then.
        await c.setLog("s_alpha", (0..<270).map { row($0) })
        await c.setFail(.init("down"))
        await again(m)
        m.apply(.message(subject: "s_alpha", row(269)))
        XCTAssertEqual(texts(m).last, "m269")
        m.apply(.connection(.connected))
        await m.rereadTask?.value
        XCTAssertEqual(texts(m), names(10..<270), "nothing is missing between the two")
    }

    func testALogThatBeganAnewLeavesNothingOfTheOldOne() async {
        let (c, m) = await open((0..<130).map { row($0) })
        await m.loadEarlier()
        await c.setLog("s_alpha", [row(0, "a new beginning"), row(1, "hello")])
        await again(m)
        XCTAssertEqual(texts(m), ["a new beginning", "hello"])
        XCTAssertFalse(m.hasEarlier)
        // Longer than a page, but not as long as it was.
        let (d, n) = await open((0..<130).map { row($0) })
        await n.loadEarlier()
        await d.setLog("s_alpha", (0..<90).map { row($0, "new \($0)") })
        await again(n)
        XCTAssertEqual(texts(n), (30..<90).map { "new \($0)" })
        XCTAssertTrue(n.hasEarlier)
    }

    func testACodingSessionsPageReachesItsLastMessage() async {
        let c = FakeEngineClient(scenario: .quiet)
        let said = (0..<20).map { ChatMessage(id: "c1#\($0)", role: $0 % 2 == 0 ? .user : .agent, text: "m\($0)", at: Int64($0) * 1000) }
        await c.setLog("c1", said + FakeEngineClient.calls(300))
        let m = ConversationModel(source: .session(SampleData.baseSessions[0]), client: c)
        await m.load()
        XCTAssertEqual(texts(m), names(0..<20))
        await c.appendLog("c1", FakeEngineClient.calls(100))
        await again(m)
        XCTAssertEqual(texts(m), names(0..<20))
        XCTAssertFalse(m.hasEarlier)
    }

    /// A coding session's events: what it thought as a row of its own, a message now and then (`every`, 0: none).
    private func worked(_ r: Range<Int>, every: Int) -> [ChatMessage?] {
        r.map { every > 0 && $0 % every == 0 ? code($0) : ChatMessage(id: "c1#\($0)", role: .note, text: "note \($0)", at: Int64($0) * 1000) }
    }
    private func code(_ seq: Int) -> ChatMessage { ChatMessage(id: "c1#\(seq)", role: seq % 2 == 0 ? .user : .agent, text: "m\(seq)", at: Int64(seq) * 1000) }
    private func places(_ m: ConversationModel) -> [Int] { m.messages.compactMap { Int($0.id.dropFirst(3)) } }
    private func openCode(_ rows: [ChatMessage?]) async -> (FakeEngineClient, ConversationModel) {
        let c = FakeEngineClient(scenario: .quiet)
        await c.setLog("c1", rows)
        let m = ConversationModel(source: .session(SampleData.baseSessions[0]), client: c)
        await m.load()
        return (c, m)
    }

    func testAfterThousandsOfMissedEventsTheNewestStandAloneAndTheButtonGoesOnFromThem() async {
        let (c, m) = await openCode((0..<20).map { code($0) })
        XCTAssertEqual(places(m), Array(0..<20))
        await c.appendLog("c1", worked(20..<3_020, every: 30))
        await c.clearLogReads()
        await again(m)
        // Five pages, and not one more: the newest 300, with nothing of the old conversation right above them.
        let reads = await c.logReads.count
        XCTAssertEqual(reads, 5)
        XCTAssertEqual(places(m), Array(2_720..<3_020))
        XCTAssertTrue(m.hasEarlier)
        // On from there, every event once, down to what was shown before.
        for _ in 0..<60 where m.hasEarlier { await m.loadEarlier() }
        XCTAssertEqual(places(m), Array(0..<3_020))
    }

    func testASessionThatOnlyWorkedShowsThatFirstAndItsMessagesWhereTheyAreInReach() async {
        // 300 calls: the message before them comes in above. 3,000: the newest stand, after fifteen pages at most.
        for n in [840, 9_000] {
            let (c, m) = await openCode((0..<20).map { code($0) } + worked(20..<(20 + n), every: 0))
            let reads = await c.logReads.count, there = places(m)
            XCTAssertLessThanOrEqual(reads, 15, "\(n)")
            XCTAssertEqual(there, Array((20 + n - there.count)..<(20 + n)), "\(n): no gap")
            XCTAssertEqual(m.messages.contains { $0.role == .agent }, n == 840)
        }
    }

    /// A bot's messages are never let go for its work, however much of it there was: an older engine gives nothing else.
    func testABotsMessagesStayBehindThousandsOfMissedCalls() async {
        let (c, m) = await open((0..<130).map { row($0) })
        await c.appendLog("s_alpha", FakeEngineClient.calls(1_000))
        await again(m)
        XCTAssertEqual(texts(m), names(70..<130))
        // But for more messages than five pages hold, the newest of them.
        await c.appendLog("s_alpha", (3_130..<4_130).map { row($0) })
        await again(m)
        XCTAssertEqual(texts(m), names(3_830..<4_130))
        XCTAssertTrue(m.hasEarlier)
    }
}
