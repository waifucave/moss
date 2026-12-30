import XCTest

/// MOSS Code, the list's menu, Account: "Add environment" comes up with the pairing in it at the first press. On the sample data.
@MainActor
final class AddEnvironmentUITests: XCTestCase {
    func testAddEnvironmentComesUpAtTheFirstPressAndIsLeftAgain() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace", "-stillMotion"]
        app.launch()
        let more = app.buttons["sessions-more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 40))
        for button in [more, app.buttons["More"].firstMatch, app.buttons["Account"].firstMatch, app.buttons["Add environment"].firstMatch] {
            XCTAssertTrue(button.wait(for: \.isHittable, toEqual: true, timeout: 20), "\(button)")
            button.tap()
        }
        let cancel = app.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 10), "the sheet comes up with the pairing in it, and a way back")
        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 10))
    }
}
