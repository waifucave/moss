import XCTest

/// The audit on a real box that scrolls (`AuditBox` in the app): a text cut off by its edge is scrolled into view and measured there.
@MainActor
final class AuditBoxUITests: XCTestCase {
    private func audit(_ page: String) throws -> [String] {
        try AuditRunner.run(bundleID: "com.waifucave.moss.ios", scene: (page, ["-screen", "home", "-scenario", "quiet", "-settingsTab", page]), size: nil, in: self)
    }

    func testATextWithEnoughContrastBelowTheEdgePasses() throws {
        XCTAssertEqual(try audit("audit-box-clear"), ["Below the edge"], "it was cut off, so it was scrolled")
    }

    /// Strict: the row is red if the audit finds nothing, or finds something else.
    func testATextWithTooLittleContrastBelowTheEdgeIsRed() throws {
        var found: [String] = []
        let options = XCTExpectedFailure.Options()
        options.issueMatcher = { $0.compactDescription.contains("scrolled into view: Below the edge") }
        try XCTExpectFailure("the audit must find it", options: options) { found = try audit("audit-box-pale") }
        XCTAssertEqual(found, ["Below the edge"])
    }
}
