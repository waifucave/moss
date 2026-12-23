import XCTest

/// A message costs the same however long the conversation is: the longest frame after each thing that comes, with 20, 240 and 1,000
/// messages loaded, with the far rows as empty space (`BlockSight`, off in the app until these rows and the ones below prove it).
/// The app counts its own frames (`-frameTimes`) and is not looked at while it does: reading the screen costs it frames.
@MainActor
final class LongConversationUITests: XCTestCase {
    private func longest(_ messages: Int) throws -> [Int] {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "botStepsLong", "-messages", "\(messages)", "-frameTimes", "-farRows"]
        app.launch()
        Thread.sleep(forTimeInterval: messages > 500 ? 40 : 25)
        let report = app.staticTexts["frame-times"]
        XCTAssertTrue(report.waitForExistence(timeout: 60))
        let times = report.label.split(separator: ":").last.map { $0.split(separator: " ").compactMap { Int($0) } } ?? []
        app.terminate()
        print("IW arrivals over \(messages) messages: \(times.map(String.init).joined(separator: " ")) ms")
        XCTAssertGreaterThanOrEqual(times.count, 8, "\(messages): too few arrivals were watched")
        return times
    }

    func testAMessageCostsTheSameHoweverLongTheConversationIs() throws {
        func middle(_ all: [Int]) -> Int { all.sorted()[all.count / 2] }
        let short = middle(try longest(20)), long = middle(try longest(240)), longer = middle(try longest(1000))
        print("IW middle of the longest frames: 20 messages \(short) ms, 240 messages \(long) ms, 1000 messages \(longer) ms")
        // One frame at 60 a second is the measure's own grain.
        XCTAssertLessThanOrEqual(long, short + 17)
        XCTAssertLessThanOrEqual(longer, short + 17)
    }

    private func numbered(_ more: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "botStepsLong", "-messages", "240", "-numbered", "YES", "-farRows"] + more
        app.launch()
        return app
    }
    /// The numbered messages on the screen, and where they stand.
    private func inSight(_ app: XCUIApplication) -> [Int: CGRect] {
        let page = app.windows.firstMatch.frame.insetBy(dx: 0, dy: 160)
        var out: [Int: CGRect] = [:]
        for e in app.scrollViews["conversation-transcript"].descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Message '")).allElementsBoundByIndex where e.exists {
            guard let n = e.label.components(separatedBy: "Message ").last.flatMap({ Int($0.prefix { $0.isNumber }) }), page.intersects(e.frame), out[n] == nil else { continue }
            out[n] = e.frame
        }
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
}
