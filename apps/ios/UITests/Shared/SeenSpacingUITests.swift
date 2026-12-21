import XCTest

@MainActor
final class SeenSpacingUITests: XCTestCase {
    func testOnlyTheLatestOutgoingBotChatBubbleShowsSeen() {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", code ? "session" : "conversation", "-open", code ? "c1" : "alpha",
                               "-scenario", "seenSpacing", "-stillMotion"]
        app.launch()
        let transcript = app.scrollViews["conversation-transcript"].firstMatch
        XCTAssertTrue(transcript.waitForExistence(timeout: 30))
        func message(_ prefix: String) -> XCUIElement {
            transcript.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
        }
        let first = message("You: Save the outline")
        let second = message("You: Keep both drafts")
        let newest = message("You: Can you also save")
        XCTAssertTrue(newest.waitForExistence(timeout: 10))
        XCTAssertFalse(first.label.contains("Seen"))
        XCTAssertFalse(second.label.contains("Seen"))
        XCTAssertEqual(newest.label.hasSuffix(". Seen"), !code)
        XCTAssertFalse(app.buttons["jump-to-end"].exists)
        guard !code else { return }
        let width = app.windows.firstMatch.frame.width
        let gap = second.frame.minY - first.frame.maxY
        print("IW seen spacing: same speaker \(gap), last outgoing \(newest.frame), screen \(width)")
        XCTAssertEqual(gap, 4, accuracy: 1)
        XCTAssertLessThanOrEqual(newest.frame.width, width * 0.70 + 1)
        XCTAssertEqual(width - newest.frame.maxX, 24, accuracy: 1)

        let bar = app.descendants(matching: .any)["chrome-composer"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10))
        let last = transcript.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Both introductions are in the folder.")).firstMatch
        XCTAssertTrue(last.exists)
        XCTAssertLessThanOrEqual(last.frame.maxY, bar.frame.minY + 1, "The last reply rests above the composer")
        XCTAssertGreaterThanOrEqual(transcript.frame.maxY, app.segmentedControls["phone-tabs"].frame.maxY - 1)
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        field.tap()
        field.typeText("One more change")
        bar.buttons["Send"].tap()
        let next = message("You: One more change")
        XCTAssertTrue(next.waitForExistence(timeout: 10))
        XCTAssertFalse(newest.label.contains("Seen"))
        XCTAssertFalse(next.label.contains("Seen"), "Starting work without naming the message is not an acknowledgement")
        XCTAssertFalse(app.buttons["jump-to-end"].exists)
    }
}
