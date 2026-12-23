import XCTest

/// The app is left while the microphone is open (`LiveEar`: the real microphone and audio session, nobody who writes it down). At the
/// first sign of leaving the recording ends and the audio session is let go of, before the app is anywhere in the background. The times
/// are the app's own (`LeaveTimes`), printed as `IW leaving`.
@MainActor
final class LeavingWhileDictatingUITests: XCTestCase {
    private var app: XCUIApplication!
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    override func setUp() { continueAfterFailure = false }

    private var microphone: XCUIElement { app.buttons.matching(identifier: "composer-microphone").firstMatch }
    private func wait(_ seconds: TimeInterval, _ done: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if done() { return true }; Thread.sleep(forTimeInterval: 0.25) }
        return done()
    }

    private func listen(_ ear: String = "live") {
        app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-open", "alpha", "-scenario", "quiet", "-stillMotion", "-dictation", ear, "-measureLeaving"]
        app.launch()
        XCTAssertTrue(microphone.waitForExistence(timeout: 30))
        XCTAssertTrue(wait(10) { microphone.isHittable })
        microphone.tap()
        let allow = springboard.alerts.buttons.matching(NSPredicate(format: "label IN %@", ["Allow", "OK"])).firstMatch
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        XCTAssertTrue(wait(20) { microphone.label == "Stop dictation" && times["open"] != nil }, "it listens: '\(microphone.label)' \(times)")
    }
    private var times: [String: Double] {
        let label = app.staticTexts["leave-times"]
        guard label.exists else { return [:] }
        return Dictionary(label.label.split(separator: " ").compactMap { part in
            let p = part.split(separator: "="); return p.count == 2 ? Double(p[1]).map { (String(p[0]), $0) } : nil
        }, uniquingKeysWith: { a, _ in a })
    }

    /// Leaves, stays away for three seconds and comes back; every time is said from the first sign of leaving.
    private func leaving(_ how: String, _ leave: () -> Void, back: () -> Void = {}) {
        listen()
        leave()
        Thread.sleep(forTimeInterval: 3)
        back()
        app.activate()
        XCTAssertTrue(wait(20) { times["active"] != nil }, "it is back")
        // What closes only now was open all the while.
        _ = wait(5) { times["closed"] != nil }
        let t = times
        guard let first = t["resign"] else { return XCTFail("\(how): the app was never left: \(t)") }
        let said = ["ended", "closed", "released", "kept", "background", "active"].map { k in "\(k) \(t[k].map { String(format: "%.0f", $0 - first) } ?? "never")" }
        print("IW leaving \(how): \(said.joined(separator: ", ")) ms after the first sign")
        guard let ended = t["ended"], let closed = t["closed"], let released = t["released"], let active = t["active"] else {
            return XCTFail("\(how): the microphone was not closed and let go: \(said)")
        }
        XCTAssertLessThan(ended, t["background"] ?? active, "\(how): it ends at the first sign, not in the background")
        XCTAssertLessThan(closed, active, "\(how): it was closed while the app was away")
        XCTAssertLessThan(released, active, "\(how): the audio session was let go while the app was away")
        XCTAssertTrue(wait(10) { microphone.label == "Dictate" }, "and it is off")
    }

    func testHome() { leaving("home") { XCUIDevice.shared.press(.home) } }

    func testAnotherAppInFront() { leaving("another app") { XCUIApplication(bundleIdentifier: "com.apple.Preferences").activate() } }

    func testTheAppSwitcher() {
        leaving("app switcher") {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.999))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55)), withVelocity: .slow, thenHoldForDuration: 1.5)
        }
    }

    func testLock() {
        let press = NSSelectorFromString("pressLockButton")
        XCTAssertTrue(XCUIDevice.shared.responds(to: press), "the simulator has a lock button")
        leaving("lock", { XCUIDevice.shared.perform(press) }, back: { XCUIDevice.shared.press(.home) })
    }

    /// The system says that something else took the microphone, as when a call comes; the app stays in front.
    func testACall() {
        listen("call")
        XCTAssertTrue(wait(15) { times["closed"] != nil && times["released"] != nil }, "closed and let go: \(times)")
        let t = times
        print("IW leaving call: closed \(String(format: "%.0f", t["closed"]! - (t["lost"] ?? 0))), released \(String(format: "%.0f", t["released"]! - (t["lost"] ?? 0))) ms after the system said so")
        XCTAssertNotNil(t["lost"])
        XCTAssertTrue(wait(10) { microphone.label == "Dictate" }, "and it is off")
    }
}
