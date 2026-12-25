import XCTest

/// A bot proposes GitHub while the person has only their phone, with made-up data: the yes opens its page in the phone's Settings, a token is entered
/// there once and never shown again, and the switch goes on.
@MainActor
final class SetUpOnPhoneUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name; shot.lifetime = .keepAlways
        add(shot)
    }

    private func launch(_ more: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = more + ["-stillMotion"]
        app.launch()
        return app
    }
    private func hit(_ app: XCUIApplication, _ element: XCUIElement) {
        var tries = 0
        while !(element.exists && element.isHittable) && tries < 6 { app.swipeUp(); tries += 1 }
        element.tap()
    }

    func testTheYesOpensItsPageThereATokenIsEnteredOnceAndItGoesOn() {
        let app = launch(["-screen", "conversation", "-scenario", "connectToken", "-open", "alpha"])
        let yes = app.buttons["Set up"].firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 40))
        XCTAssertTrue(app.staticTexts["Set up GitHub?"].exists)
        XCTAssertTrue(app.staticTexts["The steps are in Settings, Plugins, GitHub, on Studio."].exists)
        XCTAssertTrue(app.buttons["Not now"].exists)
        keep("set-up-phone-1-card")
        // A card takes no press in its first moment.
        let ready = expectation(for: NSPredicate(format: "isEnabled == true AND isHittable == true"), evaluatedWith: yes)
        guard XCTWaiter.wait(for: [ready], timeout: 15) == .completed else {
            // What stood in the way, for the run's log.
            let lines = app.staticTexts.allElementsBoundByIndex.prefix(40).map(\.label).joined(separator: " | ")
            let notices = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.allElementsBoundByIndex.map(\.label)
            keep("set-up-phone-not-ready")
            let why = app.staticTexts.allElementsBoundByIndex.map(\.label).first { $0.hasPrefix("Wait a moment") || $0.hasPrefix("Scroll") || $0.hasPrefix("Open the") } ?? "nothing"
            return XCTFail("the yes takes no press, and says \(why): enabled \(yes.isEnabled), hittable \(yes.isHittable), at \(yes.frame), app state \(app.state.rawValue), system notices \(notices), on screen: \(lines)")
        }
        yes.tap()
        XCTAssertTrue(app.navigationBars["GitHub"].waitForExistence(timeout: 15), "the yes opens GitHub's page in Settings")
        XCTAssertTrue(app.staticTexts["Before it works"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["settings-set-up-page"].firstMatch.exists, "the button to the maker's page")
        keep("set-up-phone-2-page")

        // On before its token is there: the switch says what is missing, and stays off.
        let on = app.switches["settings-plugin-switch"].firstMatch
        func press() { on.switches.firstMatch.exists ? on.switches.firstMatch.tap() : on.tap() }
        XCTAssertTrue(on.waitForExistence(timeout: 10))
        press()
        XCTAssertTrue(app.staticTexts["Fill in Token first: the steps on GitHub's page say where it comes from."].waitForExistence(timeout: 10))

        let field = app.secureTextFields["Token"].firstMatch
        hit(app, field)
        field.typeText("made-up-token")
        hit(app, app.buttons["Save Token"].firstMatch)
        XCTAssertTrue(app.staticTexts["Saved"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Replace Token"].exists && app.buttons["Remove Token"].exists)
        XCTAssertEqual(app.secureTextFields.count, 0, "a saved token has no field that shows it")
        XCTAssertFalse(app.debugDescription.contains("made-up-token"))
        keep("set-up-phone-3-saved")

        var tries = 0
        while !on.isHittable && tries < 6 { app.swipeDown(); tries += 1 }
        press()
        let kept = expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: on)
        XCTAssertEqual(XCTWaiter.wait(for: [kept], timeout: 10), .completed, "it goes on")
        keep("set-up-phone-4-on")
    }

    func testASavedTokenIsReplacedOrRemoved() {
        let app = launch(["-screen", "settings", "-scenario", "connectTokenKept", "-settingsTab", "plugins|moss/github"])
        let replace = app.buttons["Replace Token"].firstMatch
        XCTAssertTrue(app.navigationBars["GitHub"].waitForExistence(timeout: 40))
        hit(app, replace)
        XCTAssertTrue(app.secureTextFields["Token"].waitForExistence(timeout: 10))
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(replace.waitForExistence(timeout: 10), "nothing changed")
        hit(app, app.buttons["Remove Token"].firstMatch)
        XCTAssertTrue(app.staticTexts["Not set"].waitForExistence(timeout: 10))
    }

    func testAYesToACardOfAnotherEnvironmentOpensThePageThere() {
        let app = launch(["-screen", "conversation", "-scenario", "connectThere", "-open", "alpha"])
        let yes = app.buttons["Set up"].firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 60))
        let ready = expectation(for: NSPredicate(format: "isEnabled == true AND isHittable == true"), evaluatedWith: yes)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 20), .completed)
        yes.tap()
        XCTAssertTrue(app.navigationBars["GitHub"].waitForExistence(timeout: 20))
        let field = app.secureTextFields["Token"].firstMatch
        hit(app, field)
        field.typeText("made-up-token")
        XCTAssertTrue(app.staticTexts["On Laptop"].exists, "where the key goes")
        keep("set-up-there-1-typed")
        hit(app, app.buttons["Save Token"].firstMatch)
        XCTAssertTrue(app.staticTexts["Saved"].waitForExistence(timeout: 10))
        keep("set-up-there-2-saved")
    }

    func testAPlainFieldIsTypedAndStaysReadable() {
        let app = launch(["-screen", "settings", "-scenario", "connectToken", "-settingsTab", "plugins|moss/meta"])
        XCTAssertTrue(app.navigationBars["Meta"].waitForExistence(timeout: 40))
        let field = app.textFields["App id"].firstMatch
        hit(app, field)
        field.typeText("made-up-id")
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 10), "kept")
        XCTAssertEqual(field.value as? String, "made-up-id")
    }

    func testWhatIsLeftForTheEnvironmentIsSaidWithItsName() {
        let app = launch(["-screen", "settings", "-scenario", "connectToken", "-settingsTab", "plugins|moss/slack"])
        XCTAssertTrue(app.navigationBars["Slack"].waitForExistence(timeout: 40))
        let line = app.staticTexts["Finish the sign-in on Studio: MOSS, Settings, Plugins, Slack."]
        var tries = 0
        while !(line.exists && line.isHittable) && tries < 8 { app.swipeUp(); tries += 1 }
        XCTAssertTrue(line.exists)
        app.navigationBars["Slack"].buttons.firstMatch.tap()
        HostSettingsChecks.open(app, "settings-plugin-moss/mac-calendar", "Apple Calendar")
        XCTAssertTrue(app.staticTexts["macOS asks on Studio. Connect it there: MOSS, Settings, Plugins."].waitForExistence(timeout: 10))
    }

    func testSettingsSaysThatTheRestIsLoadingOrThatTheEnvironmentIsOff() {
        var app = launch(["-screen", "settings", "-scenario", "settingsWait"])
        XCTAssertTrue(app.staticTexts["Loading Studio's settings"].waitForExistence(timeout: 40))
        app.terminate()
        app = launch(["-screen", "settings", "-scenario", "settingsOff"])
        XCTAssertTrue(app.staticTexts["Studio is off or can't be reached. Its settings show here once it's back."].waitForExistence(timeout: 40))
    }
}
