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
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = place; shot.lifetime = .keepAlways; add(shot)
        print("IW PLACE \(place) button \(open.frame) label \(open.label)")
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
    func testAWarm() { run("list") }
    func testBIcon() { run("icon") }
    func testCImage() { run("image", held: true) }
    func testDDrawn() { run("drawn", held: true) }
    func testEPlain() { run("plain") }
    func testFIconAgain() { run("icon") }
    func testGImageAgain() { run("image") }
}
