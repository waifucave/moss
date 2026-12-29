import XCTest

/// What a person does in MOSS Code, with the ordinary mishaps: words typed and the page changed under them, a sheet swiped away, a step back.
extension XCUIElement {
    /// What a field holds, as words.
    fileprivate var stringValue: String { value as? String ?? "" }
}

@MainActor
final class CodeHuntUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")

    /// What the screen held, kept with a failure.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "view hierarchy at failure"; tree.lifetime = .keepAlways
        issue.add(tree)
        super.record(issue)
    }
    private func launch(_ arguments: [String]) {
        app.launchArguments = arguments + ["-stillMotion"]
        app.launch()
    }
    /// The start page's one box, on one line or grown.
    private var words: XCUIElement { app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch }

    func testTheStartBoxStaysWithItsWordsWhileAnotherEnvironmentIsRead() {
        launch(["-screen", "home", "-scenario", "codeLayout", "-slowStart"])
        let here = app.buttons["Studio"].firstMatch
        XCTAssertTrue(app.staticTexts["What shall we work on?"].waitForExistence(timeout: 40))
        XCTAssertTrue(words.waitForExistence(timeout: 20))
        words.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        words.typeText("Read the log")
        XCTAssertTrue(here.waitForExistence(timeout: 10))
        here.tap()
        let other = app.buttons["Notebook"].firstMatch
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        // The other environment takes three seconds to answer (`-slowStart`): the box is there all along.
        XCTAssertFalse(words.waitForNonExistence(timeout: 2), "the box stays while the other environment is read")
        XCTAssertEqual(words.value as? String, "Read the log")
    }

    func testWordsInASideChatsBoxStandAfterGoingBackToTheList() {
        launch(["-screen", "session", "-open", "c1", "-scenario", "sideChats"])
        let waits = app.buttons["side-chat-waits"]
        XCTAssertTrue(waits.waitForExistence(timeout: 30))
        waits.tap()
        let back = app.buttons["side-chats-back"]
        XCTAssertTrue(back.waitForExistence(timeout: 15))
        back.tap()
        let other = app.buttons["side-chat-side2"]
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        XCTAssertTrue(app.descendants(matching: .any)["You: Why does the test wait at all?"].firstMatch.waitForExistence(timeout: 15))
        // The sheet's box is the last one that says "Message": the session's own is under it.
        func field() -> XCUIElement {
            let boxes = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d)", "Message",
                                                                            XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue))
            return boxes.element(boundBy: max(boxes.count - 1, 0))
        }
        XCTAssertTrue(field().waitForExistence(timeout: 10))
        field().tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        field().typeText("and the next one")
        back.tap()
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        XCTAssertTrue(field().waitForExistence(timeout: 10))
        XCTAssertEqual(field().value as? String, "and the next one")
    }

    private func press(_ name: String) {
        let entry = app.buttons[name].firstMatch
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 20), name)
        entry.tap()
    }
    private func more(_ entry: String) {
        press("sessions-more")
        press("More")
        press(entry)
    }

    func testWrittenInstructionsNotSavedAreThereAfterAStepBack() {
        launch(["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace"])
        more("Instructions and memory")
        press("Personal instructions")
        let words = app.textViews.firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 15))
        words.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        words.typeText("Run the tests first.")
        app.navigationBars["Personal instructions"].buttons.firstMatch.tap()
        press("Personal instructions")
        XCTAssertTrue(words.waitForExistence(timeout: 15))
        XCTAssertTrue(words.wait(for: \.stringValue, toEqual: "Run the tests first.", timeout: 10))
    }

    func testASheetWithWordsInItStaysUnderASwipeAndCancelClosesIt() {
        launch(["-screen", "sessions", "-scenario", "work"])
        press("open-library")
        press("library-new-file")
        let name = app.textFields["library-new-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap(); name.typeText("Plan 予定")
        // From the bar to the foot of the screen: a swipe within the bar is too short to move a sheet.
        app.navigationBars["New file"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        XCTAssertFalse(name.waitForNonExistence(timeout: 3), "the typed name is not thrown away by a swipe")
        XCTAssertEqual(name.value as? String, "Plan 予定")
        press("Cancel")
        XCTAssertTrue(name.waitForNonExistence(timeout: 10))
    }
}
