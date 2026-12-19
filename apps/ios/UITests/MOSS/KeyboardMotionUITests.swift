import XCTest

@MainActor
final class KeyboardMotionUITests: XCTestCase {
    func testMessageAndComposerMoveTogether() throws {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "wren", "-measureKeyboard"]
        app.launch()
        let bar = app.descendants(matching: .any)["chrome-composer"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        let rest = field.frame
        field.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
        XCTAssertEqual(field.frame.width, rest.width, accuracy: 1)
        XCTAssertEqual(field.frame.height, rest.height, accuracy: 1)
        // The keyboard accessibility frame excludes the prediction strip. Measure the layout guide instead.
        let openPillBottom = field.frame.midY + 24
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.42))
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.98)),
                    withVelocity: .slow, thenHoldForDuration: 0.1)
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10))
        let trace = app.staticTexts["keyboard-frames"].label
        let record = XCTAttachment(string: trace)
        record.name = "Time, message bottom, composer top, keyboard guide"
        record.lifetime = .keepAlways
        add(record)
        let rows = trace.split(separator: "|").map { $0.split(separator: ",").compactMap { Double($0) } }
        guard rows.count > 6, rows.allSatisfy({ $0.count == 4 }) else { return XCTFail("Missing display frames") }
        let keyboardTop = try XCTUnwrap(rows.map { $0[3] }.min())
        XCTAssertEqual(keyboardTop - Double(openPillBottom), 12, accuracy: 2)
        let gaps = rows.map { $0[2] - $0[1] }
        let steps = zip(rows, rows.dropFirst()).map { $1[2] - $0[2] }
        print("IW keyboard \(rows.count) frames, gaps \(gaps.min()!) ... \(gaps.max()!), trace \(trace)")
        XCTAssertGreaterThan(steps.filter { $0 < -0.5 }.count, 3)
        XCTAssertGreaterThan(steps.filter { $0 > 0.5 }.count, 3)
        XCTAssertGreaterThan(rows.first![2] - rows.map { $0[2] }.min()!, 120)
        XCTAssertEqual(gaps.first!, 14, accuracy: 1)
        XCTAssertLessThanOrEqual(gaps.max()! - gaps.min()!, 1.5)
    }
}
