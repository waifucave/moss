import XCTest

@MainActor
final class DrawerGroundUITests: XCTestCase {
    func testPalePortraitAndPageGroundInBothAppearances() throws {
        XCUIDevice.shared.appearance = .light
        for dark in [false, true] {
            let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", "home", "-scenario", "paleRail", "-rail", "-stillMotion"] + (dark ? ["-dark"] : [])
            app.launch()
            let face = app.buttons["rail-bot-juniper"]
            XCTAssertTrue(face.waitForExistence(timeout: 30))
            let rect = face.frame
            let window = app.windows.firstMatch.frame
            let shot = try XCTUnwrap(BotTopEdgeUITests.Pixels(XCUIScreen.main.screenshot().image))
            let scale = CGFloat(shot.w) / window.width
            func luma(_ x: CGFloat, _ y: CGFloat) -> Double {
                shot.luma(Int(x * scale), Int(y * scale))
            }
            let y = rect.midY
            let ground = luma(rect.minX + 6, y)
            print("IW drawer dark=\(dark) panel=\(ground)")
            // A touch greyer than the page's own white or black.
            XCTAssertEqual(ground, dark ? 0.075 : 0.965, accuracy: 0.015)
            // The page itself lies behind a light veil while the panel is open (measured in its empty left margin).
            XCTAssertEqual(luma(84, y), dark ? 0.12 : 1, accuracy: 0.04)
            // Across the left edge of the pale face, outside the eyes.
            let band = stride(from: rect.midX - 25, through: rect.midX - 13, by: 1 / scale).map { luma($0, y) }
            XCTAssertGreaterThan((band.max() ?? 0) - (band.min() ?? 1), 0.25)
            XCTAssertTrue(app.buttons["rail-bot-luna"].isSelected)
            XCTAssertTrue(app.buttons["rail-settings"].isHittable)
            app.terminate()
        }
    }
}
