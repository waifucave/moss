import XCTest

/// Temporary: in which place an open menu rests (taken out again).
@MainActor
final class IWPlace: XCTestCase {
    private func run(_ place: String, _ more: [String] = [], menu: String = "sessions-more", held: Bool = false) {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-scenario", "quiet", "-stillMotion", "-restWatch", "-menuPlace", place] + more
        app.launch()
        let open = app.buttons[menu].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 40), place)
        Thread.sleep(forTimeInterval: 8)
        let began = Date()
        open.tap()
        print("IW PLACE \(place) rests after \(String(format: "%.1f", Date().timeIntervalSince(began))) s")
        if held {
            Thread.sleep(forTimeInterval: 35)
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)).tap()
            Thread.sleep(forTimeInterval: 11)
            for said in app.descendants(matching: .any)["rest-watch"].firstMatch.label.split(separator: "\n") { print("IW PLACE \(place) says \(said.prefix(90))") }
        }
        app.terminate()
    }
    func testAEmpty() { run("whole", ["-emptyPage"], menu: "empty-menu", held: true) }
    func testBRoot() { run("root", menu: "empty-menu") }
    func testCDrawer() { run("drawer", menu: "empty-menu") }
    func testDBare() { run("bare", menu: "empty-menu") }
    func testEBareAlone() { run("bare,alone", menu: "empty-menu") }
    func testFNoDrawer() { run("nodrawer") }
    func testGGlyph() { run("glyph") }
    func testHNoBack() { run("noback") }
    func testIAlone() { run("alone") }
    func testJGlyphNoBack() { run("glyph,noback") }
    func testKDrawerNone() { run("nodrawer,bare", menu: "empty-menu") }
    func testLBase() { run("list") }
}
