import XCTest

/// A swipe goes from an open picture to the next one of where it was opened, and the one shown last goes back into its own place.
@MainActor
final class PhotoSwipeUITests: XCTestCase {
    private var app: XCUIApplication!
    private var close: XCUIElement { app.buttons["zoom-close"] }
    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String]) {
        app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation"] + extra
        app.launch()
    }
    private func whole(_ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch
    }
    /// To the next one, or back.
    private func swipe(_ on: Bool = true, to name: String, _ line: UInt = #line) {
        if on { app.swipeLeft(velocity: .fast) } else { app.swipeRight(velocity: .fast) }
        let next = whole(name)
        XCTAssertTrue(next.waitForExistence(timeout: 10) && next.isHittable, name, line: line)
    }

    /// Through the library's list: a film waits for a press, a document is no page, and the list is read on past what it brought at first.
    func testTheLibrarysPhotosAreSwipedThrough() {
        launch(["-scenario", "keptFiles", "-open", "alpha", "-settingsTab", "library", "-libraryPhotos"])
        let first = app.buttons["library-Photo 1.jpg"]
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        first.tap()
        XCTAssertTrue(whole("Picture: Photo 1.jpg").waitForExistence(timeout: 10))
        swipe(to: "Picture: Photo 2.jpg")
        swipe(to: "Film: Film 3.mp4")
        XCTAssertTrue(app.buttons["film-start"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["film-play"].waitForExistence(timeout: 3), "it doesn't start by itself")
        app.buttons["film-start"].tap()
        XCTAssertTrue(app.buttons["film-play"].waitForExistence(timeout: 30))
        swipe(to: "Picture: Photo 4.jpg")
        XCTAssertFalse(app.buttons["film-play"].exists)
        swipe(false, to: "Film: Film 3.mp4")
        XCTAssertEqual(app.buttons["film-play"].label, "Play", "it stopped as it was swiped away")
        swipe(to: "Picture: Photo 4.jpg")
        for n in [6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18] { swipe(to: "Picture: Photo \(n).jpg") }
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        let place = app.buttons["library-Photo 18.jpg"]
        XCTAssertTrue(place.waitForExistence(timeout: 5) && place.isHittable, "the list went to its place")
        XCTAssertFalse(first.exists && first.isHittable)
    }

    /// A bigger picture is moved about first; at its edge a swipe goes on, and it is whole again when the person comes back.
    func testABiggerPictureGoesOnAtItsEdge() {
        launch(["-scenario", "keptFiles", "-open", "alpha", "-settingsTab", "library", "-libraryPhotos"])
        let first = app.buttons["library-Photo 1.jpg"]
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        first.tap()
        let picture = whole("Picture: Photo 1.jpg")
        XCTAssertTrue(picture.waitForExistence(timeout: 10))
        let small = picture.frame.width
        picture.doubleTap()
        expectation(for: NSPredicate { _, _ in picture.frame.width > small * 1.8 }, evaluatedWith: nil); waitForExpectations(timeout: 10)
        let middle = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5))
        middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: -80, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertTrue(picture.exists && picture.isHittable, "moved about")
        XCTAssertFalse(whole("Picture: Photo 2.jpg").exists && whole("Picture: Photo 2.jpg").isHittable)
        // To its edge, and once more.
        for _ in 0..<6 where !(whole("Picture: Photo 2.jpg").exists && whole("Picture: Photo 2.jpg").isHittable) { app.swipeLeft(velocity: .fast) }
        XCTAssertTrue(whole("Picture: Photo 2.jpg").isHittable)
        swipe(false, to: "Picture: Photo 1.jpg")
        XCTAssertEqual(picture.frame.width, small, accuracy: 4)
    }

    /// A conversation's pictures, in their order; the chat goes to the one shown last.
    func testTheConversationsPicturesAreSwipedThrough() {
        launch(["-scenario", "keptFiles", "-open", "alpha", "-chatPhotos"])
        func place(_ n: Int) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Picture: View \(n).jpg")).firstMatch }
        XCTAssertTrue(place(8).waitForExistence(timeout: 30))
        // Clear of the bot's name, which lies over the top of the chat.
        let name = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        for _ in 0..<4 where place(8).frame.minY < name.frame.maxY + 20 { app.swipeDown(velocity: .slow) }
        AuditRunner.settle(app, name: "swipe", size: nil)
        place(8).tap()
        XCTAssertTrue(whole("Picture: View 8.jpg").waitForExistence(timeout: 10) && close.waitForExistence(timeout: 10))
        for n in [7, 6, 5] { swipe(false, to: "Picture: View \(n).jpg") }
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        XCTAssertTrue(place(5).waitForExistence(timeout: 5) && place(5).isHittable, "the chat went to its place")
        XCTAssertFalse(place(8).exists && place(8).isHittable)
    }

    /// What is attached in the message box.
    func testTheAttachedPicturesAreSwipedThrough() {
        launch(["-scenario", "keptFiles", "-open", "alpha", "-attachPhotos"])
        let squares = app.scrollViews["attachments"].buttons.matching(NSPredicate(format: "label == 'Show picture'"))
        XCTAssertTrue(squares.element(boundBy: 2).waitForExistence(timeout: 30))
        squares.element(boundBy: 0).tap()
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        // (They have no names: the first lies, the second stands.)
        let picture = whole("Picture: picture")
        XCTAssertTrue(picture.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(picture.frame.width, picture.frame.height)
        app.swipeLeft(velocity: .fast)
        expectation(for: NSPredicate { _, _ in picture.exists && picture.isHittable && picture.frame.height > picture.frame.width }, evaluatedWith: nil); waitForExpectations(timeout: 10)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        XCTAssertEqual(squares.count, 3)
        XCTAssertTrue(squares.element(boundBy: 1).isHittable)
    }
}
