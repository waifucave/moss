import XCTest

/// A question half answered in a coding session stays as the person left it while they look at another session.
@MainActor
final class QuestionKeptUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
    private let words = "and the footer, last"

    /// What the screen held, kept with a failure.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        super.record(issue)
    }
    private func saying(_ part: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }
    private var asked: XCUIElement { app.staticTexts["Where should it also show?"].firstMatch }
    private var own: XCUIElement {
        let box = NSPredicate(format: "label == %@", "Answer with your own words")
        let tall = app.textViews.matching(box).firstMatch
        return tall.exists ? tall : app.textFields.matching(box).firstMatch
    }
    private func open(_ session: String) {
        let tab = app.otherElements["phone-tabs"].buttons["Environments"]
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the tab row is there")
        tab.tap()
        let row = app.buttons["environment-" + session]
        XCTAssertTrue(row.waitForExistence(timeout: 20), "\(session) is in the list")
        row.tap()
    }
    private func stands(_ when: String) {
        for (name, on) in [("The blog", true), ("The shop", false), ("Mails", true)] {
            XCTAssertTrue(app.buttons[name].firstMatch.wait(for: \.isSelected, toEqual: on, timeout: 10), "\(name) is \(on ? "" : "not ")ticked (\(when))")
        }
        XCTAssertEqual(own.value as? String, words, when)
        XCTAssertTrue(app.staticTexts["3 selected"].exists, when)
    }

    func testTicksAndOwnWordsStandAfterAnotherSessionWasOpen() {
        continueAfterFailure = false
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "codeNested", "-stillMotion"]
        app.launch()
        // The first question takes one answer; a press gives it and the card goes on to the one that takes several.
        let first = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "No picture")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        first.tap()
        XCTAssertTrue(asked.waitForExistence(timeout: 10))
        app.buttons["The blog"].firstMatch.tap()
        app.buttons["Mails"].firstMatch.tap()
        own.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        own.typeText(words)
        stands("as it was filled in")

        // The conversation over the card, dragged down into the keyboard, puts it away; the tab row is back then.
        let window = app.windows.firstMatch
        let from = window.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: window.frame.midX, dy: asked.frame.minY - 40))
        from.press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10), "the keyboard is away")

        open("c2")
        XCTAssertTrue(saying("Done in 12 files").waitForExistence(timeout: 20), "the other session is open")
        XCTAssertFalse(asked.exists, "the question is not the other session's")

        open("c1")
        XCTAssertTrue(asked.waitForExistence(timeout: 20), "the question that was being answered shows, not the first one")
        stands("back from the other session")
        app.buttons["Previous question"].tap()
        XCTAssertTrue(first.wait(for: \.isSelected, toEqual: true, timeout: 10), "the first question's answer stands too")
    }
}
