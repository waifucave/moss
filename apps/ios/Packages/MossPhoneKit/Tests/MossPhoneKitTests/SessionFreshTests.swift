import SwiftUI
import XCTest
@testable import MossPhoneKit

/// What is new to the person in a coding session, on the phone as on the desktop.
final class SessionFreshTests: XCTestCase {
    private typealias Row = FreshMarks.Row
    private func mine(_ n: Int64) -> Row { Row(id: "r\(n)", seq: n, mine: true) }
    private func answer(_ n: Int64) -> Row { Row(id: "r\(n)", seq: n, reply: true) }
    private func step(_ n: Int64) -> Row { Row(id: "r\(n)", seq: n) }

    func testWhatCameSinceStandsAfterTheLineAndIsCounted() {
        var marks = FreshMarks()
        let rows = [mine(1), answer(4), step(6), answer(8), answer(9)]
        marks.settle(rows, seen: 4, atEnd: false)
        XCTAssertEqual(marks.shown(rows, hasEarlier: false), .init(line: "r6", count: 2, next: "r6"))
        // One came into view: it is read, the other still counts, and the line stays.
        marks.sees(8)
        XCTAssertEqual(marks.shown(rows, hasEarlier: false), .init(line: "r6", count: 1, next: "r9"))
        // At the end all is read, and it is told once.
        marks.settle(rows, seen: 4, atEnd: true)
        XCTAssertEqual(marks.shown(rows, hasEarlier: false), .init(line: "r6", count: 0, next: nil))
        XCTAssertEqual(marks.tells(seen: 4), 9)
        XCTAssertNil(marks.tells(seen: 4))
    }

    func testASessionNeverOpenedHasNothingMarkedAsNew() {
        var marks = FreshMarks()
        let rows = [mine(1), answer(4)]
        marks.settle(rows, seen: nil, atEnd: false)
        XCTAssertEqual(marks.shown(rows, hasEarlier: false), .init())
        // What comes while they read further up is new all the same: that needs nothing of the environment.
        marks.settle(rows + [answer(7)], seen: nil, atEnd: false)
        XCTAssertEqual(marks.shown(rows + [answer(7)], hasEarlier: false), .init(line: "r7", count: 1, next: "r7"))
    }

    func testTheirOwnWordsAndAnotherDeviceTakeTheLineAway() {
        let rows = [mine(1), answer(4), answer(6)]
        var marks = FreshMarks()
        marks.settle(rows, seen: 4, atEnd: false)
        XCTAssertEqual(marks.shown(rows, hasEarlier: false).line, "r6")
        marks.settle(rows, seen: 6, atEnd: false)
        XCTAssertEqual(marks.shown(rows, hasEarlier: false), .init(), "seen to its end on another device")
        marks.settle(rows + [answer(8)], seen: 6, atEnd: false)
        XCTAssertEqual(marks.shown(rows + [answer(8)], hasEarlier: false).line, "r8")
        marks.settle(rows + [answer(8), mine(9)], seen: 6, atEnd: false)
        XCTAssertEqual(marks.shown(rows + [answer(8), mine(9)], hasEarlier: false), .init(), "they wrote")
    }

    func testTheLineWaitsForThePageItBelongsOnAndTakesAThoughtAlong() {
        var marks = FreshMarks()
        let late = [Row(id: "thought", seq: nil), answer(30)]
        marks.settle(late, seen: 4, atEnd: false)
        XCTAssertNil(marks.shown(late, hasEarlier: true).line, "the pages before it aren't read yet")
        let all = [mine(1), answer(4)] + late
        XCTAssertEqual(marks.shown(all, hasEarlier: true).line, "thought", "the thought came with the answer after it")
    }

    @MainActor func testTheEndSeenHereIsToldOnceTheWorkIsDoneAndAnotherDevicesIsHeard() async {
        let c = FakeEngineClient(scenario: .newReplies)
        let m = ConversationModel(source: .session(try! await c.sessions().first { $0.id == "c1" }!), client: c)
        await m.load()
        let fresh = m.fresh!
        func look(running: Bool, here: Bool = true, atEnd: Bool = true) { fresh.look(m.messages, hasEarlier: m.hasEarlier, running: running, here: here, atEnd: atEnd) }
        func told() async -> [Int64] { for _ in 0..<20 { await Task.yield() }; return await c.markedSeen.map { $0.upTo } }
        look(running: true, atEnd: false)
        XCTAssertEqual(fresh.shown, .init(line: "c1#14", count: 2, next: "c1#14"))
        look(running: true)
        XCTAssertEqual(fresh.shown.count, 0)
        var upTo = await told()
        XCTAssertEqual(upTo, [], "the agent still works")
        look(running: false)
        upTo = await told()
        XCTAssertEqual(upTo, [19])
        // More came while they read further up, and they saw it on their Mac.
        m.apply(.message(subject: "c1", ChatMessage(id: "c1#24", role: .agent, text: "Done.", at: 1)))
        look(running: false, atEnd: false)
        XCTAssertEqual(fresh.shown, .init(line: "c1#24", count: 1, next: "c1#24"))
        await c.seeElsewhere(session: "c1", upTo: 24)
        m.apply(.sessionChanged(try! await c.sessions().first { $0.id == "c1" }!))
        XCTAssertEqual(fresh.shown, .init())
        upTo = await told()
        XCTAssertEqual(upTo, [19], "what another device saw isn't told again")
    }

    @MainActor func testABotAndAnArchivedSessionHaveNoMarks() async {
        let c = FakeEngineClient(scenario: .idle)
        XCTAssertNil(ConversationModel(source: .bot(SampleData.bots[0]), client: c).fresh)
        var row = SampleData.sessions[0]; row.archived = true
        XCTAssertNil(ConversationModel(source: .session(row), client: c).fresh)
    }

    /// The line's colour reads on the conversation's ground whatever seam the person picked.
    func testThePersonsColourReadsOnItsGround() {
        for seam in [UIColor(red: 1, green: 0.95, blue: 0.4, alpha: 1), UIColor(red: 0.1, green: 0.1, blue: 0.35, alpha: 1), UIColor(red: 0.91, green: 0.44, blue: 0.5, alpha: 1)] {
            for (ground, end) in [(CGFloat(1), CGFloat(0)), (0.012, 1)] {
                var c = (r: CGFloat(0), g: CGFloat(0), b: CGFloat(0), a: CGFloat(0))
                PersonColour.readable(seam, on: ground, towards: end).getRed(&c.r, green: &c.g, blue: &c.b, alpha: &c.a)
                let light = PersonColour.luminance([c.r, c.g, c.b])
                XCTAssertGreaterThanOrEqual((max(light, ground) + 0.05) / (min(light, ground) + 0.05), 4.5)
            }
        }
    }
}
