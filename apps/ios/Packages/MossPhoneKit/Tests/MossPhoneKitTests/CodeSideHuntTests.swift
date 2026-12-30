import XCTest
@testable import MossPhoneKit

/// The first question of a side chat, written in a sheet that is swiped away.
@MainActor
final class CodeSideHuntTests: XCTestCase {
    func testAQuestionBesideWaitsForItsSessionUntilItIsSent() async {
        let client = FakeEngineClient(scenario: .branches), sessions = SessionsListModel(client: client)
        let first = SideAsk(session: "c2", about: nil, client: client)
        first.draft = "How long does it take? 🚆 どのくらい"
        first.keep(in: sessions)
        let other = SideAsk(session: "c1", about: nil, client: client)
        other.restore(from: sessions)
        XCTAssertEqual(other.draft, "")
        let again = SideAsk(session: "c2", about: nil, client: client)
        again.restore(from: sessions)
        XCTAssertEqual(again.draft, "How long does it take? 🚆 どのくらい")
        let sent = await again.send()
        XCTAssertNotNil(sent)
        again.keep(in: sessions)
        let after = SideAsk(session: "c2", about: nil, client: client)
        after.restore(from: sessions)
        XCTAssertEqual(after.draft, "")
    }

    /// The sheet is swiped away while the question is on its way: nothing here keeps the words again after it went.
    func testAQuestionThatWentDoesNotComeBack() async {
        let client = FakeEngineClient(scenario: .branches), sessions = SessionsListModel(client: client)
        let first = SideAsk(session: "c2", about: "It takes **a while**.", client: client)
        first.restore(from: sessions)
        first.draft = "How long? どのくらい"
        first.keep(in: sessions)
        let sent = await first.send()
        XCTAssertNotNil(sent)
        let after = SideAsk(session: "c2", about: nil, client: client)
        after.restore(from: sessions)
        XCTAssertEqual(after.draft, "")
        XCTAssertNil(after.about)
    }

    func testAQuestionThatDidNotGoWaitsWithTheAnswerItQuotes() async {
        let client = FakeEngineClient(scenario: .branches), sessions = SessionsListModel(client: client)
        let first = SideAsk(session: "c2", about: "It takes a while.", client: client)
        first.restore(from: sessions)
        first.draft = "Why?"
        await client.setFail(FakeEngineClient.Failure("lost"))
        let sent = await first.send()
        XCTAssertNil(sent)
        let after = SideAsk(session: "c2", about: nil, client: client)
        after.restore(from: sessions)
        XCTAssertEqual(after.draft, "Why?")
        XCTAssertEqual(after.about, "It takes a while.")
    }
}
