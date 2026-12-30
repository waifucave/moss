import XCTest
@testable import MossPhoneKit

/// Before the first message: where it goes, with a yes, once on a phone. And "Report this answer".
final class WhereMessagesGoTests: XCTestCase {
    func testThePageBeforeTheFirstMessageIsAskedOncePerPhone() throws {
        let store = try XCTUnwrap(UserDefaults(suiteName: "moss.tests.\(UUID().uuidString)"))
        XCTAssertFalse(WhereMessagesGo.agreed(store))
        WhereMessagesGo.agree(store)
        XCTAssertTrue(WhereMessagesGo.agreed(store))
        XCTAssertFalse(WhereMessagesGo.asks(false), "neither the sample build nor the demo asks")
    }

    @MainActor func testAShortcutSendsNothingBeforeThePersonAgreed() async {
        let client = FakeEngineClient(scenario: .quiet)
        do { _ = try await PhoneAsk.ask(nil, "What is on today?", client: client, agreed: false); XCTFail("it was sent") } catch { XCTAssertEqual(error as? DoorRefusal, .notAgreed) }
        let sent = await client.sent
        XCTAssertTrue(sent.isEmpty)
    }

    func testAReportCarriesTheAnswerAndTheWordsAndNothingElse() throws {
        let to = try XCTUnwrap(AnswerReport.address("https://reports.example/answers"))
        let request = try AnswerReport.request(to, .init(app: "MOSS", version: "1.2.3", answer: "At 9:12", words: "Wrong time"))
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String])
        XCTAssertEqual(sent, ["app": "MOSS", "version": "1.2.3", "answer": "At 9:12", "words": "Wrong time"])
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(AnswerReport.said(to), "reports.example")
        XCTAssertEqual(try AnswerReport.said(XCTUnwrap(AnswerReport.address("mailto:answers@reports.example?subject=x"))), "answers@reports.example")
        for none in ["", "http://reports.example/", "reports.example"] { XCTAssertNil(AnswerReport.address(none), none) }
    }
}
