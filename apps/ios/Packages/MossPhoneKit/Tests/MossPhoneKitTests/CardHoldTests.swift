import XCTest
@testable import MossPhoneKit

/// A card under a finger stays where it is, and what is said where this phone can't answer.
@MainActor final class CardHoldTests: XCTestCase {
    private func look(_ n: Int, _ cards: [String] = ["a"]) -> CardHold.Look {
        .init(messages: (0..<n).map { ChatMessage(id: "c1#\($0)", role: .agent, text: "\($0)", at: Int64($0)) },
              cards: cards.map { var c = SampleData.heldCard(away: false); c = Card(id: $0, kind: c.kind, session: "c1", issuedAt: 0, expiresAt: .max, hash: c.hash, fields: c.fields, options: c.options); return c },
              question: nil, writing: false)
    }
    private func held() -> CardHold {
        let hold = CardHold()
        hold.open = ["a"]
        hold.live = look(2)
        hold.stands("a", .init(content: 0, screen: .zero), .init(content: 100, screen: CGRect(x: 0, y: 100, width: 300, height: 200)), newest: "1", goes: false, in: nil)
        return hold
    }

    func testAFingerOnACardKeepsWhatIsDrawnUntilAMomentAfterItLifts() async throws {
        let hold = held()
        hold.touched(CGPoint(x: 20, y: 20))
        XCTAssertNil(hold.look, "beside the card nothing is held")
        hold.touched(CGPoint(x: 20, y: 150))
        hold.live = look(5)
        XCTAssertEqual(hold.look?.messages.count, 2)
        hold.touched(nil)
        XCTAssertNotNil(hold.look, "a press is made as the finger lifts")
        hold.touched(CGPoint(x: 20, y: 150))
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(hold.look?.messages.count, 2, "it came down again")
        hold.touched(nil)
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertNil(hold.look)
    }

    func testAnAnsweredCardIsLetGo() {
        let hold = held()
        hold.touched(CGPoint(x: 20, y: 150))
        hold.open = ["b"]
        XCTAssertNil(hold.look)
    }

    func testWhereAnAnswerIsGivenThatThisPhoneCannotGive() {
        let there = SampleData.heldSessions(there: true).first { $0.id == "c1" }!, here = SampleData.heldSessions(there: false).first { $0.id == "c1" }!
        XCTAssertEqual(AnswerThere.place(of: there, linked: "Studio", cards: []), "Laptop")
        XCTAssertNil(AnswerThere.place(of: there, linked: "Studio", cards: [SampleData.heldCard(away: false)]), "the card is here")
        XCTAssertNil(AnswerThere.place(of: here, linked: "Studio", cards: []), "it is on its way")
        var asks = there; asks.needsYou = NeedsYou(cards: 0, questions: 1)
        XCTAssertNil(AnswerThere.place(of: asks, linked: "Studio", cards: []), "a question is answered here")
    }

    func testACardSaysThatItsEnvironmentIsAwayAndNothingElseOfIt() throws {
        let json = #"{"id":"c","kind":"tool","computer":"Laptop","away":"Laptop","issuedAt":1,"expiresAt":2,"hash":"h","fields":{},"options":[{"id":"deny","kind":"deny","label":"Deny"}]}"#
        let card = try XCTUnwrap(Card.read(json: json))
        XCTAssertEqual(card.away, "Laptop")
        XCTAssertNil(card.fields["away"], "it is no field of the card")
    }
}
