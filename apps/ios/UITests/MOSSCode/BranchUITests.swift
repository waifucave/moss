import XCTest

/// Going on from an answer in a new session: from the session's menu, from an earlier answer held, and at once where there is nothing to choose.
@MainActor
final class BranchUITests: XCTestCase {
    private func launch(_ session: String, draft: String? = nil) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", session, "-scenario", "branches", "-stillMotion"] + (draft.map { ["-draft", $0, "-focus"] } ?? [])
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["session-title"].firstMatch.waitForExistence(timeout: 30))
        return app
    }
    private func shows(_ title: String, _ app: XCUIApplication, line: UInt = #line) {
        let there = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'session-title' AND label == %@", title)).firstMatch
        XCTAssertTrue(there.waitForExistence(timeout: 20), app.debugDescription, line: line)
    }

    func testBranchOffAsksWhereAndOpensTheNewSession() {
        let app = launch("c2")
        XCTAssertTrue(app.buttons["branch-answer"].waitForExistence(timeout: 20))
        app.buttons["session-more"].tap()
        let organize = app.buttons["Organize"].firstMatch
        XCTAssertTrue(organize.waitForExistence(timeout: 10))
        organize.tap()
        let off = app.buttons["Branch off"].firstMatch
        XCTAssertTrue(off.waitForExistence(timeout: 10))
        off.tap()
        let tree = app.buttons["branch-worktree"]
        XCTAssertTrue(tree.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["branch-folder"].exists)
        tree.tap()
        shows("Move the settings page to the new form (branch)", app)
        XCTAssertFalse(tree.exists)
    }

    func testAnEarlierAnswerIsHeld() {
        let app = launch("c2")
        let first = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Four of them: profile'")).firstMatch
        for _ in 0..<4 where !(first.exists && first.isHittable) { app.swipeDown() }
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        first.press(forDuration: 1)
        let on = app.buttons["Go on from here in a new session"].firstMatch
        XCTAssertTrue(on.waitForExistence(timeout: 10))
        on.tap()
        XCTAssertTrue(app.buttons["branch-folder"].waitForExistence(timeout: 10))
        app.buttons["branch-folder"].tap()
        shows("Move the settings page to the new form (branch)", app)
        // Up to that answer, and no further.
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Done in 12 files'")).firstMatch.exists)
    }

    /// Nothing to choose: the new session opens at once. One that can't be made says why.
    func testWithNothingToChooseItOpensAtOnce() {
        var app = launch("c3")
        XCTAssertTrue(app.buttons["branch-answer"].waitForExistence(timeout: 20))
        app.buttons["branch-answer"].tap()
        shows("Read the failing CI log (branch)", app)
        app.terminate()
        app = launch("c4", draft: "/fork")
        let row = app.buttons["command-fork"]
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["There is no answer to go on from yet."].waitForExistence(timeout: 15), app.debugDescription)
    }

    func testAnAgentThatCantSaysSo() {
        let app = launch("c5", draft: "/fo")
        let row = app.buttons["command-fork"]
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        XCTAssertFalse(row.isEnabled)
        XCTAssertEqual(row.value as? String, "Gemini can't copy its conversation, so a new session can't go on from here.")
        XCTAssertFalse(app.buttons["branch-answer"].exists)
    }
}
