import XCTest

/// A message costs the same however long the conversation is: the longest frame after each thing that comes, over 20, 60, 240 and
/// 1,000 messages. Only the rows near the screen are live, the far ones are empty space (`BlockSight`).
/// The app counts its own frames (`-frameTimes`) and is not looked at while it does: reading the screen costs it frames.
@MainActor
final class LongConversationUITests: XCTestCase {
    /// The longest frame after each thing that came, in one launch. The app writes them into a file: one that is behind with its
    /// frames can't be asked for them.
    private func arrivals(_ messages: Int) -> [Int] {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("frames-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: file) }
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "botStepsLong", "-messages", "\(messages)", "-frameTimes", "-frameTimesFile", file.path]
        app.launch()
        var times: [Int] = []
        let end = Date().addingTimeInterval(60)
        while times.count < 12, Date() < end {
            Thread.sleep(forTimeInterval: 0.5)
            times = (try? String(contentsOf: file, encoding: .utf8))?.split(separator: " ").compactMap { Int($0) } ?? []
        }
        app.terminate()
        XCTAssertGreaterThanOrEqual(times.count, 8, "\(messages): too few arrivals were watched")
        // The first two come while the conversation is still opening.
        return Array(times.dropFirst(2))
    }
    /// A round for each of the long ones, the short and the long in turns first, and the middle of all arrivals on either side: one slow
    /// moment of the machine is in a few of them, a cost of the length is in all.
    private func costsTheSame(_ short: Int, _ longs: [Int]) {
        func middle(_ all: [Int]) -> Int { all.isEmpty ? 0 : all.sorted()[all.count / 2] }
        var took: (short: [Int], long: [Int]) = ([], [])
        for (round, long) in longs.enumerated() {
            for n in round % 2 == 0 ? [short, long] : [long, short] {
                let now = arrivals(n)
                print("IW round \(round + 1), \(n) messages: \(now.map(String.init).joined(separator: " ")) ms, middle \(middle(now))")
                if n == short { took.short += now } else { took.long += now }
            }
        }
        print("IW \(longs) messages \(middle(took.long)) ms, \(short) messages \(middle(took.short)) ms")
        // One frame at 60 a second is the measure's own grain.
        XCTAssertLessThanOrEqual(middle(took.long), middle(took.short) + 17)
    }
    /// Against 60, what the app loads at first: a conversation of 20 is shorter than what stays live around the screen. 60 is held
    /// against 20 itself, so a conversation that is slow from the start is seen too.
    func testAMessageCostsTheSameOver60MessagesAsOver20() { costsTheSame(20, [60, 60, 60]) }
    func testAMessageCostsTheSameInALongConversationAsOver60() { costsTheSame(60, [1000, 240, 1000]) }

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
