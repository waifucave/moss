import XCTest

/// Temporary: what keeps the app busy while the list's menu is open (taken out again).
@MainActor
final class IWRest: XCTestCase {
    private func run(_ part: String, watch: Bool = false) {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-scenario", "quiet", "-stillMotion", "-restWatch", "-iwList=" + part]
        app.launch()
        let open = app.buttons["sessions-more"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 40), part)
        Thread.sleep(forTimeInterval: 12)
        let began = Date()
        print("IW LIST \(part) opening")
        open.tap()
        print("IW LIST \(part) rests after \(String(format: "%.1f", Date().timeIntervalSince(began))) s")
        if watch {
            Thread.sleep(forTimeInterval: 15)
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)).tap()
            Thread.sleep(forTimeInterval: 12)
            for said in app.descendants(matching: .any)["rest-watch"].firstMatch.label.split(separator: "\n") { print("IW LIST \(part) says \(said)") }
        }
        app.terminate()
    }
    func testIWBaseA() { run("-", watch: true) }
    func testIWBaseB() { run("-") }
    func testIWBaseC() { run("-") }
    func testIWP() { run("P") }
    func testIWC() { run("C") }
    func testIWV() { run("V") }
    func testIWK() { run("K") }
    func testIWN() { run("N") }
    func testIWE() { run("E") }
    func testIWR() { run("R") }
    func testIWF() { run("F") }
    func testIWT() { run("T") }
    func testIWAll() { run("PCVKNERFT") }
}
