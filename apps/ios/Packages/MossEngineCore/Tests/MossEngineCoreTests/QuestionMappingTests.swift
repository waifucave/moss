import MossEngineClient
import MossPhoneCore
import MossPhoneKit
import XCTest
@testable import MossEngineCore

/// A bot's question and the person's answer to it, as the conversation keeps them: a hidden character in the question reads as its
/// escape in both, so the answer stands under its question.
final class QuestionMappingTests: XCTestCase {
    private func item(_ seq: UInt64, _ kind: MossPhoneCore.ItemKind) -> LinkItem {
        Records.item(MossPhoneCore.SessionItem(id: "b#\(seq)", session: "b", seq: seq, at: 1_000, late: false, kind: kind))
    }

    func testAnAnswerIsFoundUnderAQuestionThatHoldsAHiddenCharacter() throws {
        let raw = "Which\u{202E} folder?"
        let asked = item(1, .questionAsked(question: .init(callId: "q", questions: [.init(question: raw, header: nil, options: [], multiSelect: false, placeholder: nil)], seq: 1, askedAt: 1)))
        guard case .message(let m) = asked, let shown = m.question?.parts.first?.text else { return XCTFail("no question") }
        XCTAssertEqual(shown, "Which\\u{202E} folder?")
        let given = item(2, .questionResolved(callId: "q", by: "user", skipped: false, toBot: true, cause: nil, end: .answered, answers: [.init(question: raw, answer: "Work", note: nil)]))
        guard case .questionResolved(_, _, let answers) = given else { return XCTFail("no answer") }
        XCTAssertEqual(QuestionAnswer.shown(asked: [shown], given: try XCTUnwrap(answers), skipped: false), [QuestionAnswer(question: shown, answer: "Work")])
    }
}
