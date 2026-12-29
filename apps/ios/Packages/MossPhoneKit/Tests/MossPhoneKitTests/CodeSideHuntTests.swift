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
}
