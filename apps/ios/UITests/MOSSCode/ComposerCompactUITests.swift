import XCTest

/// MOSS Code's composer rests as the bots' compact pill and opens into its two rows (the model and effort, the approval level)
/// once tapped. Closing it retains the draft in the same one-row pill. The heights are
/// printed with the prefix `IW ` (the one the workflow's log filter keeps).
final class ComposerCompactUITests: XCTestCase {
    private var running: XCUIApplication?
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        if let app = running, app.state == .runningForeground {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "view hierarchy at failure"; tree.lifetime = .keepAlways
            issue.add(tree)
        }
        super.record(issue)
    }

    private func steady(_ e: XCUIElement) -> CGRect {
        var last = CGRect.zero
        for _ in 0..<20 { if e.frame == last { break }; last = e.frame; Thread.sleep(forTimeInterval: 0.5) }
        return e.frame
    }

    /// The conversation dismisses the keyboard as it is dragged down into it.
    private func dismissKeyboard(_ app: XCUIApplication) {
        let w = app.windows.firstMatch
        w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(forDuration: 0.05, thenDragTo: w.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 5)
        print("IW keyboard after the drag: \(app.keyboards.firstMatch.exists ? "up" : "down")")
    }

    func testRestoredDraftStartsInTheCompactRow() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c2", "-scenario", "composerControls", "-draft", "Save my changes", "-stillMotion"]
        app.launch()
        running = app
        let bar = app.descendants(matching: .any)["chrome-composer"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        XCTAssertTrue(bar.buttons["Send"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["composer-model"].exists)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        let rest = steady(bar)
        print("IW restored Code draft bar \(rest)")
        // The 46-point pill of the owner's reference pictures (2026-12-19 and 12-20), and the 8 points under it.
        XCTAssertEqual(rest.height, 54, accuracy: 1)
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        field.tap()
        XCTAssertTrue(app.buttons["composer-model"].waitForExistence(timeout: 10))
        XCTAssertGreaterThan(steady(bar).height, rest.height + 30)
    }

    func testTheComposerRestsCompactAndOpensOnATap() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c2", "-scenario", "composerControls", "-stillMotion"]
        app.launch()
        running = app
        let bar = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 30), "the composer is drawn")
        let modelChip = app.buttons["composer-model"]
        let permission = app.buttons["composer-permission"]
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch

        // At rest: one row, no model on screen.
        let rest = steady(bar)
        print("IW composer at rest: \(rest)")
        XCTAssertFalse(modelChip.exists, "the model is not shown at rest")
        XCTAssertFalse(permission.exists, "the approval level is not shown at rest")

        // A tap opens it: two rows, the model and effort and the approval level can be pressed.
        field.tap()
        XCTAssertTrue(modelChip.waitForExistence(timeout: 10), "the model shows once it is open")
        let open = steady(bar)
        print("IW composer open: \(open)")
        XCTAssertTrue(modelChip.isHittable, "model and effort can be pressed")
        XCTAssertTrue(permission.isHittable, "the approval level can be pressed")
        XCTAssertGreaterThan(open.height, rest.height + 30, "open is the two-row shape")

        // A downward drag returns to the resting row and keeps the text.
        field.typeText("Run the tests again")
        dismissKeyboard(app)
        sleep(1)
        print("IW composer with text, unfocused: \(steady(bar))")
        XCTAssertFalse(modelChip.exists)
        XCTAssertEqual(steady(bar).height, rest.height, accuracy: 1)
        XCTAssertEqual(field.value as? String, "Run the tests again")

        // Cleared, then focus lost: compact again.
        // Tapped at its right end, so the caret is after the last letter (a tap at its middle can put it before the first).
        let back = String(repeating: XCUIKeyboardKey.delete.rawValue, count: 30)
        for _ in 0..<2 where !((field.value as? String) ?? "").isEmpty && (field.value as? String) != field.placeholderValue {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            sleep(1)
            field.typeText(back)
        }
        print("IW field after clearing: '\((field.value as? String) ?? "")' keyboard \(app.keyboards.firstMatch.exists ? "up" : "down")")
        dismissKeyboard(app)
        print("IW field after the drag: '\((field.value as? String) ?? "")' bar \(steady(bar))")
        XCTAssertTrue(modelChip.waitForNonExistence(timeout: 10), "empty and unfocused, it rests compact again")
        let again = steady(bar)
        print("IW composer closed again: \(again)")
        XCTAssertEqual(again.height, rest.height, accuracy: 1, "the same compact height as at rest")
    }
}
