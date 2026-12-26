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
        let marker = FileManager.default.temporaryDirectory.appendingPathComponent("moss-keyboard-measurement")
        try Data().write(to: marker)
        defer { try? FileManager.default.removeItem(at: marker) }
        // Give simctl time to attach in the optional picture job.
        Thread.sleep(forTimeInterval: 3)
        let rest = field.frame
        // A runner that stands still for half a second shows two pictures of a movement of a third of one. Only when the times of the pictures
        // say so is it measured again; a jump with every picture there fails at once.
        for round in 1...5 { if try openAndClose(app, field, rest, round) { return } }
        XCTFail("five times the runner stood still while the keyboard moved")
    }

    /// Opens and closes the keyboard once and checks every picture of it. False: too few showed it on its way, because the runner stood still.
    private func openAndClose(_ app: XCUIApplication, _ field: XCUIElement, _ rest: CGRect, _ round: Int) throws -> Bool {
        field.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
        // The keys widen the box by 12 points on each side (the design of 2026-12-24); it keeps its height.
        XCTAssertEqual(field.frame.width, rest.width + 24, accuracy: 1)
        XCTAssertEqual(field.frame.height, rest.height, accuracy: 1)
        // The keyboard accessibility frame excludes the prediction strip. Measure the system keyboard notification’s screen frame.
        // The pill is 46 points high and stands 12 over the keyboard, as in the owner's reference picture (2026-12-19).
        let openPillBottom = field.frame.midY + 23
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.42))
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.98)),
                    withVelocity: .slow, thenHoldForDuration: 0.1)
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10))
        let trace = app.staticTexts["keyboard-frames"].label
        let record = XCTAttachment(string: trace)
        record.name = "Time, message bottom, composer top, open keyboard target"
        record.lifetime = .keepAlways
        add(record)
        let rows = trace.split(separator: "|").map { $0.split(separator: ",").compactMap { Double($0) } }
        guard rows.count > 6, rows.allSatisfy({ $0.count == 4 }) else { XCTFail("Missing display frames"); return true }
        let keyboardTop = try XCTUnwrap(rows.map { $0[3] }.min())
        XCTAssertEqual(keyboardTop - Double(openPillBottom), 12, accuracy: 1)
        let gaps = rows.map { $0[2] - $0[1] }
        let steps = zip(rows, rows.dropFirst()).map { $1[2] - $0[2] }
        let apex = try XCTUnwrap(rows.indices.min { rows[$0][2] < rows[$1][2] })
        for (phase, frames) in [("opening", rows[...apex]), ("closing", rows[apex...])] {
            let distances = frames.map { $0[2] - $0[1] }
            let drift = zip(distances, distances.dropFirst()).map { abs($1 - $0) }.max() ?? 0
            let first = try XCTUnwrap(frames.first), last = try XCTUnwrap(frames.last)
            print("IW keyboard \(phase) n=\(frames.count) message=\(last[1] - first[1]) composer=\(last[2] - first[2]) gap=\(distances.min()!)...\(distances.max()!) maxStepDifference=\(drift)")
        }
        // The workflow caps every console line. Keep every frame recoverable on green runs too.
        let samples = trace.split(separator: "|")
        for i in stride(from: 0, to: samples.count, by: 5) {
            print("IW frame \(i) \(samples[i..<min(i + 5, samples.count)].joined(separator: "|"))")
        }
        let up = steps.filter { $0 < -0.5 }.count, down = steps.filter { $0 > 0.5 }.count
        print("IW keyboard round \(round): \(up) steps up, \(down) down")
        XCTAssertGreaterThan(rows.first![2] - rows.map { $0[2] }.min()!, 120)
        XCTAssertEqual(gaps.first!, 16, accuracy: 1)
        XCTAssertLessThanOrEqual(gaps.max()! - gaps.min()!, 1.5)
        // The longest time between two pictures in which it moved.
        func pause(_ way: (Double) -> Bool) -> Double { steps.indices.filter { way(steps[$0]) }.map { rows[$0 + 1][0] - rows[$0][0] }.max() ?? 0 }
        var seen = true
        for (n, longest, how) in [(up, pause { $0 < -0.5 }, "up"), (down, pause { $0 > 0.5 }, "down")] where n <= 3 {
            guard longest > 0.1 else { XCTFail("it jumps \(how): \(n) steps, and no picture is missing"); return true }
            seen = false
        }
        return seen
    }
}
