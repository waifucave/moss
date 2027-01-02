import XCTest

@MainActor
final class SeenLaterUITests: XCTestCase {
    /// "Seen" comes a while after its message, under the thinking bubble's turn: the end stays the end, and what stands over the mark makes room.
    func testSeenComesWhenTheRequestWentOutAndTheEndStays() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "seenLater"]
        app.launch()
        let transcript = app.scrollViews["conversation-transcript"].firstMatch
        XCTAssertTrue(transcript.waitForExistence(timeout: 30))
        func message(_ prefix: String) -> XCUIElement {
            transcript.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
        }
        let newest = message("You: Can you also save"), over = message("You: Keep both drafts"), thinking = message("Alpha: Thinking")
        XCTAssertTrue(newest.waitForExistence(timeout: 10))
        XCTAssertFalse(newest.label.contains("Seen"), "its turn runs, and its request did not go out yet")
        XCTAssertTrue(thinking.waitForExistence(timeout: 10))
        let before = over.frame, under = thinking.frame
        let seen = transcript.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND label ENDSWITH %@", "You: Can you also save", ". Seen")).firstMatch
        XCTAssertTrue(seen.waitForExistence(timeout: 40))
        // Its springs stand by then.
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        print("IW seen later: over it \(before) then \(over.frame)")
        let went = before.minY - over.frame.minY
        // The thinking bubble stands 16 under the message and, as a reply does, 24 under one that was seen, the mark between them: what is over it goes up by the difference.
        XCTAssertEqual(went, 8, accuracy: 1, "the bubbles over the mark make room for it")
        XCTAssertEqual(thinking.frame.maxY, under.maxY, accuracy: 1, "what stands under the mark stays")
        XCTAssertFalse(app.buttons["jump-to-end"].exists)
    }
}
