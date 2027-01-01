import SwiftUI
import XCTest
@testable import MossPhoneKit

/// The card an agent left as its turn ended: what it holds, the press on an answer, the cross, and its place among the sessions.
final class ClosingCardTests: XCTestCase {
    private var row: SessionRow { SampleData.withClosing(SampleData.sessions.first { $0.id == "c1" }!, japanese: false) }

    @MainActor private func model(_ client: FakeEngineClient) async -> ConversationModel {
        let m = ConversationModel(source: .session(row), client: client)
        await m.load()
        return m
    }

    @MainActor func testAPressSendsTheAnswerAsThePersonsMessageAndTheCardIsOver() async throws {
        let c = FakeEngineClient(scenario: .closingCard), m = await model(c)
        XCTAssertTrue(m.canPress)
        m.draft = "half a thought"
        let answer = try XCTUnwrap(row.closing?.actions.last)
        let went = await m.sendPress(answer)
        XCTAssertTrue(went)
        XCTAssertEqual(m.draft, "half a thought")
        let sent = await c.sent, away = await c.cardsPutAway
        XCTAssertEqual(sent.map(\.session), ["c1"]); XCTAssertEqual(sent.map(\.text), ["By starting point"])
        XCTAssertTrue(away.isEmpty)
        let now = try await c.sessions().first { $0.id == "c1" }
        XCTAssertNil(now?.closing); XCTAssertNil(now?.needsYou)
    }

    @MainActor func testTheCrossPutsItAwayAndSendsNothing() async throws {
        let c = FakeEngineClient(scenario: .closingCard), m = await model(c)
        let card = try XCTUnwrap(row.closing)
        let went = await m.putAway(card)
        XCTAssertTrue(went); XCTAssertNil(m.errorText)
        let sent = await c.sent, away = await c.cardsPutAway
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(away.map(\.session), ["c1"]); XCTAssertEqual(away.map(\.card), ["card_k"])
        let now = try await c.sessions().first { $0.id == "c1" }
        XCTAssertNil(now?.closing)
    }

    func testOnlyACardWithAQuestionNeedsThePerson() {
        XCTAssertEqual(row.badge, .needsYou)
        var told = row
        told.closing = ClosingCard(id: "one", recap: "It is tidy."); told.needsYou = NeedsYou(cards: 0, questions: 0)
        XCTAssertNotEqual(told.badge, .needsYou)
    }

    /// High enough to press, and long words wrap inside the width there is.
    @MainActor func testAnAnswerIsHighEnoughAndWrapsAtTheLargestText() {
        func size(_ words: String, _ type: DynamicTypeSize) -> CGSize {
            UIHostingController(rootView: ClosingAnswer(words: words, first: true).environment(\.dynamicTypeSize, type)).sizeThatFits(in: CGSize(width: 300, height: 10_000))
        }
        XCTAssertGreaterThanOrEqual(size("Yes", .large).height, 44)
        let one = size("Yes", .accessibility5), long = size("Group the index by starting point", .accessibility5)
        XCTAssertLessThanOrEqual(long.width, 300)
        XCTAssertGreaterThan(long.height, one.height * 1.4)
    }

    @MainActor func testTheCardTakesTheWholeWidthOfAPhone() async {
        let m = await model(FakeEngineClient(scenario: .closingCard))
        let size = UIHostingController(rootView: ClosingCardView(card: row.closing!, model: m)).sizeThatFits(in: CGSize(width: 390, height: 800))
        XCTAssertEqual(size.width, 390, accuracy: 1)
    }
}
