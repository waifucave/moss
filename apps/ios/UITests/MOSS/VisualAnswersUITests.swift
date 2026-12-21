import XCTest

/// A reply's interface, drawn on the fake, headless in a simulator (`-scenario visualReply`): a press is the person's
/// next message (a button its label, a form its "Label: value" lines), and while the turn it started runs the other
/// presses wait. Each test prints `VISUAL …` lines.
@MainActor
final class VisualAnswersUITests: XCTestCase {
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "visualReply", "-stillMotion"] + extra
        app.launch()
        return app
    }

    /// The newest reply's control with this label (the gallery's older replies use some of the same words): the last match.
    private func button(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        last(app.buttons.matching(NSPredicate(format: "label == %@", label)))
    }

    /// The last element of a query, once one exists (waits up to 15 s for the first).
    private func last(_ query: XCUIElementQuery) -> XCUIElement {
        _ = query.firstMatch.waitForExistence(timeout: 15)
        let n = query.count
        return n > 0 ? query.element(boundBy: n - 1) : query.firstMatch
    }

    /// The person's bubble for `text` (MessageRow reads it as "You: …").
    private func bubble(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "You: \(text)")).firstMatch
    }

    func testAButtonSendsItsLabelAndTheOthersWaitForTheTurn() {
        let app = launch()
        let book = button(app, "Book May 17")
        XCTAssertTrue(book.waitForExistence(timeout: 15), "the reply's buttons are drawn")
        XCTAssertTrue(book.isEnabled)
        print("VISUAL drawn: Book May 17 enabled \(book.isEnabled); the fallback block is code: \(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Code, openui-lang'")).count > 0)")
        book.tap()
        XCTAssertTrue(bubble(app, "Book May 17").waitForExistence(timeout: 10), "the press came back as the person's message")
        // The turn it started runs: the reply's other buttons wait.
        let other = button(app, "Book May 3")
        let waited = NSPredicate(format: "isEnabled == false")
        expectation(for: waited, evaluatedWith: other)
        waitForExpectations(timeout: 10)
        print("VISUAL press: 'You: Book May 17' shown; Book May 3 enabled \(other.isEnabled) while the turn runs")
    }

    func testAFormSendsItsLines() {
        let app = launch()
        // This transcript contains two bookings. Scope every tap to the
        // latest one even when the keyboard scrolls an earlier form into view.
        let reply = app.descendants(matching: .any)["visual-reply-v8"]
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        let name = reply.textFields["Name"]
        XCTAssertTrue(name.waitForExistence(timeout: 15), "the form's Name field is drawn")
        name.tap()
        name.typeText("Ann Lee")
        // The keyboard down, then the room picked (Guests stays unset and is left out).
        app.keyboards.buttons.matching(NSPredicate(format: "label IN %@", ["return", "Return", "Done"])).firstMatch.tapIfThere()
        XCTAssertEqual(name.value as? String, "Ann Lee")
        let sea = reply.buttons["Sea view"]
        XCTAssertTrue(sea.waitForExistence(timeout: 5))
        sea.tap()
        XCTAssertTrue(sea.isSelected)
        let book = reply.buttons["Book"]
        XCTAssertTrue(book.waitForExistence(timeout: 5))
        book.tap()
        XCTAssertTrue(bubble(app, "Name: Ann Lee\nRoom: Sea view").waitForExistence(timeout: 10), "the form's lines were sent")
        print("VISUAL form: sent 'Name: Ann Lee\\nRoom: Sea view'")
    }
}

extension VisualAnswersUITests {
    /// The calculator: a number field and a slider bound to $variables, the total follows them (84 and 15% for two
    /// is 48.3; a bill of 100 makes it 57.5).
    func testTheCalculatorFollowsItsFields() {
        let app = launch(["-scrollTo", "v4"])
        let first = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "48.3")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 15), "the total is drawn from the defaults")
        let bill = app.textFields.matching(NSPredicate(format: "label == %@", "Bill")).firstMatch
        XCTAssertTrue(bill.waitForExistence(timeout: 5))
        bill.tap()
        bill.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6) + "100")
        let next = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "57.5")).firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 10), "the total follows the bill")
        print("VISUAL calculator: 48.3 then 57.5")
    }
}

private extension XCUIElement {
    func tapIfThere() { if exists { tap() } }
}
