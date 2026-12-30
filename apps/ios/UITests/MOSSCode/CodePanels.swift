import XCTest

/// The way to MOSS Code's panels in the sample app, for the tests of what they do and for their audits.
@MainActor
struct CodePanels {
    let app: XCUIApplication
    static let session = ["-screen", "session", "-open", "c3", "-scenario", "work", "-stillMotion", "-moss.phone.language", "en"]
    static let list = ["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace", "-stillMotion", "-searchOpen", "-moss.phone.language", "en"]

    /// A panel of the session on the screen, by its line in the session's menu.
    func open(_ panel: String) {
        let menu = app.buttons["session-more"].firstMatch
        XCTAssertTrue(app.buttons["view-live-output"].firstMatch.waitForExistence(timeout: 40))
        menu.tap()
        let rows = app.descendants(matching: .any)["session-menu"].firstMatch
        // The files stand in the menu itself, the other panels behind its last row.
        for name in panel == "Files" ? [panel] : ["More", panel] {
            let line = rows.buttons[name].firstMatch
            XCTAssertTrue(line.waitForExistence(timeout: 10), name)
            Thread.sleep(forTimeInterval: 0.8)
            line.tap()
        }
    }
    func newTerminal() {
        let new = app.buttons["New terminal"].firstMatch
        XCTAssertTrue(new.wait(for: \.isHittable, toEqual: true, timeout: 10))
        // The sheet is still on its way up.
        Thread.sleep(forTimeInterval: 0.8)
        new.tap()
        XCTAssertTrue(app.staticTexts["terminal-screen"].firstMatch.waitForExistence(timeout: 10), "the terminal is open")
    }
    /// The sample's file, its words ready to be changed.
    func editFile() {
        open("Files")
        app.buttons["Sources"].firstMatch.tap()
        let file = app.buttons["Retry.swift"].firstMatch, edit = app.buttons["edit-file"].firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10)); file.tap()
        XCTAssertTrue(edit.wait(for: \.isHittable, toEqual: true, timeout: 10)); edit.tap()
        XCTAssertTrue(app.textViews["file-editor"].firstMatch.waitForExistence(timeout: 10))
    }
    /// A sample page the session opened, watched.
    func watchPage() {
        open("Browser")
        let address = app.textFields["browser-address"].firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        address.tap(); address.typeText("https://example.com/reports/q3")
        app.buttons["Open in session"].firstMatch.tap()
        XCTAssertTrue(app.buttons["tab-point"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 20))
    }
    /// That page as a phone's.
    func pageAsAPhones() {
        watchPage()
        // The page's size is chosen while the person has it, live.
        app.buttons["tab-take-over"].firstMatch.tap()
        let device = app.buttons["page-device"].firstMatch
        XCTAssertTrue(device.waitForExistence(timeout: 20))
        device.tap()
        let phone = app.buttons["Phone"].firstMatch
        XCTAssertTrue(phone.wait(for: \.isHittable, toEqual: true, timeout: 10)); phone.tap()
        XCTAssertTrue(device.wait(for: \.spokenValue, toEqual: "390 × 844", timeout: 10))
    }
    /// The page back at its beginning, where a press on something further down had scrolled it: by a finger beside the picture, which takes touches of its own.
    func toTheTop() {
        let corner = app.coordinate(withNormalizedOffset: .zero), x = 30.0, y = app.frame.height * 0.35
        corner.withOffset(CGVector(dx: x, dy: y)).press(forDuration: 0.05, thenDragTo: corner.withOffset(CGVector(dx: x, dy: y + 90)), withVelocity: .slow, thenHoldForDuration: 0.3)
    }
    /// A new routine's form, from the list of sessions.
    func newRoutine() {
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.wait(for: \.isHittable, toEqual: true, timeout: 40))
        if !app.keyboards.firstMatch.waitForExistence(timeout: 5) { search.tap() }
        search.typeText(">Routines")
        let place = app.buttons["Routines"].firstMatch
        XCTAssertTrue(place.wait(for: \.isHittable, toEqual: true, timeout: 10)); place.tap()
        let new = app.buttons["New routine"].firstMatch
        XCTAssertTrue(new.wait(for: \.isHittable, toEqual: true, timeout: 10)); new.tap()
        XCTAssertTrue(app.textFields["code-routine-name"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 10))
    }
}

/// The accessibility audit of a panel, opened by hand.
@MainActor
final class CodePanelsAudits: XCTestCase {
    func testDefaultSize_terminal() throws {
        try AuditRunner.run(bundleID: "com.waifucave.moss.code.ios", scene: ("terminal", CodePanels.session), size: nil, in: self, opens: { app in
            let panels = CodePanels(app: app)
            panels.open("Terminal"); panels.newTerminal()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20))
            app.typeText("ls\n")
        })
    }
}
