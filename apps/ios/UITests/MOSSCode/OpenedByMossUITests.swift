import XCTest

/// MOSS brings MOSS Code to the front with a link that carries nothing: its first page stands there as if it had been opened by hand.
@MainActor
final class OpenedByMossUITests: XCTestCase {
    func testTheLinkOnlyBringsItToTheFront() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "home", "-scenario", "unpaired", "-stillMotion"]
        app.launch()
        XCTAssertTrue(app.buttons["Get started"].waitForExistence(timeout: 30))
        AuditRunner.settle(app, name: "opened", size: nil)
        let before = app.staticTexts.allElementsBoundByIndex.map(\.label)
        app.open(URL(string: "mosscode://open")!)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
        AuditRunner.settle(app, name: "opened", size: nil)
        XCTAssertEqual(app.staticTexts.allElementsBoundByIndex.map(\.label), before, "pairing has heard nothing")
        XCTAssertTrue(app.buttons["Get started"].exists)
        XCTAssertEqual(app.alerts.count, 0)
    }
}
