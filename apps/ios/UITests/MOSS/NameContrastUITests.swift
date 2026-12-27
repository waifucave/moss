import XCTest

/// The check that measures the bot's name in the bar when the system's own fails it (`NameContrast`): what reads passes, what doesn't is red.
@MainActor
final class NameContrastUITests: XCTestCase {
    private func launch(_ args: [String], dark: Bool, size: String?) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = args + ["-stillMotion"] + (dark ? ["-dark"] : []) + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
        app.launch()
        return app
    }
    private func every(_ check: (Bool, String?, String) -> Void) {
        for dark in [false, true] { for size in [nil, AuditRunner.largest] { check(dark, size, "\(dark ? "dark" : "light"), \(size == nil ? "normal" : "largest")") } }
    }
    private func sample(_ way: String, dark: Bool, size: String?, _ tag: String) -> NameContrast? {
        let app = launch(["-screen", "home", "-scenario", "quiet", "-settingsTab", "audit-name-\(way)"], dark: dark, size: size)
        let name = app.staticTexts["Alpha"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 30))
        AuditRunner.settle(app, name: way, size: size)
        let image = XCUIScreen.main.screenshot().image, read = NameContrast.read("Alpha", in: name.frame, size: size, of: image)
        print("IW NAME \(way), \(tag): \(read?.words ?? "the letters weren't found")")
        NameContrast.keep(read, "\(way) \(tag)", of: image, in: self)
        app.terminate()
        return read
    }

    func testANameOnPlainGroundReads() {
        continueAfterFailure = true
        every { dark, size, tag in XCTAssertGreaterThan(sample("clear", dark: dark, size: size, tag)?.worst ?? 0, 15, tag) }
    }
    func testAPaleNameIsRed() {
        continueAfterFailure = true
        every { dark, size, tag in
            guard let read = sample("pale", dark: dark, size: size, tag) else { return XCTFail("its letters are found, \(tag)") }
            XCTAssertLessThan(read.worst, NameContrast.needed, tag)
        }
    }
    func testALineOfTheChatBehindTheLettersIsRed() {
        continueAfterFailure = true
        every { dark, size, tag in
            guard let read = sample("line", dark: dark, size: size, tag) else { return XCTFail("its letters are found, \(tag)") }
            XCTAssertLessThan(read.worst, NameContrast.needed, tag)
        }
    }
    /// The whole way through: the system's check fails the pale name, the measurement agrees, and the audit is red.
    func testTheAuditStaysRedForAPaleName() throws {
        let options = XCTExpectedFailure.Options()
        options.issueMatcher = { $0.compactDescription.contains("Contrast failed twice on audit-name-pale, default: Alpha") }
        try XCTExpectFailure("the audit must find it", options: options) {
            _ = try AuditRunner.run(bundleID: "com.waifucave.moss.ios", scene: ("audit-name-pale", ["-screen", "home", "-scenario", "quiet", "-settingsTab", "audit-name-pale"]), size: nil, in: self)
        }
    }
    /// The bar itself, over a busy chat, whatever the system's check says of it.
    func testTheNameInTheBarReadsOverABusyChat() {
        continueAfterFailure = true
        every { dark, size, tag in
            let app = launch(["-screen", "conversation", "-scenario", "appAccess", "-moreOptions", "-draft", "A short note"], dark: dark, size: size)
            let bar = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
            XCTAssertTrue(bar.waitForExistence(timeout: 30))
            AuditRunner.settle(app, name: "bar", size: size)
            let image = XCUIScreen.main.screenshot().image, frame = bar.frame
            // The face is its upper part.
            let read = NameContrast.read(bar.label, in: CGRect(x: frame.minX, y: frame.minY + 40, width: frame.width, height: frame.height - 40), somewhere: true, size: size, of: image)
            print("IW NAME bar, \(tag): \(read?.words ?? "the letters weren't found") (bar \(frame))")
            NameContrast.keep(read, "bar \(tag)", of: image, in: self)
            XCTAssertGreaterThanOrEqual(read?.worst ?? 0, NameContrast.needed, tag)
            app.terminate()
        }
    }
}
