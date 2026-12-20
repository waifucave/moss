#if targetEnvironment(simulator)
import XCTest

/// Capture SpringBoard too. Leave every icon-change notice exactly as iOS presents it.
@MainActor
final class AppIconPictures: XCTestCase {
    func testIconTiming() throws {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "settings", "-settingsTab", "appearance", "-stillMotion"]
        func capture(_ name: String) throws {
            Thread.sleep(forTimeInterval: 2)
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("moss-icon-\(name).png")
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: file, options: .atomic)
            print("IW icon picture \(name)")
        }

        for mode in ["background", "inactive", "launch", "manual"] {
            app.launchEnvironment = ["MOSS_ICON_PROBE": mode]
            app.launch()
            if mode == "launch" {
                try capture(mode)
            } else {
                let auto = app.buttons["app-icon-auto"]
                XCTAssertTrue(auto.waitForExistence(timeout: 30))
                if mode == "manual" {
                    app.buttons["app-icon-6"].tap()
                    try capture(mode)
                } else {
                    if mode == "background" {
                        if !auto.isSelected { auto.tap() }
                        try capture("picker")
                    }
                    XCUIDevice.shared.press(.home)
                    try capture(mode + "-home")
                    app.activate()
                    try capture(mode + "-return")
                }
            }
            app.terminate()
        }
    }
}
#endif
