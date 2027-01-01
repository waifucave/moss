import XCTest

/// Temporary: pictures of what changed (taken out again).
@MainActor
final class IWPictures: XCTestCase {
    private func shot(_ name: String, _ arguments: [String], _ opens: (CodePanels) -> Void) {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = arguments + ["-stillMotion"]
        app.launch()
        opens(CodePanels(app: app))
        Thread.sleep(forTimeInterval: 3)
        AuditRunner.printScreen((UIDevice.current.userInterfaceIdiom == .pad ? "ipad-" : "iphone-") + name, header: nil)
        app.terminate()
    }
    private let largest = ["-UIPreferredContentSizeCategoryName", AuditRunner.largest]
    func testIWPage() {
        shot("watched", CodePanels.session) { $0.pageAsAPhones(); $0.toTheTop() }
        shot("watched-dark", CodePanels.session + ["-dark"]) { $0.pageAsAPhones(); $0.toTheTop() }
    }
    func testIWForm() {
        shot("routine", CodePanels.list) { $0.newRoutine() }
        shot("routine-largest", CodePanels.list + largest) { $0.newRoutine(); $0.app.swipeUp(velocity: .slow) }
    }
    func testIWTerminal() {
        shot("terminal", CodePanels.session) { panels in panels.open("Terminal"); panels.newTerminal() }
    }
}
