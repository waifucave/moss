import XCTest

/// A new routine that something else than a time starts, made by hand on the phone, with made-up data.
@MainActor
final class RoutineStartsUITests: XCTestCase {
    private func launch(_ at: String) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", at, "-stillMotion"]
        app.launch()
        return app
    }
    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    private func turn(_ element: XCUIElement) { element.switches.firstMatch.exists ? element.switches.firstMatch.tap() : element.tap() }
    private func reach(_ app: XCUIApplication, _ element: XCUIElement) {
        // (Slowly: a swipe runs past the row, and the list lets go of what is out of sight.)
        for _ in 0..<10 where !(element.exists && element.isHittable) {
            let from = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.45))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -170)), withVelocity: .slow, thenHoldForDuration: 0.2)
        }
    }

    /// Gmail's service isn't connected: its line, its page over the form, and the form as it was once the service is on.
    func testAServiceIsConnectedFromTheFormAndWhatWasTypedStays() {
        let app = launch("routine-new:gmail")
        XCTAssertTrue(app.staticTexts["Connect Google on Studio to use this."].waitForExistence(timeout: 40))
        XCTAssertFalse(app.buttons["Create"].isEnabled, "nothing can be made before it is connected")
        let name = app.textFields["routine-name"]
        name.tap()
        name.typeText("X")
        let typed = name.value as? String ?? ""
        XCTAssertEqual(typed.count, "Morning mail".count + 1, typed)
        element(app, "routine-connect").tap()
        XCTAssertTrue(app.navigationBars["Google"].waitForExistence(timeout: 20), "its page in the phone's Settings")
        let on = app.switches["settings-plugin-switch"].firstMatch
        XCTAssertTrue(on.waitForExistence(timeout: 15))
        turn(on)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: on)], timeout: 10), .completed)
        app.navigationBars["Google"].buttons["Close"].tap()
        let from = element(app, "routine-field-from")
        XCTAssertTrue(from.waitForExistence(timeout: 20), "the form goes on by itself")
        XCTAssertFalse(element(app, "routine-connect-line").exists)
        XCTAssertEqual(name.value as? String, typed)
        from.tap()
        from.typeText("anna@example.com")
        app.buttons["Create"].tap()
        XCTAssertTrue(name.waitForNonExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND value CONTAINS 'When a mail comes from anna@example.com in Gmail'", typed)).firstMatch.waitForExistence(timeout: 15))
    }

    /// What starts it is picked in the system's menu; the bot's sign-in is a switch, in the new one and in the one that is there.
    func testAPageIsPickedAndTheBotsSignInIsASwitch() {
        let app = launch("routine-new")
        let name = app.textFields["routine-name"], starts = app.buttons["What starts it"].firstMatch
        XCTAssertTrue(starts.waitForExistence(timeout: 40))
        XCTAssertEqual(starts.value as? String, "Schedule")
        name.tap(); name.typeText("Tickets")
        starts.tap()
        let page = app.buttons["When a web page changes"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 15))
        page.tap()
        let url = element(app, "routine-field-url")
        XCTAssertTrue(url.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Monday"].exists, "no time beside it")
        url.tap(); url.typeText("https://example.com/tickets")
        let own = app.switches["routine-field-browser"].firstMatch
        reach(app, own)
        XCTAssertEqual(own.label, "Use the bot’s sign-in"); XCTAssertEqual(own.value as? String, "0")
        turn(own)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: own)], timeout: 10), .completed)
        let does = element(app, "routine-instructions")
        reach(app, does)
        does.tap(); does.typeText("Tell me.")
        app.buttons["Create"].tap()
        XCTAssertTrue(does.waitForNonExistence(timeout: 15))
        let edit = app.buttons["Edit Tickets"]
        for state in ["1", "0"] {
            for _ in 0..<6 where !edit.waitForExistence(timeout: 3) || !edit.isHittable { app.swipeUp() }
            edit.tap()
            XCTAssertTrue(own.waitForExistence(timeout: 15))
            reach(app, own)
            XCTAssertEqual(own.value as? String, state)
            if state == "0" { break }
            turn(own)
            app.buttons["Save"].tap()
            XCTAssertTrue(own.waitForNonExistence(timeout: 15))
        }
    }

    /// For one look: what the menu does with and without the keyboard.
    func testLookAtTheMenu() {
        for (name, types, waits) in [("plain", false, 0.0), ("typed", true, 0.0), ("typed, waited", true, 3.0), ("focused only", true, -1.0)] {
            let app = launch("routine-new")
            let field = app.textFields["routine-name"], starts = app.buttons["What starts it"].firstMatch
            XCTAssertTrue(starts.waitForExistence(timeout: 40))
            if types { field.tap(); if waits >= 0 { field.typeText("Tickets") } }
            if waits > 0 { Thread.sleep(forTimeInterval: waits) }
            print("IW MENU \(name): keys \(app.keyboards.firstMatch.exists) row \(starts.frame) hit \(starts.isHittable)")
            starts.tap()
            let page = app.buttons["When a web page changes"].firstMatch
            let came = page.waitForExistence(timeout: 6)
            print("IW MENU \(name): open \(came), keys \(app.keyboards.firstMatch.exists) row \(starts.exists ? "\(starts.frame)" : "gone")")
            if !came {
                for line in app.debugDescription.split(separator: "\n") where line.contains("web page") || line.contains("Menu") || line.contains("Schedule") { print("IW MENU \(name) tree: \(line.prefix(220))") }
                starts.tap()
                print("IW MENU \(name): second press open \(page.waitForExistence(timeout: 6))")
            }
            app.terminate()
        }
    }

    /// The plugin's no stands under the fields, in its words, and what was typed stays.
    func testARefusalStandsAtTheForm() {
        let app = launch("routine-new-refused:slack")
        let why = app.staticTexts["routine-why"]
        XCTAssertTrue(why.waitForExistence(timeout: 40))
        XCTAssertTrue(why.label.hasPrefix("Slack finds several for \u{201C}Anna\u{201D}"), why.label)
        XCTAssertEqual(element(app, "routine-field-in").value as? String, "Anna")
        XCTAssertTrue(app.buttons["Create"].isEnabled)
    }
}
