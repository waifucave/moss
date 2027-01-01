import XCTest
@testable import MossPhoneKit

@MainActor
final class ProjectMessageTests: XCTestCase {
    func testARefusedMessageKeepsItsWordsAndSaysWhy() async {
        let message = ProjectMessage()
        message.words = "Read the notes"
        await message.send { _, _ in throw EnvironmentRefused(words: "The project is finished.") }
        XCTAssertEqual(message.refusal, "The project is finished.")
        XCTAssertEqual(message.words, "Read the notes")
        XCTAssertFalse(message.unconfirmed)
        message.words = "Review the draft"
        XCTAssertNil(message.refusal)
    }

    func testOneMemberThatDidNotAnswerKeepsTheBroadcastID() async {
        let message = ProjectMessage()
        message.words = "Check the total"
        var original = ""
        await message.send { _, id in
            original = id
            return ProjectDelivery(told: 1, missed: [.init(session: "c2", environment: "Studio", why: "unsure")])
        }
        XCTAssertTrue(message.unconfirmed)
        XCTAssertEqual(message.words, "Check the total")
        await message.send { _, id in
            XCTAssertEqual(id, original)
            return ProjectDelivery(told: 2, missed: [])
        }
        XCTAssertFalse(message.unconfirmed)
        XCTAssertEqual(message.words, "")
    }

    func testReopeningBeforeOrAfterAMissingAnswerKeepsOneDelivery() async {
        let sessions = SessionsListModel(client: FakeEngineClient(scenario: .work))
        let first = sessions.projectMessage("c3")
        first.words = "Check the total"
        var attempts: [String] = []
        await first.send { _, id in
            attempts.append(id)
            XCTAssertFalse(sessions.projectMessage("c3").canSend)
            throw SessionPanelUnavailable()
        }
        let again = sessions.projectMessage("c3")
        XCTAssertTrue(again.unconfirmed)
        XCTAssertEqual(again.words, "Check the total")
        XCTAssertEqual(sessions.projectMessage("c4").words, "")
        await again.send { _, id in attempts.append(id); return ProjectDelivery(told: 2, missed: []) }
        XCTAssertEqual(attempts.count, 2)
        XCTAssertEqual(Set(attempts).count, 1)
        XCTAssertEqual(first.words, "")
        XCTAssertEqual(first.report?.told, 2)
        again.words = "Check the total"
        await again.send { _, id in attempts.append(id); throw SessionPanelUnavailable() }
        XCTAssertEqual(Set(attempts).count, 2)
        again.words = "Check the date"
        await again.send { _, id in attempts.append(id); throw SessionPanelUnavailable() }
        XCTAssertEqual(Set(attempts).count, 3)
        sessions.apply(.sessionRemoved(id: "c3"))
        XCTAssertEqual(sessions.projectMessage("c3").words, "")
    }
}
