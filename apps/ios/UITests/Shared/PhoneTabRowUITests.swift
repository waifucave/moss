import XCTest

@MainActor
final class PhoneTabRowUITests: XCTestCase {
    func testTapAndDragSelectTheReleaseSlot() {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let names = code ? ["home", "canvas", "environments"] : ["chat", "routines", "files"]
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", code ? "home" : "conversation", "-scenario", "quiet"]
        app.launch()
        func button(_ index: Int) -> XCUIElement { app.buttons["tab-" + names[index]] }
        func check(_ index: Int) {
            let item = button(index)
            XCTAssertTrue(item.waitForExistence(timeout: 20))
            XCTAssertTrue(item.wait(for: \.isSelected, toEqual: true, timeout: 10))
            XCTAssertEqual(item.frame.width, 84, accuracy: 2)
            XCTAssertEqual(item.frame.height, 44, accuracy: 2)
            XCTAssertFalse(app.buttons["rail-settings"].exists)
        }
        check(0)
        button(1).tap()
        check(1)
        let middle = CGVector(dx: 0.5, dy: 0.5)
        button(1).coordinate(withNormalizedOffset: middle).press(forDuration: 0.15,
            thenDragTo: button(2).coordinate(withNormalizedOffset: middle), withVelocity: .slow, thenHoldForDuration: 0.2)
        check(2)
        button(2).coordinate(withNormalizedOffset: middle).press(forDuration: 0.15,
            thenDragTo: button(0).coordinate(withNormalizedOffset: middle), withVelocity: .slow, thenHoldForDuration: 0.2)
        check(0)
    }
}
