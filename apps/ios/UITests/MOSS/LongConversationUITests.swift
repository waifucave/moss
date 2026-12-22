import XCTest

/// A message costs the same however long the conversation is: the longest frame after each thing that comes, with 20, 240 and 1,000
/// messages loaded. The app counts its own frames (`-frameTimes`) and is not looked at while it does: reading the screen costs it frames.
@MainActor
final class LongConversationUITests: XCTestCase {
    private func longest(_ messages: Int) throws -> [Int] {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "botStepsLong", "-messages", "\(messages)", "-frameTimes"]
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
}
