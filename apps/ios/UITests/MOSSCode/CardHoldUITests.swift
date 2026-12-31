import XCTest

/// Answers keep coming in above a card that waits: it stays where it is, touched or not.
final class CardHoldUITests: XCTestCase {
    /// With a draft at the largest size the header and notice each take another line.
    /// The approval must scroll inside its own glass, above the tabs.
    @MainActor
    func testTallApprovalWithDraftScrollsDetailsClearOfTheTabs() throws {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-draft", "A short note", "-stillMotion",
                               "-UIPreferredContentSizeCategoryName", AuditRunner.largest]
        app.launch()
        defer { app.terminate() }
        let details = app.buttons["details"].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 30))
        AuditRunner.settle(app, name: "approval", size: AuditRunner.largest)
        let root = try app.snapshot()
        let found = try XCTUnwrap(AuditRunner.find(try details.snapshot(), in: root))
        let box = try XCTUnwrap(found.within.last { $0.elementType == .scrollView })
        let tabs = try XCTUnwrap(AuditRunner.descendants(root).first { $0.identifier == "phone-tabs" })
        let notice = try XCTUnwrap(AuditRunner.descendants(root).first { $0.identifier == "kept-draft" })
        XCTAssertGreaterThanOrEqual(box.frame.minY, notice.frame.maxY - 1)
        XCTAssertLessThanOrEqual(box.frame.maxY, tabs.frame.minY + 1)
        let visible = try XCTUnwrap(AuditRunner.bringIntoView(found.element, app))
        // The words' box as it stands now: read to their end, the line that said what Allow waits for is gone, and they have its room too.
        let after = try app.snapshot(), now = try XCTUnwrap(AuditRunner.find(visible, near: visible.frame, in: after)?.within.last { $0.elementType == .scrollView })
        XCTAssertTrue(now.frame.insetBy(dx: -1, dy: -1).contains(visible.frame), "\(visible.frame) in \(now.frame)")
        XCTAssertGreaterThanOrEqual(now.frame.minY, notice.frame.maxY - 1)
        XCTAssertLessThanOrEqual(now.frame.maxY, tabs.frame.minY + 1)
        XCTAssertTrue(details.isHittable)
        AuditRunner.printScreen("approval-details-largest", header: nil)
    }

    func testACardStaysWhereItIsWhileAnswersComeIn() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "heldCard", "-stillMotion"]
        app.launch()
        let deny = app.buttons["Deny"]
        XCTAssertTrue(deny.waitForExistence(timeout: 20))
        func section(_ n: Int) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Section \(n) is done")).firstMatch }
        XCTAssertTrue(section(1).waitForExistence(timeout: 20))
        let stood = deny.frame
        XCTAssertTrue(section(2).waitForExistence(timeout: 20))
        XCTAssertEqual(deny.frame.minY, stood.minY, accuracy: 1, "nobody touches it")
        // On its question, where a press answers nothing.
        app.staticTexts["Delete a folder?"].firstMatch.press(forDuration: 4)
        XCTAssertTrue(section(3).waitForExistence(timeout: 20))
        XCTAssertEqual(deny.frame.minY, stood.minY, accuracy: 1, "a finger was on it")
    }

    func testTheAnswersOfACardWhoseEnvironmentIsThereCanBePressed() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "heldCard", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.buttons["Deny"].waitForExistence(timeout: 20))
        sleep(3)
        XCTAssertTrue(app.buttons["Deny"].isEnabled)
        XCTAssertTrue(app.buttons["Allow"].isEnabled)
    }

    func testTheAnswersRestWhileTheEnvironmentIsAway() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c1", "-scenario", "cardAway", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.buttons["Deny"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.descendants(matching: .any)["card-away"].firstMatch.exists)
        // Longer than a card new to the screen holds its answers back.
        sleep(3)
        XCTAssertFalse(app.buttons["Allow"].isEnabled)
        XCTAssertFalse(app.buttons["Deny"].isEnabled)
    }
}
