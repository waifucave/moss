import XCTest

/// Two or more pictures of one message stand in one row that is swiped through; the chat, the side panel and a reply leave that swipe alone.
@MainActor
final class PhotoRowUITests: XCTestCase {
    private var app: XCUIApplication!
    override func setUp() { continueAfterFailure = false }

    private func launch(_ kind: String) {
        app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "basic-row-" + kind, "-stillMotion"]
        app.launch()
    }
    private func frame(_ n: Int, of count: Int) -> XCUIElement { app.buttons["Picture: Frame \(n).jpg, \(n) of \(count)"] }
    private func whole(_ n: Int) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Picture: Frame \(n).jpg")).firstMatch }
    /// A finger that goes sideways over the row, from `x` of the window.
    private func drag(_ y: CGFloat, from x: CGFloat, by way: CGFloat) {
        let at = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
        at.press(forDuration: 0.05, thenDragTo: at.withOffset(CGVector(dx: way, dy: 0)))
    }

    /// Five without a word: side by side, on one line, each no higher than a picture is.
    func testFiveStandInOneRowAndAreSwipedThrough() {
        launch("five")
        let first = frame(1, of: 5), last = frame(5, of: 5), words = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Five of them'")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        let page = app.windows.firstMatch.frame, before = first.frame, said = words.frame
        for n in 2...5 { XCTAssertEqual(frame(n, of: 5).frame.minY, before.minY, accuracy: 1); XCTAssertEqual(frame(n, of: 5).frame.height, before.height, accuracy: 1) }
        XCTAssertEqual(before.height, 214, accuracy: 1, "no room is kept for words there aren't")
        // Pulled back at its start it stays: that is no swipe for the side panel.
        drag(before.midY, from: before.midX, by: 160)
        XCTAssertFalse(app.buttons["Close the side panel"].waitForExistence(timeout: 2))
        XCTAssertEqual(first.frame.minX, before.minX, accuracy: 1)
        for _ in 0..<5 where !(last.exists && last.isHittable && last.frame.maxX <= page.maxX + 1) { drag(before.midY, from: page.maxX - 60, by: 100 - page.maxX) }
        XCTAssertTrue(last.isHittable)
        XCTAssertLessThanOrEqual(last.frame.maxX, page.maxX + 1)
        XCTAssertEqual(last.frame.minY, before.minY, accuracy: 1, "the chat stays where it is")
        XCTAssertEqual(words.frame.minY, said.minY, accuracy: 1)
        // One swipe more at its end answers nothing, and one back at its middle opens nothing.
        drag(before.midY, from: page.maxX - 60, by: 100 - page.maxX)
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "reply-thread").firstMatch.waitForExistence(timeout: 2))
        XCTAssertFalse(app.buttons["Cancel reply"].exists)
        drag(before.midY, from: 80, by: 200)
        XCTAssertFalse(app.buttons["Close the side panel"].waitForExistence(timeout: 2))
    }

    /// From the screen's edge over the first picture the side panel comes, as from anywhere else.
    func testTheSidePanelComesFromTheEdgeOverTheFirstPicture() {
        launch("five")
        let first = frame(1, of: 5)
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        XCTAssertLessThan(first.frame.minX, 28, "the row begins at the edge")
        let at = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: first.frame.minX + 4, dy: first.frame.midY))
        at.press(forDuration: 0.01, thenDragTo: at.withOffset(CGVector(dx: 220, dy: 0)), withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(app.buttons["Close the side panel"].waitForExistence(timeout: 10))
    }

    /// A press opens the one that was pressed, swipes go through all of them, and the last one goes back into its own place in the row.
    func testAnOpenPictureGoesThroughTheRowAndBackIntoIt() {
        launch("five")
        let first = frame(1, of: 5), last = frame(5, of: 5)
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        XCTAssertFalse(last.isHittable)
        first.tap()
        XCTAssertTrue(whole(1).waitForExistence(timeout: 10) && app.buttons["zoom-close"].waitForExistence(timeout: 10))
        for n in 2...5 {
            app.swipeLeft(velocity: .fast)
            XCTAssertTrue(whole(n).waitForExistence(timeout: 10) && whole(n).isHittable, "Frame \(n)")
        }
        app.buttons["zoom-close"].tap()
        XCTAssertTrue(app.buttons["zoom-close"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 6), "the row went to it")
    }

    /// More than one event of the log holds are one row all the same.
    func testTwelveAreOneRow() {
        launch("many")
        XCTAssertTrue(frame(1, of: 12).waitForExistence(timeout: 30))
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label CONTAINS ' of 12'")).count, 12)
        XCTAssertEqual(frame(12, of: 12).frame.minY, frame(1, of: 12).frame.minY, accuracy: 1)
    }

    /// Another file stands under the row by itself, a picture that can't be had keeps its place, and words stand where there are any.
    func testAnotherFileStandsUnderTheRow() {
        launch("mixed")
        let first = app.buttons["The whole bay, 1 of 4, From the lighthouse, on a clear morning"]
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        for label in ["Picture: Tower.jpg, 2 of 4", "Picture: Garden.jpg, 3 of 4", "The steps, 4 of 4"] { XCTAssertTrue(app.buttons[label].exists, label) }
        let plan = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'File: Trip plan.pdf'")).firstMatch
        XCTAssertGreaterThanOrEqual(plan.frame.minY, first.frame.maxY - 1)
        XCTAssertEqual(app.buttons["Picture: Tower.jpg, 2 of 4"].frame.height, first.frame.height, accuracy: 1, "the cards are of one height")
    }

    /// One picture is no row.
    func testOneStandsAsItDid() {
        launch("one")
        let one = app.buttons["Picture: Frame 1.jpg"]
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Picture: Frame 1.jpg'")).firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(one.exists)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS ' of 1'")).firstMatch.exists)
    }
}
