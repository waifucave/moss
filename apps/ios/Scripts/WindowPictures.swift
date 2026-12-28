import XCTest

/// Used by pictures.sh on both revisions. The simulator stays on an iPad while the root is offered a window's width.
@MainActor
final class WindowPictures: XCTestCase {
    func testWindow() throws {
        XCTAssertEqual(UIDevice.current.userInterfaceIdiom, .pad)
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        for look in ["light", "dark"] {
            func open(_ extra: [String]) {
                app.launchArguments = ["-stillMotion", "-screen", "conversation", "-open", "alpha", "-keyboard", "none"] + extra + (look == "dark" ? ["-dark"] : [])
                app.launch()
            }
            func ready(_ name: String) throws -> XCUIElement {
                let element = app.descendants(matching: .any).matching(identifier: name).firstMatch
                guard element.wait(for: \.isHittable, toEqual: true, timeout: 40) else {
                    throw NSError(domain: "WindowPictures", code: 1, userInfo: [NSLocalizedDescriptionKey: name])
                }
                return element
            }
            func shot(_ name: String) throws {
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("moss-wide-window-\(name)-\(look).png")
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
            }
            XCUIDevice.shared.orientation = .portrait
            open(["-scenario", "everything", "-pictureNarrow"])
            try ready("side-open").tap()
            try ready("side-Routines").tap()
            _ = try ready("side-full")
            XCTAssertTrue(app.buttons["side-Routines"].firstMatch.wait(for: \.isSelected, toEqual: true, timeout: 10))
            try shot("routines")
            try ready("side-Library").tap()
            _ = try ready("side-full")
            XCTAssertTrue(app.buttons["side-Library"].firstMatch.wait(for: \.isSelected, toEqual: true, timeout: 10))
            try shot("library")
            open(["-scenario", "quiet", "-settingsTab", "basic-table-thirty"])
            _ = try ready("chrome-composer")
            XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "bot-table-row").firstMatch.waitForExistence(timeout: 30))
            try shot("table")
        }
    }
}
