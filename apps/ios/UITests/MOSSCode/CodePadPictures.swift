import XCTest

/// MOSS Code on an iPad, for the picture job alone (Scripts/pictures.sh, `code-ipad-`).
@MainActor
final class CodePadPictures: XCTestCase {
    func testQuietLines() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return }
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark"] {
            app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "quietLines", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            XCTAssertTrue(app.buttons["finished-tasks"].waitForExistence(timeout: 40))
            Thread.sleep(forTimeInterval: 1.5)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-quiet-lines-\(look).png")
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
        }
    }

    func testBranch() throws {
        // Drawn on an iPad alone. On a phone there is nothing to do, and no skip: the runs count a test that says neither passed nor failed as one that hung.
        guard UIDevice.current.userInterfaceIdiom == .pad else { return }
        continueAfterFailure = true
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark"] {
            app.launchArguments = ["-screen", "session", "-open", "c2", "-scenario", "branches", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            func shot(_ name: String, when there: XCUIElement) throws {
                XCTAssertTrue(there.waitForExistence(timeout: 40), name)
                Thread.sleep(forTimeInterval: 1.5)
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-\(name)-\(look).png")
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
            }
            try shot("branch-answer", when: app.buttons["branch-answer"])
            app.buttons["session-more"].tap()
            try shot("branch-menu", when: app.buttons["Branch off"].firstMatch)
            app.buttons["Branch off"].firstMatch.tap()
            try shot("branch-where", when: app.buttons["branch-worktree"])
            app.launch()
            let answer = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Starting with profile'")).firstMatch
            XCTAssertTrue(answer.waitForExistence(timeout: 40))
            answer.press(forDuration: 1)
            let about = app.buttons["Ask about this in a side chat"].firstMatch
            try shot("side-ask-held", when: about)
            about.tap()
            try shot("side-ask-about", when: app.descendants(matching: .any)["side-ask-about"].firstMatch)
        }
    }
}
