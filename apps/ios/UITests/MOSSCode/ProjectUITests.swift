import XCTest

final class ProjectUITests: XCTestCase {
    func testMemberOpensItsOwnApprovalCard() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-scenario", "projects", "-stillMotion"]
        app.launch()
        let lead = app.buttons["project-c5"]
        XCTAssertTrue(lead.waitForExistence(timeout: 20))
        lead.tap()
        let member = app.buttons["project-member-c2"]
        XCTAssertTrue(member.waitForExistence(timeout: 15))
        XCTAssertTrue(member.label.contains("Approval needed"))
        member.tap()
        let deny = app.buttons["Deny"].firstMatch
        XCTAssertTrue(deny.waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Allow"].firstMatch.exists)
        deny.tap()
        XCTAssertTrue(deny.waitForNonExistence(timeout: 10))
        let back = app.buttons["Back to Settings refresh"]
        XCTAssertTrue(back.waitForExistence(timeout: 10))
        back.tap()
        XCTAssertTrue(member.waitForExistence(timeout: 15))
    }
}
