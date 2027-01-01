import XCTest

/// Temporary: pictures of what changed (taken out again).
@MainActor
final class IWPictures: XCTestCase {
    func testIWForm() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = CodePanels.list + ["-stillMotion", "-UIPreferredContentSizeCategoryName", AuditRunner.largest]
        app.launch()
        CodePanels(app: app).newRoutine()
        app.swipeUp(velocity: .slow)
        Thread.sleep(forTimeInterval: 3)
        AuditRunner.printScreen("ipad-routine-largest-menu", header: nil)
        app.descendants(matching: .any)["code-routine-environment"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 3)
        AuditRunner.printScreen("ipad-routine-largest-menu-open", header: nil)
    }
}
