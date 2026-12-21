#if targetEnvironment(simulator)
import XCTest

@MainActor
final class AppIconPictures: XCTestCase {
    func testReleaseIconOnHomeScreen() throws {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "settings", "-settingsTab", "appearance", "-stillMotion"]
        app.launch()
        let auto = app.buttons["app-icon-auto"]
        XCTAssertTrue(auto.waitForExistence(timeout: 30))
        XCTAssertTrue(auto.isSelected)
        for face in 1...6 {
            let item = app.buttons["app-icon-\(face)"]
            XCTAssertTrue(item.isHittable)
            XCTAssertFalse(item.isSelected)
        }
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("moss-icon-home.png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: file, options: .atomic)
    }
}
#endif
