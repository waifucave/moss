import XCTest
@testable import MossPhoneKit

/// The card under a finger stays in the message box, and what is said where this phone can't answer.
@MainActor final class CardHoldTests: XCTestCase {
    private func card(_ id: String) -> Card {
        let c = SampleData.heldCard(away: false)
        return Card(id: id, kind: c.kind, session: "c1", issuedAt: 0, expiresAt: .max, hash: c.hash, fields: c.fields, options: c.options)
    }

    func testACardInTheMessageBoxKeepsACardsCornersAndTheEmptyBoxStaysAPill() {
        XCTAssertEqual(ComposerMetrics.radius(tall: false, card: true, spoken: false, grows: false), 23, "MOSS Code")
        XCTAssertEqual(ComposerMetrics.radius(tall: false, card: true, spoken: false, grows: true), 23, "MOSS")
        XCTAssertEqual(ComposerMetrics.radius(tall: true, card: true, spoken: false, grows: false), 28, "with the keys up")
        XCTAssertEqual(ComposerMetrics.radius(tall: false, card: false, spoken: false, grows: false), ComposerMetrics.restingRadius)
    }

    // The card stands in the message box now, one at a time: what is held is that card, not the conversation above it.
    func testAFingerOnACardKeepsItUntilAMomentAfterItLifts() async throws {
        let hold = CardHold()
        hold.asking = card("a")
        XCTAssertNil(hold.card, "nobody touches it")
        hold.touched(true)
        hold.asking = card("b")
        XCTAssertEqual(hold.card?.id, "a", "answered elsewhere: the next one doesn't come under the finger")
        hold.touched(false)
        XCTAssertEqual(hold.card?.id, "a", "a press is made as the finger lifts")
        hold.touched(true)
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(hold.card?.id, "a", "it came down again")
        hold.touched(false)
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertNil(hold.card)
    }

    func testACardThatDoesntScrollAsOneHearsTheFingersOnItsOwnPlace() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874)), around = UIScrollView(frame: window.bounds), marker = CardTouches.Marker(frame: CGRect(x: 0, y: 400, width: 402, height: 200))
        window.addSubview(around)
        marker.onItsPlace = true
        around.addSubview(marker)
        XCTAssertTrue(marker.watch.view === window && marker.watch.place === marker, "never the whole conversation it stands under")
        marker.removeFromSuperview()
        XCTAssertNil(marker.watch.view, "gone with the card")
    }

    func testAnAnsweredCardIsLetGo() {
        let hold = CardHold()
        hold.asking = card("a")
        hold.touched(true)
        hold.touched(false)
        hold.asking = card("b")
        XCTAssertNil(hold.card)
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
