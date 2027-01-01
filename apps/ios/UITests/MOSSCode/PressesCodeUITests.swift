import XCTest

/// Controls of MOSS Code pressed on the stand-in environment: where it says no, its own words stand there and everything is as it was; then it is done.
@MainActor
final class PressesCodeUITests: XCTestCase {
    private func open(_ arguments: [String]) -> Presses {
        continueAfterFailure = false
        return Presses("com.waifucave.moss.code.ios", arguments)
    }
    private func session() -> (Presses, CodePanels) {
        let it = open(["-screen", "session", "-open", "c3", "-scenario", "work", "-refusesOnce"])
        return (it, CodePanels(app: it.app))
    }

    func testTheAccountAndADevice() {
        let it = open(["-screen", "settings", "-scenario", "work", "-refusesOnce"])
        HostSettingsChecks.open(it.app, "settings-tab-account", "Account")
        it.press("settings-account-out")
        it.says("A backup is running."); it.says("Sam")
        it.press("settings-account-out")
        it.says("Not signed in"); it.goes("A backup is running.")
        it.press("settings-account-google")
        it.says("No browser opens there.")
        it.press("settings-account-google")
        it.says("Sam"); it.goes("No browser opens there.")
        // (The same page as under Settings' own tab, a press nearer.)
        HostSettingsChecks.open(it.app, "settings-account-devices", "Devices")
        HostSettingsChecks.open(it.app, "settings-device-laptop0000000002", "Laptop")
        it.press("settings-device-remove")
        it.says("Its bots are still moving.")
        it.press("settings-device-remove")
        it.allow("Remove this device?")
        it.says("This device was removed.")
    }

    /// "Try again" under each list that wasn't read: it is asked for once more, and the words go.
    func testWhatWasNotReadIsReadByTryAgain() {
        var it = open(["-screen", "settings", "-scenario", "work", "-settingsTab", "account", "-readsRefused"])
        XCTAssertTrue(it.text("That list is busy.").waitForExistence(timeout: 40))
        // (It is busy for ten seconds: nothing but the press asks again.)
        for _ in 0..<12 where it.text("That list is busy.").exists { it.press("Try again"); _ = it.text("That list is busy.").waitForNonExistence(timeout: 3) }
        it.says("Sam"); it.goes("That list is busy.")
        it = open(["-screen", "settings", "-scenario", "work", "-settingsTab", "plugins|weather", "-readsRefused"])
        XCTAssertTrue(it.text("That list is busy.").waitForExistence(timeout: 40))
        it.press("Try again")
        it.goes("That list is busy.")
        it.press("plugin-access")
        it.press("plugin-read-again")
        XCTAssertTrue(it.element("plugin-read-again").waitForNonExistence(timeout: 15))
        XCTAssertTrue(it.element("plugin-version").exists)
        it = open(["-screen", "sessions", "-scenario", "work", "-searchOpen", "-readsRefused"])
        let field = it.app.searchFields.firstMatch
        XCTAssertTrue(field.wait(for: \.isHittable, toEqual: true, timeout: 40))
        if !it.app.keyboards.firstMatch.waitForExistence(timeout: 5) { field.tap() }
        field.typeText("tests passed")
        it.press("search-conversations-again")
        XCTAssertTrue(it.element("search-conversations-again").waitForNonExistence(timeout: 15))
        XCTAssertTrue(it.app.buttons.matching(NSPredicate(format: "label CONTAINS 'tests passed'")).firstMatch.waitForExistence(timeout: 15))
    }

    func testAPluginsVersionIsKept() {
        let it = open(["-screen", "settings", "-scenario", "work", "-settingsTab", "plugins|weather", "-refusesOnce"])
        it.press("plugin-access", within: 40)
        let keep = it.app.switches["Keep this version"].firstMatch
        XCTAssertTrue(keep.waitForExistence(timeout: 15))
        func toggle() { let own = keep.switches.firstMatch; if own.exists { own.tap() } else { keep.tap() } }
        toggle()
        it.says("An update of it is running.")
        XCTAssertEqual(keep.value as? String, "0")
        toggle()
        it.says("Change applied.")
        let on = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == '1'"), object: keep)
        XCTAssertEqual(XCTWaiter().wait(for: [on], timeout: 10), .completed)
    }

    func testATerminalATaskAndAPinnedAnswer() {
        let (it, panels) = session()
        // An answer, under its words.
        it.press("Pin answer", within: 40)
        it.alertSays("Twenty answers are pinned already.")
        it.press("Pin answer")
        XCTAssertTrue(it.app.buttons["Unpin answer"].firstMatch.waitForExistence(timeout: 15))
        panels.open("Terminal")
        it.press("New terminal")
        it.alertSays("This session may not open a terminal.")
        panels.newTerminal()
        it.press("terminal-close"); it.press("Close terminal", besides: "terminal-close")
        it.alertSays("A program there is still writing.")
        XCTAssertTrue(it.element("terminal-screen").exists)
        it.press("terminal-close"); it.press("Close terminal", besides: "terminal-close")
        XCTAssertTrue(it.element("terminal-screen").waitForNonExistence(timeout: 15))
        it.press("Done")
        XCTAssertTrue(it.app.buttons["session-more"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 15))
        panels.open("Background tasks")
        it.press("task-review")
        it.press("Stop")
        it.alertSays("It is saving its work.")
        it.press("Stop")
        XCTAssertTrue(it.app.buttons["Stop"].waitForNonExistence(timeout: 15))
    }

    func testASessionsStyleFolderAndSummary() {
        let (it, panels) = session()
        panels.open("Session controls")
        /// A row with a menu: its name, then what stands.
        func row(_ name: String) -> XCUIElement { it.app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch }
        func stands(_ name: String, _ choice: String) -> Bool { row(name).label.contains(choice) || (row(name).value as? String ?? "").contains(choice) }
        func become(_ name: String, _ choice: String) {
            for _ in 0..<60 where !stands(name, choice) { Thread.sleep(forTimeInterval: 0.25) }
            XCTAssertTrue(stands(name, choice), "\(name): \(row(name).label), \(row(name).value as? String ?? "")")
        }
        func choose(_ name: String, _ choice: String) {
            for _ in 0..<5 where !(row(name).exists && row(name).isHittable) { it.app.swipeUp() }
            row(name).tap(); it.press(choice)
        }
        XCTAssertTrue(it.app.navigationBars["Session controls"].waitForExistence(timeout: 15))
        choose("Output style", "Brief")
        it.alertSays("That style is gone.")
        XCTAssertTrue(stands("Output style", "Default"))
        choose("Output style", "Brief")
        XCTAssertTrue(row("Output style").waitForExistence(timeout: 10))
        become("Output style", "Brief")
        let path = it.app.textFields["Folder path"].firstMatch
        for _ in 0..<5 where !(path.exists && path.isHittable) { it.app.swipeUp() }
        path.tap(); path.typeText("home/Studio/garden\n")
        it.press("Change folder")
        it.alertSays("That folder belongs to another session.")
        XCTAssertEqual(path.value as? String, "home/Studio/garden")
        it.press("Change folder")
        it.says("home/Studio/garden")
        choose("Auto-compact at", "64000 tokens")
        it.alertSays("The model has less room than that.")
        XCTAssertTrue(stands("Auto-compact at", "Automatic"))
        choose("Auto-compact at", "64000 tokens")
        become("Auto-compact at", "64000")
    }

    func testAChangeIsSeenAPullRequestMadeAndFilesRestored() {
        let (it, panels) = session()
        panels.open("Changes")
        it.press("Create pull request")
        let title = it.app.textFields["Title from commits"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        title.tap(); title.typeText("Garden plan\n")
        it.press("Push and create pull request")
        it.alertSays("The branch has nothing new.")
        XCTAssertEqual(title.value as? String, "Garden plan")
        it.press("Push and create pull request")
        XCTAssertTrue(title.waitForNonExistence(timeout: 15))
        it.press("unlink-pull"); it.press("Unlink", besides: "unlink-pull")
        it.alertSays("It was linked by its author.")
        it.press("unlink-pull"); it.press("Unlink", besides: "unlink-pull")
        XCTAssertTrue(it.element("unlink-pull").waitForNonExistence(timeout: 15))
        it.press("Restore files from an earlier message")
        it.press("Check the folder picker", holding: true)
        it.press("Restore 1 files"); it.press("Restore files")
        it.says("The files changed since you looked.")
        it.back()
        it.press("Check the folder picker", holding: true)
        it.press("Restore 1 files"); it.press("Restore files")
        it.says("Restored 1 files")
    }

    func testAChangeIsMarkedSeen() {
        let (it, panels) = session()
        panels.open("Changes")
        it.press("Retry.swift", holding: true)
        it.press("Mark seen")
        it.alertSays("The file changed meanwhile.")
        it.press("Mark seen")
        XCTAssertTrue(it.app.buttons["Mark unseen"].waitForExistence(timeout: 15))
    }

    func testAConnectorsSignInIsBegun() {
        let (it, panels) = session()
        panels.open("Overview")
        it.press("Sign in to Issues on the environment")
        it.alertSays("No browser opens there.")
        it.press("Sign in to Issues on the environment")
        it.says("Finish signing in on the environment.")
    }

    func testARepositoryIsClonedAndTheCloneStopped() {
        let it = open(["-screen", "home", "-scenario", "work", "-refusesOnce"])
        it.press("start-folder", within: 40)
        it.press("start-repositories")
        let shop = it.app.buttons.matching(NSPredicate(format: "label CONTAINS 'sample/shop'")).firstMatch
        XCTAssertTrue(shop.wait(for: \.isHittable, toEqual: true, timeout: 15))
        shop.tap()
        it.says("GitHub knows no such repository.")
        shop.tap()
        it.press("Stop clone")
        it.says("It is writing its last files.")
        it.press("Stop clone")
        let over = it.app.buttons["Stop clone"].waitForNonExistence(timeout: 15)
        XCTAssertTrue(over, over ? "" : "it stands at \(it.app.buttons["Stop clone"].frame), the search field at \(it.app.searchFields.firstMatch.frame), on screen: " + it.app.staticTexts.allElementsBoundByIndex.suffix(12).map(\.label).joined(separator: " | "))
        XCTAssertTrue(shop.waitForExistence(timeout: 15))
    }

    func testAPrivateChatIsOpenedAndClosed() {
        let it = open(["-screen", "home", "-scenario", "work", "-refusesOnce"])
        it.press("New private chat", within: 40)
        it.alertSays("It has as many private chats as it can keep.")
        it.press("New private chat")
        it.press("Close chat"); it.press("Close and delete")
        it.alertSays("Its last answer is still being written.")
        XCTAssertTrue(it.app.buttons["Close chat"].exists)
        it.press("Close chat"); it.press("Close and delete")
        XCTAssertTrue(it.app.buttons["Close chat"].waitForNonExistence(timeout: 15))
        XCTAssertTrue(it.app.buttons["New private chat"].waitForExistence(timeout: 15))
    }

    /// A press on a notification, from where the system hands it over: its session opens; one that is gone is said.
    func testANotificationOpensItsSession() {
        var it = open(["-screen", "home", "-scenario", "quiet", "-pressedNotification", "default|c2"])
        let title = it.element("session-title")
        XCTAssertTrue(title.waitForExistence(timeout: 40))
        XCTAssertTrue(title.wait(for: \.label, toEqual: "Move the settings page to the new form", timeout: 15), title.label)
        it = open(["-screen", "home", "-scenario", "quiet", "-pressedNotification", "default|nothing"])
        XCTAssertTrue(it.app.alerts["That session isn't there any more."].waitForExistence(timeout: 40))
    }
}
