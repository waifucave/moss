import XCTest

/// Every bot in the open side panel lives: its drawing changes while the panel is open, also after the panel was closed and opened
/// again, after a scroll and after a return to the app. Under Reduce Motion each one holds still.
@MainActor
final class RailAliveUITests: XCTestCase {
    private func launch(_ more: [String] = []) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "home", "-measureFaces"] + more
        app.launch()
        XCTAssertTrue(app.buttons["drawer-open"].waitForExistence(timeout: 30))
        return app
    }

    private func open(_ app: XCUIApplication) {
        app.buttons["drawer-open"].tap()
        XCTAssertTrue(app.buttons["rail-settings"].waitForExistence(timeout: 10))
    }

    private func close(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.45)).tap()
        XCTAssertTrue(app.buttons["rail-settings"].waitForNonExistence(timeout: 10))
    }

    /// The faces wholly between the plus and the search button, by the bot's name.
    private func faces(_ app: XCUIApplication) -> [(String, CGRect)] {
        let top = app.buttons["new"].frame.maxY, bottom = app.buttons["bot-search"].frame.minY - 24
        return app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'rail-bot-'")).allElementsBoundByIndex
            .map { ($0.label, $0.frame) }.filter { $0.1.minY >= top && $0.1.maxY <= bottom }
    }

    /// The names whose drawing stays the same for eight seconds (a sleeping bot breathes slowly).
    private func still(_ app: XCUIApplication, _ when: String) -> [String] {
        let faces = faces(app)
        XCTAssertGreaterThan(faces.count, 6, "\(when): the panel shows its bots")
        var first: [String: Data] = [:], moved: Set<String> = []
        let deadline = Date().addingTimeInterval(8)
        repeat {
            let image = XCUIScreen.main.screenshot().image
            guard let cg = image.cgImage else { continue }
            for (name, frame) in faces where !moved.contains(name) {
                let box = frame.insetBy(dx: 8, dy: 4).applying(CGAffineTransform(scaleX: image.scale, y: image.scale)).integral
                guard let face = cg.cropping(to: box), let data = UIImage(cgImage: face).pngData() else { continue }
                if let before = first[name] { if before != data { moved.insert(name) } } else { first[name] = data }
            }
            Thread.sleep(forTimeInterval: 0.4)
        } while Date() < deadline && moved.count < faces.count
        let left = faces.map(\.0).filter { !moved.contains($0) }
        print("IW RAIL \(when): \(faces.count) bots, still \(left)")
        return left
    }

    func testEveryBotOfTheOpenPanelLives() {
        let app = launch()
        open(app)
        XCTAssertEqual(still(app, "opened"), [])
        for _ in 0..<3 { close(app); open(app) }
        XCTAssertEqual(still(app, "opened again"), [])
        let list = app.coordinate(withNormalizedOffset: CGVector(dx: 0.09, dy: 0.6))
        list.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.09, dy: 0.35)))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(still(app, "scrolled"), [])
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        app.activate()
        XCTAssertTrue(app.buttons["rail-settings"].waitForExistence(timeout: 10))
        XCTAssertEqual(still(app, "back in the app"), [])
    }

    /// What the panel costs: its pictures, the processor's time over two seconds, and each slide (pictures, longest wait).
    func testWhatTheOpenPanelCosts() {
        let app = launch()
        let report = app.staticTexts["face-measurements"]
        XCTAssertTrue(report.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 6)
        print("IW FACE closed: \(report.label)")
        for _ in 0..<3 { open(app); Thread.sleep(forTimeInterval: 2); close(app); Thread.sleep(forTimeInterval: 1) }
        open(app)
        Thread.sleep(forTimeInterval: 8)
        close(app)
        XCTAssertTrue(report.waitForExistence(timeout: 10))
        print("IW FACE open: \(report.label)")
        Thread.sleep(forTimeInterval: 6)
        print("IW FACE closed again: \(report.label)")
        XCTAssertTrue(report.label.contains(" faces=1 "), "closed, only the bot at the top of the chat is worked out")
    }

    func testUnderReduceMotionEveryBotHoldsStill() {
        let app = launch(["-stillMotion"])
        open(app)
        let all = faces(app).map(\.0)
        XCTAssertEqual(still(app, "Reduce Motion"), all)
    }
}
