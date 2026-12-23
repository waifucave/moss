import XCTest

/// A message costs the same however long the conversation is: the longest frame after each thing that comes, over 20 messages and over
/// 240 or 1,000. Only the rows near the screen are live, the far ones are empty space (`BlockSight`).
/// The app counts its own frames (`-frameTimes`) and is not looked at while it does: reading the screen costs it frames.
@MainActor
final class LongConversationUITests: XCTestCase {
    /// The middle of the longest frames after the things that came, in one launch.
    private func middle(_ messages: Int) -> Int {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "botStepsLong", "-messages", "\(messages)", "-frameTimes"]
        app.launch()
        Thread.sleep(forTimeInterval: messages > 500 ? 30 : 25)
        let report = app.staticTexts["frame-times"]
        XCTAssertTrue(report.waitForExistence(timeout: 60))
        let times = report.label.split(separator: ":").last.map { $0.split(separator: " ").compactMap { Int($0) } } ?? []
        app.terminate()
        print("IW arrivals over \(messages) messages: \(times.map(String.init).joined(separator: " ")) ms")
        XCTAssertGreaterThanOrEqual(times.count, 8, "\(messages): too few arrivals were watched")
        return times.isEmpty ? 0 : times.sorted()[times.count / 2]
    }
    /// Three rounds, the two lengths in turns first, and the middle of what the long one costs more: one slow moment of the machine
    /// is in one launch, a cost of the length is in every round.
    private func costsTheSame(_ long: Int) {
        var more: [Int] = []
        for round in 0..<3 {
            var took: [Int: Int] = [:]
            for n in round % 2 == 0 ? [20, long] : [long, 20] { took[n] = middle(n) }
            more.append(took[long]! - took[20]!)
        }
        print("IW \(long) messages cost more than 20 by \(more) ms")
        // One frame at 60 a second is the measure's own grain.
        XCTAssertLessThanOrEqual(more.sorted()[1], 17)
    }
    func testAMessageCostsTheSameOver240Messages() { costsTheSame(240) }
    func testAMessageCostsTheSameOver1000Messages() { costsTheSame(1000) }

    private func numbered(_ more: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "botStepsLong", "-messages", "240", "-numbered", "YES"] + more
        app.launch()
        return app
    }
    /// The numbered messages on the screen, and where they stand. Read in one go: asked one by one, the messages take the test minutes.
    private func inSight(_ app: XCUIApplication) -> [Int: CGRect] {
        guard let screen = try? app.snapshot() else { XCTFail("the screen can't be read"); return [:] }
        let page = screen.frame.insetBy(dx: 0, dy: 160)
        var out: [Int: CGRect] = [:]
        func look(_ e: any XCUIElementSnapshot) {
            if page.intersects(e.frame), let r = e.label.range(of: "Message ", options: .backwards), let n = Int(e.label[r.upperBound...].prefix { $0.isNumber }), out[n] == nil { out[n] = e.frame }
            e.children.forEach(look)
        }
        look(screen)
        return out
    }

    /// A message far up, which stands as empty space, is there when the conversation is opened at it.
    func testAFarMessageIsFoundWhenItIsScrolledTo() {
        let app = numbered(["-scrollTo", "talk-12"])
        XCTAssertTrue(app.scrollViews["conversation-transcript"].waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 4)
        let there = inSight(app)
        print("IW scrolled to 12: \(there.keys.sorted())")
        XCTAssertNotNil(there[12])
    }

    /// Read further up, rows come back where they were: what is on the screen stays where it is once the finger is gone.
    func testNothingJumpsWhileTheConversationIsReadFurtherUp() {
        let app = numbered([])
        let page = app.scrollViews["conversation-transcript"]
        XCTAssertTrue(page.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 3)
        var last = 240
        for _ in 0..<6 {
            page.swipeDown(velocity: .fast)
            Thread.sleep(forTimeInterval: 1.5)
            let first = inSight(app)
            Thread.sleep(forTimeInterval: 3.5)
            let later = inSight(app)
            print("IW read up to \(first.keys.sorted())")
            XCTAssertFalse(first.isEmpty, "rows came back")
            XCTAssertEqual(first.keys.sorted(), later.keys.sorted())
            for (n, frame) in first { if let now = later[n] { XCTAssertEqual(now.minY, frame.minY, accuracy: 1, "message \(n)") } }
            let top = first.keys.min() ?? last
            XCTAssertLessThan(top, last)
            last = top
        }
    }

    /// Scrolled back quickly through a long conversation, no empty space of a far row is ever in sight.
    func testNoEmptySpaceIsSeenWhileItScrollsBack() {
        for speed in [2_500, 6_000] {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "botStepsLong", "-messages", "1000", "-numbered", "YES", "-readBack", "\(speed)"]
            app.launch()
            Thread.sleep(forTimeInterval: 25)
            let report = app.staticTexts["read-back"]
            XCTAssertTrue(report.waitForExistence(timeout: 60))
            print("IW \(speed) points a second. \(report.label)")
            XCTAssertTrue(report.label.contains("went "), "it scrolled")
            XCTAssertTrue(report.label.contains("empty in sight 0 times"), report.label)
            app.terminate()
        }
    }
}
