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

extension ProjectUITests {
    func testCreateThenFinish() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "home", "-scenario", "projects", "-stillMotion"]
        app.launch()
        let start = app.buttons["new-project"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        start.tap()
        let field = app.textFields["project-name"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        field.tap()
        field.typeText("Shopping cart")
        app.buttons["Create"].firstMatch.tap()
        let menu = app.buttons["session-more"]
        XCTAssertTrue(menu.waitForExistence(timeout: 15))
        menu.tap()
        let organize = app.buttons["Organize"].firstMatch
        XCTAssertTrue(organize.waitForExistence(timeout: 10))
        organize.tap()
        let finish = app.buttons["Finish project"].firstMatch
        XCTAssertTrue(finish.waitForExistence(timeout: 10))
        finish.tap()
        let action = app.buttons["Finish and keep sessions"].firstMatch
        XCTAssertTrue(action.waitForExistence(timeout: 10))
        action.tap()
        XCTAssertTrue(action.waitForNonExistence(timeout: 10))
        menu.tap()
        XCTAssertTrue(app.buttons["Rename"].firstMatch.waitForExistence(timeout: 10))
        if organize.exists {
            organize.tap()
            XCTAssertTrue(app.buttons["Copy session ID"].firstMatch.waitForExistence(timeout: 10))
        }
        XCTAssertFalse(finish.exists)
    }
}
