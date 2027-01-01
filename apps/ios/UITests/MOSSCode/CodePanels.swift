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

/// The accessibility audit of those panels, each opened by hand: at the usual text size, in the dark, and at the largest.
@MainActor
final class CodePanelsAudits: XCTestCase {
    private func audit(_ name: String, _ arguments: [String], _ look: String, _ opens: @escaping (CodePanels) -> Void) throws {
        try AuditRunner.run(bundleID: "com.waifucave.moss.code.ios", scene: (look == "dark" ? name + "-dark" : name, arguments + (look == "dark" ? ["-dark"] : [])),
                            size: look == "largest" ? AuditRunner.largest : nil, in: self, opens: { opens(CodePanels(app: $0)) })
    }

    func testDefaultSize_terminal() throws { try terminal("light") }
    func testDark_terminal() throws { try terminal("dark") }
    func testLargestAccessibilitySize_terminal() throws { try terminal("largest") }
    private func terminal(_ look: String) throws {
        try audit("terminal", CodePanels.session, look) { panels in
            panels.open("Terminal"); panels.newTerminal()
            XCTAssertTrue(panels.app.keyboards.firstMatch.waitForExistence(timeout: 20))
            panels.app.typeText("ls\n")
        }
    }

    func testDefaultSize_fileEditor() throws { try fileEditor("light") }
    func testDark_fileEditor() throws { try fileEditor("dark") }
    func testLargestAccessibilitySize_fileEditor() throws { try fileEditor("largest") }
    private func fileEditor(_ look: String) throws {
        try audit("fileEditor", CodePanels.session, look) { panels in
            panels.editFile()
            let words = panels.app.textViews["file-editor"].firstMatch
            words.tap(); words.typeText("// ")
        }
    }

    func testDefaultSize_pagePointing() throws { try pagePointing("light") }
    func testDark_pagePointing() throws { try pagePointing("dark") }
    func testLargestAccessibilitySize_pagePointing() throws { try pagePointing("largest") }
    private func pagePointing(_ look: String) throws {
        try audit("pagePointing", CodePanels.session, look) { panels in
            panels.watchPage()
            panels.app.buttons["tab-point"].firstMatch.tap()
            let page = panels.app.descendants(matching: .any)["page-pointer"].firstMatch
            XCTAssertTrue(page.waitForExistence(timeout: 10))
            page.coordinate(withNormalizedOffset: CGVector(dx: 120.0 / 640, dy: 262.0 / 400)).tap()
            XCTAssertTrue(panels.app.staticTexts["page-chosen-name"].firstMatch.waitForExistence(timeout: 10))
        }
    }

    func testDefaultSize_pageAsAPhones() throws { try pageAsAPhones("light") }
    func testDark_pageAsAPhones() throws { try pageAsAPhones("dark") }
    func testLargestAccessibilitySize_pageAsAPhones() throws { try pageAsAPhones("largest") }
    private func pageAsAPhones(_ look: String) throws {
        try audit("pageAsAPhones", CodePanels.session, look) { $0.pageAsAPhones(); $0.toTheTop() }
    }

    func testDefaultSize_pageSize() throws { try pageSize("light") }
    func testDark_pageSize() throws { try pageSize("dark") }
    func testLargestAccessibilitySize_pageSize() throws { try pageSize("largest") }
    private func pageSize(_ look: String) throws {
        try audit("pageSize", CodePanels.session, look) { panels in
            panels.pageAsAPhones()
            panels.app.buttons["page-device"].firstMatch.tap()
            let size = panels.app.buttons["Size"].firstMatch
            // The menu opens upward from the foot, Size at its top: where it is taller than the room, that end is scrolled to by a pull downward.
            XCTAssertTrue(panels.app.buttons["Rotate"].firstMatch.waitForExistence(timeout: 10))
            for _ in 0..<2 where !size.waitForExistence(timeout: 3) { panels.app.buttons["Rotate"].firstMatch.swipeDown() }
            XCTAssertTrue(size.waitForExistence(timeout: 10)); size.tap()
            XCTAssertTrue(panels.app.textFields["Width"].firstMatch.waitForExistence(timeout: 10))
            // A pull on the page puts the keys away.
            let keys = panels.app.keyboards.firstMatch, corner = panels.app.coordinate(withNormalizedOffset: .zero)
            XCTAssertTrue(keys.waitForExistence(timeout: 10))
            for _ in 0..<3 where keys.exists {
                // On an iPad the sheet stands in the middle of the screen: the pull is on it, under its fields.
                let pad = UIDevice.current.userInterfaceIdiom == .pad
                let from = pad ? panels.app.textFields["Width"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 0, dy: 180)) : corner.withOffset(CGVector(dx: 30, dy: 480))
                from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -120)), withVelocity: .slow, thenHoldForDuration: 0.3)
                _ = keys.waitForNonExistence(timeout: 3)
            }
            XCTAssertFalse(keys.exists, "the keys are put away")
        }
    }

    func testDefaultSize_codeRoutine() throws { try codeRoutine("light") }
    func testDark_codeRoutine() throws { try codeRoutine("dark") }
    func testLargestAccessibilitySize_codeRoutine() throws { try codeRoutine("largest") }
    func testIWFormHLight() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=H"], "light") { $0.newRoutine() } }
    func testIWFormHDark() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=H"], "dark") { $0.newRoutine() } }
    func testIWFormHLargest() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=H"], "largest") { $0.newRoutine() } }
    func testIWFormPLight() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=P"], "light") { $0.newRoutine() } }
    func testIWFormPDark() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=P"], "dark") { $0.newRoutine() } }
    func testIWFormPLargest() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=P"], "largest") { $0.newRoutine() } }
    func testIWFormHPLight() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=HP"], "light") { $0.newRoutine() } }
    func testIWFormHPDark() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=HP"], "dark") { $0.newRoutine() } }
    func testIWFormHPLargest() throws { try audit("codeRoutine", CodePanels.list + ["-iwForm=HP"], "largest") { $0.newRoutine() } }
    private func codeRoutine(_ look: String) throws {
        try audit("codeRoutine", CodePanels.list, look) { $0.newRoutine() }
    }
}
