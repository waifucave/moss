import XCTest

@MainActor
final class ScreenFanUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private lazy var app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
    private func item(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private func open(_ options: [String] = [], target: String = "screen-fan-edge") {
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-screen", code ? "environments" : "home", "-scenario", "screenShare",
                               "-environmentScreen", "Studio", "-stillMotion", "-screenSays"] + options
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 45))
        let ready = target == "screen-fan-edge" ? item(target) : app.buttons[target].firstMatch
        XCTAssertTrue(ready.waitForExistence(timeout: 45), target)
    }

    /// The small handle, where the page draws it: the edge itself takes no tap.
    private var handle: XCUICoordinate {
        item("screen-fan-edge").coordinate(withNormalizedOffset: CGVector(dx: 0.23, dy: app.frame.height > app.frame.width ? 0.66 : 0.5))
    }

    private func slide(_ dx: CGFloat, _ dy: CGFloat) {
        let origin = handle
        origin.press(forDuration: 0.15, thenDragTo: origin.withOffset(CGVector(dx: dx, dy: dy)), withVelocity: 140, thenHoldForDuration: 0.45)
    }

    func testShortPullLeavesChoicesForATapAndTappingOutsideCloses() {
        open()
        slide(40, 0)
        for choice in ["search", "windows", "copy", "keyboard", "paste", "undo", "screenshot"] {
            XCTAssertTrue(item("screen-fan-" + choice).waitForExistence(timeout: 5), choice)
        }
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.65)).tap()
        XCTAssertTrue(item("screen-fan-search").waitForNonExistence(timeout: 5))
        XCTAssertTrue(item("screen-fan-edge").waitForExistence(timeout: 5))
        handle.tap()
        XCTAssertTrue(item("screen-fan-keyboard").waitForExistence(timeout: 5))
        item("screen-fan-keyboard").tap()
        XCTAssertTrue(item("screen-keys").waitForExistence(timeout: 10))
    }

    func testSlideToSearchOpensTheKeyboard() throws {
        open()
        let marker = FileManager.default.temporaryDirectory.appendingPathComponent("fan-film")
        let film = ProcessInfo.processInfo.environment["MOSS_FAN_DEVICE"] == "iphone"
        if film { try Data().write(to: marker); Thread.sleep(forTimeInterval: 2) }
        defer { if film { try? FileManager.default.removeItem(at: marker) } }
        slide(78, -198)
        XCTAssertTrue(item("screen-keys").waitForExistence(timeout: 10))
    }

    func testPictures() throws {
        guard let device = ProcessInfo.processInfo.environment["MOSS_FAN_DEVICE"] else { return }
        continueAfterFailure = true
        for look in ["light", "dark"] {
            for end in ["First", "Last"] {
                let target = end == "First" ? "screen-fan-search" : "screen-fan-screenshot"
                open(["-fan" + end] + (look == "dark" ? ["-dark"] : []), target: target)
                for way in ["upright", "side"] {
                    if way == "side" { XCUIDevice.shared.orientation = .landscapeLeft }
                    Thread.sleep(forTimeInterval: 1.5)
                    XCTAssertTrue(item("screen-fan-screenshot").waitForExistence(timeout: 10))
                    let choice = app.buttons[target].firstMatch
                    XCTAssertTrue(choice.isSelected, target)
                    XCTAssertGreaterThanOrEqual(choice.frame.minY, app.frame.minY, "the top circle is whole")
                    XCTAssertLessThanOrEqual(choice.frame.maxY, app.frame.maxY, "the bottom circle is whole")
                    let file = "moss-fan-\(device)-\(way)-\(look)-\(end).png"
                    try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent(file))
                }
                app.terminate()
            }
        }
        XCUIDevice.shared.orientation = .portrait
    }
}
