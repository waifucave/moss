import XCTest

/// Temporary: what the page's device menu shows at the largest text (taken out again).
@MainActor
final class IWSize: XCTestCase {
    func testIWSize() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = CodePanels.session + ["-UIPreferredContentSizeCategoryName", AuditRunner.largest]
        app.launch()
        CodePanels(app: app).pageAsAPhones()
        func said(_ step: String) {
            Thread.sleep(forTimeInterval: 2)
            AuditRunner.printScreen("size-\(step)", header: nil)
            let all = app.buttons.allElementsBoundByIndex.map { "\($0.label) \(Int($0.frame.minY))-\(Int($0.frame.maxY))" }
            print("IW SIZE \(step): keyboard \(app.keyboards.firstMatch.exists); \(all.joined(separator: " | "))")
        }
        said("before")
        app.buttons["page-device"].firstMatch.tap()
        said("menu")
        app.buttons["Rotate"].firstMatch.swipeUp()
        said("swiped")
    }
}
