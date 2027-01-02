import XCTest

/// A message costs the same however long the conversation is: the longest frame after each thing that comes, over 60 and over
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
    /// The middle of one launch's arrivals.
    private func middle(_ messages: Int, _ round: String) -> Int {
        let now = arrivals(messages).sorted()
        print("IW \(round), \(messages) messages: \(now.map(String.init).joined(separator: " ")) ms, middle \(now.isEmpty ? 0 : now[now.count / 2])")
        return now.isEmpty ? 0 : now[now.count / 2]
    }
    /// 1,000 messages against 60, what the app loads at first. The launches differ by more than the 17 ms among themselves, so it is red
    /// only when 1,000 cost more in each of six rounds, and done with the first round in which they don't.
    /// Seen for sure: a cost that grows with the length, as with every row live, where 1,000 took ten times as long. Not seen: a
    /// slowdown at 240 alone, and not reliably one of less than about 100 ms. 20 and 240 are there to be read, nothing is judged by them.
    func testAMessageCostsTheSameOver1000MessagesAsOver60() {
        // Green it takes one round or two; only a red one goes through all six.
        executionTimeAllowance = 600
        var more: [Int] = []
        repeat {
            let round = more.count + 1
            var took: [Int: Int] = [:]
            for n in round % 2 == 1 ? [60, 1000] : [1000, 60] { took[n] = middle(n, "round \(round)") }
            more.append(took[1000]! - took[60]!)
        } while more.last! > 17 && more.count < 6
        print("IW 1000 messages cost more than 60 by \(more) ms")
        // One frame at 60 a second is the measure's own grain.
        XCTAssertLessThanOrEqual(more.last!, 17, "1,000 messages cost more than 60 in every round: \(more) ms")
        for n in [20, 240] { _ = middle(n, "to be read") }
    }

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

    /// "Show earlier messages": they come in above, and the messages on the screen stay where they are.
    func testEarlierMessagesComeInAboveWhatIsRead() {
        // It opens at its top, where the button is: swiping there through 60 messages took most of the test. The second time it is swiped to.
        let app = numbered(["-paged", "YES", "-scrollTop"])
        let page = app.scrollViews["conversation-transcript"], button = app.buttons["Show earlier messages"], top = app.descendants(matching: .any)["bot-top"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 3)
        // The page is at its top once the button stands clear of the bar with the bot's name (14 points of the bar's own lie under its frame). A swipe
        // that ends sooner leaves it behind the name, where it counts as pressable and the name takes the press. (By its middle: its words are 16 points
        // high, the area that takes the press is higher.)
        func clear() -> Bool { button.exists && button.frame.midY - 8 > top.frame.maxY + 14 }
        for round in 1...2 {
            for _ in 0..<20 where !clear() { page.swipeDown(velocity: .fast) }
            XCTAssertTrue(clear(), "round \(round): the button is at the top: \(button.frame) under \(top.frame)")
            Thread.sleep(forTimeInterval: 1.5)
            let before = inSight(app)
            // A small line, and the finger needn't hit it exactly: the second time it comes down 9 points under its words.
            if round == 1 { button.tap() } else { button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 0, dy: 17)).tap() }
            Thread.sleep(forTimeInterval: 3)
            let after = inSight(app)
            print("IW round \(round): \(before.keys.sorted()) before, \(after.keys.sorted()) after")
            let first = 240 - 60 * round
            XCTAssertNotNil(before[first], "round \(round): the first message there is on the screen")
            for (n, frame) in before {
                guard let now = after[n] else { XCTFail("round \(round): message \(n) left the screen"); continue }
                XCTAssertEqual(now.minY, frame.minY, accuracy: 1, "round \(round): message \(n)")
            }
            // And the ones before are there, right above.
            page.swipeDown(velocity: .slow)
            Thread.sleep(forTimeInterval: 1.5)
            XCTAssertNotNil(inSight(app).keys.first { $0 < first }, "round \(round): the earlier ones came in")
        }
    }

    /// A page of earlier messages goes in above what is read, and only that is done: the rows in sight aren't taken down and drawn again for it, the
    /// conversation is drawn anew once, and no picture has more than a block of rows to lay out. (All of it was done at once, and the screen stood still for
    /// half a second.) The app presses by itself: a look at the screen costs it frames.
    func testEarlierMessagesLeaveWhatIsReadAlone() {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("pages-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: file) }
        let app = numbered(["-paged", "YES", "-earlierByItself", "3", "-pageTimesFile", file.path])
        var pages: [String] = []
        for _ in 0..<240 where pages.count < 3 {
            Thread.sleep(forTimeInterval: 0.5)
            pages = ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
        }
        app.terminate()
        XCTAssertEqual(pages.count, 3, "three pages came in: \(pages)")
        for page in pages {
            print("IW \(page)")
            func number(_ after: String) -> Int { page.range(of: after).flatMap { Int(page[$0.upperBound...].prefix { $0.isNumber }) } ?? -1 }
            XCTAssertEqual(number("drawn again "), 0, "rows in sight were taken down: \(page)")
            XCTAssertEqual(number("drawn anew "), 1, page)
            XCTAssertTrue((2...8).contains(number("most rows that came in for one picture ")), page)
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
            // Its words, not its place: on a busy Mac the report was written two seconds after it was read.
            let said = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS 'went '"), object: report)
            XCTAssertEqual(XCTWaiter().wait(for: [said], timeout: 60), .completed, "it says how it scrolled")
            print("IW \(speed) points a second. \(report.label)")
            XCTAssertTrue(report.label.contains("went "), "it scrolled")
            XCTAssertTrue(report.label.contains("empty in sight 0 times"), report.label)
            app.terminate()
        }
    }
}
