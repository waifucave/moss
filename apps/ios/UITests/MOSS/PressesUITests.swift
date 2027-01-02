import XCTest

/// Controls of MOSS pressed on the stand-in environment: where it says no, its own words stand there and everything is as it was; then it is done.
@MainActor
final class PressesUITests: XCTestCase {
    private func open(_ arguments: [String]) -> Presses {
        continueAfterFailure = false
        return Presses("com.waifucave.moss.ios", arguments)
    }

    func testAnotherEnvironmentIsMadeTheMainOneAndThisPhoneLeaves() {
        let it = open(["-screen", "settings", "-scenario", "quiet", "-refusesOnce"])
        HostSettingsChecks.open(it.app, "settings-tab-devices", "Devices")
        HostSettingsChecks.open(it.app, "settings-device-studio0000000001", "Studio")
        it.press("settings-device-transfer"); it.press("settings-device-to-laptop0000000002")
        it.says("Laptop runs an older MOSS."); it.says("· Main")
        it.press("settings-device-transfer"); it.press("settings-device-to-laptop0000000002")
        it.allow("Make this the main environment?")
        it.goes("· Main"); it.goes("Laptop runs an older MOSS.")
        it.back()
        HostSettingsChecks.open(it.app, "settings-device-phone00000000003", "My phone")
        it.press("settings-device-leave")
        it.says("Nobody could be asked.")
        it.press("settings-device-leave")
        it.allow("Leave your devices?")
        it.says("This device was removed.")
    }

    /// The same way out on this phone's own page: what the environment says to it stands there, where it was pressed.
    func testLeavingFromThisPhonesPageSaysWhyNot() {
        let it = open(["-screen", "settings", "-scenario", "joinedHosts", "-settingsTab", "phone", "-refusesOnce"])
        it.press("settings-leave", within: 40)
        it.says("Nobody could be asked.")
        it.press("settings-leave")
        it.allow("Leave your devices?")
    }

    func testASavedSecretIsRemovedForGood() {
        let it = open(["-screen", "settings", "-scenario", "quiet", "-refusesOnce"])
        HostSettingsChecks.open(it.app, "settings-tab-keys", "Keys and sign-ins")
        HostSettingsChecks.open(it.app, "settings-secret-home-hub", "home-hub")
        it.press("settings-secret-remove"); it.press("Remove for good")
        it.says("The keychain is locked.")
        it.press("settings-secret-remove"); it.press("Remove for good")
        XCTAssertTrue(it.app.navigationBars["Keys and sign-ins"].waitForExistence(timeout: 15))
        XCTAssertTrue(it.element("settings-secret-home-hub").waitForNonExistence(timeout: 10))
    }

    /// "Try again" under the saved secrets that weren't read.
    func testTheSavedSecretsAreReadByTryAgain() {
        let it = open(["-screen", "settings", "-scenario", "quiet", "-settingsTab", "keys", "-readsRefused"])
        it.press("Try again", within: 40)
        it.goes("That list is busy.")
        XCTAssertTrue(it.element("settings-secret-home-hub").waitForExistence(timeout: 15))
    }

    /// The environment's own pages weren't read as Settings opened: the first page says that something is missing, and reads it again.
    func testPagesThatWereNeverReadAreAskedForByTryAgain() {
        let it = open(["-screen", "settings", "-scenario", "quiet", "-pagesRefused"])
        let missing = it.text("Some settings didn’t load.")
        XCTAssertTrue(missing.waitForExistence(timeout: 40))
        XCTAssertFalse(it.element("settings-tab-privacy").exists)
        // (It is busy for ten seconds: nothing but the press asks again.)
        for _ in 0..<12 where missing.exists { it.press("Try again"); _ = missing.waitForNonExistence(timeout: 3) }
        it.goes("Some settings didn’t load.")
        XCTAssertTrue(it.element("settings-tab-privacy").waitForExistence(timeout: 15))
    }

    func testABotIsArchived() {
        let it = open(["-screen", "conversation", "-open", "alpha", "-scenario", "quiet", "-settingsTab", "bot", "-refusesOnce"])
        XCTAssertTrue(it.app.segmentedControls.buttons["Conversation"].firstMatch.waitForExistence(timeout: 40))
        it.app.segmentedControls.buttons["Conversation"].firstMatch.tap()
        it.press("archive-bot"); it.press("Archive", besides: "archive-bot")
        it.says("Alpha is in the middle of a turn.")
        it.press("archive-bot"); it.press("Archive", besides: "archive-bot")
        XCTAssertTrue(it.element("archive-bot").waitForNonExistence(timeout: 15))
        XCTAssertTrue(it.element("bot-top-name").waitForExistence(timeout: 15))
        XCTAssertNotEqual(it.element("bot-top-name").label, "Alpha")
    }

    func testATurnIsStopped() {
        let it = open(["-screen", "conversation", "-open", "alpha", "-scenario", "longTurn", "-refusesOnce"])
        it.press("Stop", within: 40)
        it.says("The turn is being handed to another environment.")
        it.press("Stop")
        XCTAssertTrue(it.app.buttons["Stop"].waitForNonExistence(timeout: 15))
    }

    /// A press on a notification, from where the system hands it over: its bot opens on its environment; one that is gone is said.
    func testANotificationOpensItsBot() {
        var it = open(["-screen", "home", "-scenario", "multiHost", "-pressedNotification", "workstation|cedar"])
        let name = it.element("bot-top-name")
        XCTAssertTrue(name.waitForExistence(timeout: 40))
        XCTAssertTrue(name.wait(for: \.label, toEqual: "Cedar", timeout: 20), name.label)
        it = open(["-screen", "home", "-scenario", "multiHost", "-pressedNotification", "default|nobody"])
        XCTAssertTrue(it.app.alerts["That bot isn't there any more."].waitForExistence(timeout: 40))
    }

    /// The link goes while a secret is asked for: its card stays and says so, sends nothing, and takes what stands in its field once the link is back.
    func testASecretsCardOutlivesTheLink() {
        let it = open(["-screen", "conversation", "-scenario", "privateEntry", "-open", "alpha", "-linkAway"])
        let away = it.text("Your environment can’t be reached right now."), field = it.app.secureTextFields["private-entry-field"]
        XCTAssertTrue(away.waitForExistence(timeout: 40))
        XCTAssertTrue(field.exists)
        XCTAssertFalse(it.app.buttons["Save"].isEnabled); XCTAssertFalse(it.app.buttons["Not now"].isEnabled)
        field.tap()
        XCTAssertTrue(it.app.keyboards.firstMatch.waitForExistence(timeout: 10))
        let made = String(UUID().uuidString.prefix(8))
        field.typeText(made)
        XCTAssertTrue(away.waitForNonExistence(timeout: 20), "the link is back")
        XCTAssertTrue((field.value as? String)?.count == made.count, "what was typed stands in its field")
        it.press("Save")
        XCTAssertTrue(it.app.descendants(matching: .any).matching(identifier: "private-entry-saved").element(boundBy: 1).waitForExistence(timeout: 20))
        XCTAssertTrue(field.waitForNonExistence(timeout: 10))
    }
}
