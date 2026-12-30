import XCTest
@testable import MossPhoneKit

/// An agent's question answered in the person's own words.
@MainActor
final class CodeQuestionHuntTests: XCTestCase {
    func testAPastedTextThatEndsInANewLineIsNotSentAndReturnIs() {
        let run = QuestionRun(SampleData.twoQuestions, onSubmit: { _, _ in true }, onSkip: nil)
        run.write("The later train\nwith a seat\n")
        XCTAssertEqual(run.at, 0, "a paste answers nothing")
        XCTAssertEqual(run.other(0), "The later train\nwith a seat\n")
        run.write("The later train\nwith a seat\n\n")
        XCTAssertEqual(run.at, 1, "Return answers it and goes on to the next")
        XCTAssertEqual(run.draft.answer(for: 0), "The later train\nwith a seat")
    }
}
