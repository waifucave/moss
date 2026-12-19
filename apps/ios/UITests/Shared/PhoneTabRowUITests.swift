import XCTest

@MainActor
final class PhoneTabRowUITests: XCTestCase {
    func testHeaderAndTabRowUseTheWindowSafeAreaOnce() throws {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", code ? "session" : "conversation", "-scenario", "quiet", "-measurePageEdges", "-stillMotion"]
        app.launch()
        let marker = app.descendants(matching: .any)["window-safe-edges"]
        let leading = app.buttons[code ? "sidebar-open" : "drawer-open"]
        let trailing = app.buttons[code ? "new-session" : "bell"]
        let tab = app.buttons[code ? "tab-home" : "tab-chat"]
        XCTAssertTrue(marker.waitForExistence(timeout: 30))
        XCTAssertTrue(leading.waitForExistence(timeout: 10))
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        let edges = marker.label.split(separator: ",").compactMap { Double($0) }
        guard edges.count == 2 else { return XCTFail("Missing window safe area") }
        print("IW safe edges \(edges) controls \(leading.frame) \(trailing.frame) tab \(tab.frame)")
        XCTAssertEqual(leading.frame.minY, CGFloat(edges[0]) + 4, accuracy: 3)
        XCTAssertEqual(leading.frame.midY, trailing.frame.midY, accuracy: 1)
        XCTAssertEqual(tab.frame.maxY, CGFloat(edges[1]), accuracy: 3)
        let title = app.descendants(matching: .any)[code ? "session-title" : "bot-top-name"]
        XCTAssertTrue(title.exists)
        XCTAssertEqual(title.frame.midX, app.windows.firstMatch.frame.midX, accuracy: 2)
        XCTAssertGreaterThan(title.frame.maxY, leading.frame.maxY)
        XCTAssertLessThan(title.frame.maxY, leading.frame.maxY + 75)
    }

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
