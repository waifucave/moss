import XCTest

/// A bot proposes GitHub while the person has only their phone: as far as the phone leads, with made-up data. The yes is given on the phone; the token is
/// entered on the computer, and each place on the way says so.
@MainActor
final class SetUpOnPhoneUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name; shot.lifetime = .keepAlways
        add(shot)
    }

    func testTheCardSaysWhereTheStepsAreAndItsYesOpensNothingOnThePhone() {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = ["-screen", "conversation", "-scenario", "connectToken", "-open", "alpha", "-stillMotion"]
        app.launch()
        let yes = app.buttons["Set up"].firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 40))
        XCTAssertTrue(app.staticTexts["Set up GitHub?"].exists)
        XCTAssertTrue(app.staticTexts["The steps are on Beta: MOSS, Settings, Plugins, GitHub."].exists)
        XCTAssertTrue(app.buttons["Not now"].exists)
        keep("set-up-phone-1-card")
        // A card takes no press in its first moment.
        let ready = expectation(for: NSPredicate(format: "isEnabled == true AND isHittable == true"), evaluatedWith: yes)
        wait(for: [ready], timeout: 15)
        yes.tap()
        XCTAssertTrue(yes.waitForNonExistence(timeout: 15), "the yes is taken")
        XCTAssertEqual(app.state, .runningForeground, "no page opened over MOSS")
        XCTAssertEqual(app.secureTextFields.count, 0, "nothing asks for the token on the phone")
        keep("set-up-phone-2-after-yes")
    }

    func testThePhonesOwnSettingsHaveNoFieldForTheTokenAndSayWhatIsMissing() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "connectToken"])
        HostSettingsChecks.open(app, "settings-tab-plugins", "Plugins")
        HostSettingsChecks.open(app, "settings-plugin-moss/github", "GitHub")
        XCTAssertEqual(app.secureTextFields.count, 0)
        let on = app.switches["settings-plugin-switch"].firstMatch
        XCTAssertTrue(on.waitForExistence(timeout: 10))
        on.switches.firstMatch.exists ? on.switches.firstMatch.tap() : on.tap()
        XCTAssertTrue(app.staticTexts["Fill in Token first: the steps on GitHub's page say where it comes from."].waitForExistence(timeout: 10))
        keep("set-up-phone-3-settings")
    }
}
