import XCTest

/// The simulator picture job launches the fake and uses actual touches for
/// system menus. Never capture a launch screen or a half-open composer.
@MainActor
final class CodeLayoutPictures: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")

    private func ready(_ element: XCUIElement) throws {
        guard element.waitForExistence(timeout: 40) else {
            throw NSError(domain: "Missing picture state", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: element.description])
        }
    }

    private func identified(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func item(_ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch
    }

    private func capture(_ name: String, when element: XCUIElement) throws {
        try ready(element)
        // Let the menu's spring and the keyboard finish after accessibility
        // has published the destination. Never fall back to a timed Home shot.
        Thread.sleep(forTimeInterval: 0.8)
        try ready(element)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("code-\(name).png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
    }

    private func launch(_ screen: String, session: String = "c1", scenario: String = "codeLayout") throws {
        app.launchArguments = ["-screen", screen, "-scenario", scenario, "-open", session, "-stillMotion"] + (scenario == "threeHosts" ? ["-everyPlace"] : [])
        app.launch()
        if screen == "session" {
            try ready(identified("session-title"))
            try ready(identified("chrome-composer"))
            try ready(app.buttons["Add to message"])
        } else {
            try ready(app.buttons["sessions-more"])
            try ready(identified("list-row"))
        }
    }

    func testSendMotion() throws {
        app.launchArguments = ["-screen", "session", "-scenario", "quiet", "-open", "c2", "-draft", "Please check the totals again."]
        app.launch()
        let send = identified("chrome-composer").buttons["Send"].firstMatch
        try capture("send-before", when: send)
        send.tap()
        try capture("send-after", when: item("You: Please check the totals again."))
    }

    private func focus() throws {
        let bar = identified("chrome-composer")
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        try ready(field)
        field.tap()
        try ready(app.buttons["composer-model"])
        try ready(app.keyboards.firstMatch)
    }

    /// The computer's screen on the phone: upright, on its side, larger under two fingers, and with the keys a phone lacks.
    func testScreen() throws {
        app.launchArguments = ["-screen", "environments", "-scenario", "screenShare", "-environmentScreen", "Studio", "-stillMotion", "-moss.phone.screen.directTouch", "YES"]
        app.launch()
        let picture = identified("screen-picture"), keyboard = app.buttons["Keyboard"]
        try capture("screen-watch-upright", when: keyboard)
        XCTAssertTrue(app.buttons["Display"].exists, "the environment has two displays")
        XCTAssertTrue(identified("screen-in-control").exists)
        XCTAssertTrue(app.staticTexts["When no one is there"].exists)
        app.buttons["More"].tap()
        try ready(app.buttons["Turn the picture"].firstMatch)
        app.buttons["Turn the picture"].firstMatch.tap()
        let wide = NSPredicate { _, _ in self.app.frame.width > self.app.frame.height }
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: wide, evaluatedWith: nil)], timeout: 15), .completed)
        try capture("screen-watch-side", when: keyboard)
        // The buttons stand beside the picture, never over it.
        XCTAssertFalse(app.buttons["screen-done"].frame.intersects(picture.frame), "\(app.buttons["screen-done"].frame) \(picture.frame)")
        keyboard.tap()
        try capture("screen-watch-side-keys", when: app.buttons["Hide keyboard"])
        app.buttons["Hide keyboard"].tap()
        try ready(keyboard)
        // The cross leaves the screen altogether.
        app.buttons["screen-done"].tap()
        let upright = NSPredicate { _, _ in self.app.frame.width < self.app.frame.height }
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: upright, evaluatedWith: nil)], timeout: 15), .completed)
        XCTAssertTrue(picture.waitForNonExistence(timeout: 15))
        app.launch()
        try ready(keyboard)
        let fits = picture.frame.width
        picture.pinch(withScale: 2.5, velocity: 2)
        XCTAssertGreaterThan(picture.frame.width, fits * 1.5)
        try capture("screen-watch-zoomed", when: keyboard)
        keyboard.tap()
        try ready(app.keyboards.firstMatch)
        let command = app.buttons["Command"]
        try ready(command)
        command.tap()
        XCTAssertTrue(command.isSelected)
        try capture("screen-watch-keys", when: command)
        app.keys["c"].tap()
        let letGo = NSPredicate { _, _ in !command.isSelected }
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: letGo, evaluatedWith: nil)], timeout: 15), .completed, "held for one key")
        app.buttons["Hide keyboard"].tap()
    }

    /// The buttons beside the watched screen: its sound, copy and paste, and what is under More. Paste is iOS's own button, and it asks nothing.
    func testScreenButtons() throws {
        app.launchArguments = ["-screen", "environments", "-scenario", "screenShare", "-environmentScreen", "Studio", "-stillMotion", "-moss.phone.screen.directTouch", "YES"]
        app.launch()
        let sound = app.buttons["Sound"], clipboard = app.buttons["Clipboard"], more = app.buttons["More"]
        try ready(sound)
        XCTAssertEqual(sound.value as? String, "Off", "off at every opening")
        func says(_ words: String) {
            let it = NSPredicate { _, _ in sound.value as? String == words }
            XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: it, evaluatedWith: nil)], timeout: 15), .completed, "\(words), not \(String(describing: sound.value))")
        }
        sound.tap()
        try capture("screen-watch-sound-menu", when: item("No sound"))
        for name in ["All sound", "Only the app in front", "Browser", "Music"] { XCTAssertTrue(item(name).exists, name) }
        item("All sound").tap()
        says("On")
        sound.tap()
        try ready(item("Music"))
        item("Music").tap()
        says("Music")
        try capture("screen-watch-sound-app", when: sound)
        app.buttons["Display"].tap()
        try ready(item("Display 2"))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        more.tap()
        try capture("screen-watch-more", when: item("Direct touch"))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "· Direct")).firstMatch.exists, "how the watch runs")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        try ready(clipboard)
        clipboard.tap()
        let paste = app.buttons["Paste"].firstMatch
        try ready(paste)
        XCTAssertGreaterThan(paste.frame.width, 80, "it is there to be pressed")
        try capture("screen-watch-clipboard", when: item("Copy"))
        app.buttons["Copy"].firstMatch.tap()
        // "Copied" goes sooner than a test on a slow machine looks: the paste below shows that it was.
        XCTAssertTrue(paste.waitForNonExistence(timeout: 15))
        Thread.sleep(forTimeInterval: 1)
        clipboard.tap()
        try ready(paste)
        paste.tap()
        // The sample computer says what it was given: what was copied a moment ago, with no question in between.
        let pasted = app.staticTexts["Pasted there: The numbers from the sheet"]
        XCTAssertTrue(pasted.waitForExistence(timeout: 15), app.debugDescription)
        try capture("screen-watch-pasted", when: pasted)
        XCTAssertEqual(XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.count, 0)
    }

    /// ⌘V on a keyboard attached to the phone pastes what is on the phone, and iOS asks nothing.
    func testScreenPasteKeys() throws {
        app.launchArguments = ["-screen", "environments", "-scenario", "screenShare", "-environmentScreen", "Studio", "-stillMotion", "-moss.phone.screen.directTouch", "YES"]
        app.launch()
        let clipboard = app.buttons["Clipboard"], copy = app.buttons["Copy"].firstMatch
        try ready(clipboard)
        clipboard.tap()
        try ready(copy)
        copy.tap()
        XCTAssertTrue(app.buttons["Paste"].firstMatch.waitForNonExistence(timeout: 15))
        Thread.sleep(forTimeInterval: 1)
        app.typeKey("v", modifierFlags: .command)
        XCTAssertTrue(app.staticTexts["Pasted there: The numbers from the sheet"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertEqual(XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.count, 0)
    }

    func testSession() throws {
        try launch("session")
        try capture("layout-rest", when: app.buttons["Copy answer"])
        try focus()
        try capture("layout-open", when: app.buttons["composer-permission"])
        app.buttons["session-more"].tap()
        try capture("layout-session-menu", when: item("Organize"))
        item("Organize").tap()
        try ready(item("Copy session ID"))
    }

    /// A chat's menu: no changes to a project in it.
    func testChat() throws {
        try launch("session", session: "chat1", scenario: "chats")
        app.buttons["session-more"].tap()
        try capture("chats-menu", when: item("Organize"))
        XCTAssertTrue(item("Files").exists)
        XCTAssertFalse(item("Changes").exists)
        item("Organize").tap()
        try ready(item("Copy session ID"))
    }

    /// A chat goes to another environment, and one whose environment is off goes on with a copy.
    func testMove() throws {
        try launch("session", session: "chat1b", scenario: "chatVersions")
        app.buttons["session-more"].tap()
        try ready(item("Organize"))
        item("Organize").tap()
        try ready(item("Move"))
        item("Move").tap()
        try capture("chats-move", when: identified("move-to-Laptop"))
        XCTAssertFalse(identified("move-to-Workstation").isEnabled)
        identified("move-to-Laptop").tap()
        try capture("chats-move-ready", when: app.buttons["Move to Laptop"])
        app.buttons["Move to Laptop"].tap()
        try ready(app.buttons["Open the chat"])
        app.buttons["Open the chat"].tap()
        try ready(identified("session-title"))
    }

    /// A new session goes on from an answer: from the menu, the mark under it, or an earlier one held; where it works is asked.
    func testBranch() throws {
        try launch("session", session: "c2", scenario: "branches")
        try capture("branch-answer", when: app.buttons["branch-answer"])
        app.buttons["session-more"].tap()
        try ready(app.buttons["Organize"].firstMatch)
        app.buttons["Organize"].firstMatch.tap()
        try capture("branch-menu", when: item("Branch off"))
        item("Branch off").tap()
        try capture("branch-where", when: app.buttons["branch-worktree"])
        app.buttons["branch-worktree"].tap()
        try ready(item("Move the settings page to the new form (branch)"))
        // In the list it stands under the session it goes on from.
        identified("sidebar-open").tap()
        try capture("branch-made", when: identified("list-row"))
        try launch("session", session: "c2", scenario: "branches")
        let earlier = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Starting with profile'")).firstMatch
        try ready(earlier)
        earlier.press(forDuration: 1)
        try capture("branch-held", when: app.buttons["Go on from here in a new session"].firstMatch)
        try launch("session", session: "c4", scenario: "branches")
        app.buttons["session-more"].tap()
        try ready(app.buttons["Organize"].firstMatch)
        app.buttons["Organize"].firstMatch.tap()
        try ready(item("Branch off"))
        item("Branch off").tap()
        try capture("branch-refused", when: app.descendants(matching: .any)["branch-refused"].firstMatch)
    }

    /// A side chat is begun: the first one from the menu, one beside earlier ones, and one about an answer that is held.
    func testSideAsk() throws {
        try launch("session", session: "c2", scenario: "branches")
        app.buttons["session-more"].tap()
        try ready(app.buttons["More"].firstMatch)
        app.buttons["More"].firstMatch.tap()
        try capture("side-ask-menu", when: item("Side chats"))
        item("Side chats").tap()
        try capture("side-ask-first", when: identified("side-ask-field"))
        app.buttons["Done"].firstMatch.tap()
        let answer = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Starting with profile'")).firstMatch
        try ready(answer)
        answer.press(forDuration: 1)
        try capture("side-ask-held", when: app.buttons["Ask about this in a side chat"].firstMatch)
        app.buttons["Ask about this in a side chat"].firstMatch.tap()
        try ready(identified("side-ask-about"))
        identified("side-ask-field").tap()
        identified("side-ask-field").typeText("Why that one first?")
        try capture("side-ask-about", when: app.buttons["side-ask-send"])
        app.buttons["side-ask-send"].tap()
        try capture("side-ask-begun", when: identified("side-chats-back"))
        try launch("session", session: "c1", scenario: "sideChats")
        app.buttons["session-more"].tap()
        try ready(app.buttons["More"].firstMatch)
        app.buttons["More"].firstMatch.tap()
        try ready(item("Side chats"))
        item("Side chats").tap()
        try capture("side-ask-list", when: identified("side-ask-field"))
    }

    /// A session is put under another one from its menu, and stands there in the list.
    func testNest() throws {
        try launch("session", session: "c3", scenario: "nested")
        app.buttons["session-more"].tap()
        try capture("nest-menu", when: item("Organize"))
        // Every entry stands in the menu whole, over the message box.
        for name in ["New session", "Folders", "Options", "More"] { XCTAssertTrue(app.buttons[name].firstMatch.isHittable, name) }
        XCTAssertLessThanOrEqual(app.buttons["Options"].firstMatch.frame.maxY, identified("chrome-composer").frame.minY)
        XCTAssertLessThanOrEqual(app.buttons["More"].firstMatch.frame.maxY, identified("chrome-composer").frame.minY)
        item("Organize").tap()
        try capture("nest-organize", when: item("Move to top level"))
        item("Nest under").tap()
        try capture("nest-under", when: identified("nest-under-c1"))
        XCTAssertTrue(identified("nest-under-c2").isSelected)
        // Not itself, and not the one that stands under it.
        XCTAssertFalse(identified("nest-under-c3").exists)
        XCTAssertFalse(identified("nest-under-c4").exists)
        identified("nest-under-c1").tap()
        try ready(identified("sidebar-open"))
        identified("sidebar-open").tap()
        try capture("nest-put", when: identified("list-row"))
    }

    /// The menu with every entry there is, the way back and forward too: all of it stands over the message box, and so does what its rows open.
    func testFullMenu() throws { try fullMenu([]) }
    func testFullMenuDark() throws { try fullMenu(["-dark"]) }
    private func fullMenu(_ look: [String]) throws {
        app.launchArguments = ["-screen", "session", "-scenario", "branches", "-open", "c1", "-everyPlace", "-stillMotion"] + look
        app.launch()
        try ready(identified("session-title"))
        identified("sidebar-open").tap()
        let other = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'list-row' AND label BEGINSWITH 'Move the settings page'")).firstMatch
        try ready(other)
        other.tap()
        // A page opened and left stays the way forward.
        app.buttons["session-more"].tap()
        try ready(app.buttons["Files"].firstMatch)
        app.buttons["Files"].firstMatch.tap()
        try ready(app.buttons["Done"].firstMatch)
        app.buttons["Done"].firstMatch.tap()
        func stands(_ names: [String]) {
            let menu = identified("session-menu"), foot = identified("chrome-composer").frame.minY
            for name in names {
                let entry = menu.buttons[name].firstMatch
                XCTAssertTrue(entry.exists && entry.isHittable, name)
                XCTAssertLessThanOrEqual(entry.frame.maxY, foot, name)
            }
            XCTAssertEqual(Set(menu.buttons.allElementsBoundByIndex.map(\.label)), Set(names))
            // A green run keeps nothing but its log: the picture is in it.
            AuditRunner.printScreen("code-menu-\(names[0])-\(look.isEmpty ? "light" : "dark")", header: nil)
        }
        XCTAssertTrue(app.buttons["session-more"].wait(for: \.isHittable, toEqual: true, timeout: 10))
        app.buttons["session-more"].tap()
        try capture("full-menu", when: item("Organize"))
        stands(["New session", "Back", "Forward", "Pin", "Rename", "Organize", "Archive", "Delete", "Changes", "Files", "Folders", "Options", "More"])
        item("Organize").tap()
        try capture("full-menu-organize", when: item("Nest under"))
        stands(["Organize", "Move", "Move to project", "Branch off", "Nest under", "Copy session ID", "Copy branch", "Export session"])
        identified("session-menu-back").tap()
        try ready(identified("session-menu").buttons["More"].firstMatch)
        identified("session-menu").buttons["More"].firstMatch.tap()
        try capture("full-menu-more", when: item("Session controls"))
        stands(["More", "Side chats", "Session tabs", "Screen", "Overview", "Go to message", "Voice conversation", "Device preview", "Background tasks", "Panels", "Terminal", "Browser", "Session controls"])
    }

    /// With the largest letters the menu's entries don't all fit: it scrolls to the last one.
    func testMenuLargest() throws {
        app.launchArguments = ["-screen", "session", "-scenario", "nested", "-open", "c3", "-stillMotion",
                               "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        try ready(app.buttons["session-more"])
        app.buttons["session-more"].tap()
        try capture("nest-menu-largest", when: app.buttons["Pin"].firstMatch)
        app.buttons["Organize"].firstMatch.tap()
        try ready(app.buttons["Nest under"].firstMatch)
        app.buttons["Nest under"].firstMatch.tap()
        try capture("nest-under-largest", when: identified("nest-under-c1"))
        app.buttons["Done"].firstMatch.tap()
        try ready(app.buttons["session-more"])
        app.buttons["session-more"].tap()
        try ready(app.buttons["Options"].firstMatch)
        app.buttons["Options"].firstMatch.tap()
        try ready(identified("session-awake"))
    }

    /// The folders a chat works in beside its own.
    func testFolders() throws {
        try launch("session", session: "chat1b", scenario: "chatVersions")
        app.buttons["session-more"].tap()
        try ready(item("Folders"))
        item("Folders").tap()
        try ready(app.buttons["Add website"])
        app.buttons["Add website"].tap()
        try capture("chats-folders", when: app.buttons["Remove website"])
        app.buttons["Remove website"].tap()
        try ready(app.buttons["Add website"])
    }

    /// Where a new one begins: in a chat, where the person was last, or in a folder.
    func testChatChoice() throws {
        app.launchArguments = ["-screen", "home", "-scenario", "chats", "-stillMotion"]
        app.launch()
        let place = app.buttons["start-in"]
        try ready(place)
        place.tap()
        try capture("chats-choose", when: identified("start-chat"))
        app.buttons["home/Studio/website"].firstMatch.tap()
        try ready(app.buttons["Folder, home/Studio/website"])
        XCTAssertFalse(place.exists)
    }

    func testChanges() throws {
        try launch("session")
        app.buttons["session-more"].tap()
        item("Changes").tap()
        let file = identified("changed-file")
        try ready(file)
        XCTAssertEqual(file.label, "Sources/Retry.swift")
        file.tap()
        try capture("layout-changes", when: item("+ let delay = 4"))
        XCTAssertTrue(item("− let delay = 2").exists)
    }

    func testFiles() throws {
        try launch("session")
        app.buttons["session-more"].tap()
        item("Files").tap()
        try ready(item("Sources"))
        item("Sources").tap()
        try capture("layout-files", when: item("Retry.swift"))
        item("Retry.swift").tap()
        try ready(app.navigationBars.matching(NSPredicate(format: "identifier BEGINSWITH %@", "Retry.swift")).firstMatch)
    }

    func testOptions() throws {
        try launch("session")
        app.buttons["session-more"].tap()
        item("Options").tap()
        try capture("layout-options", when: identified("session-awake"))
        XCTAssertTrue(identified("connector-calendar").exists)
    }

    /// The Usage page: the plans running now, the last known one, the one never read; then all time by bot, with what a bot did by itself.
    /// (A row for each language and one for the largest letters: together they took four and a half minutes at best, and on a slow Mac more than the
    /// eight a test may go on for.)
    func testUsage() throws {
        try usagePictures { name, element in try self.capture(name, when: element) }
    }
    func testUsageJapanese() throws {
        try usagePictures(japanese: true) { name, element in try self.capture(name, when: element) }
    }
    func testUsageLargest() throws {
        try launch("sessions", scenario: "work")
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        try openUsage(app)
        let never = identified("usage-plan-unread-antigravity")
        for _ in 0..<6 where !(never.exists && never.isHittable) { app.swipeUp() }
        try capture("usage-largest", when: never)
        // Up to where the bars, and then a line with its share, stand whole on the screen: at these letters their tops come long before.
        func whole(_ part: XCUIElement) -> Bool { part.exists && part.isHittable && part.frame.maxY < app.frame.maxY - 40 }
        let chart = identified("usage-chart"), line = identified("usage-line")
        for _ in 0..<8 where !whole(chart) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(whole(chart))
        try capture("usage-chart-largest", when: chart)
        for _ in 0..<8 where !whole(line) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(whole(line))
        try capture("usage-shares-largest", when: line)
    }

    func testProjects() throws {
        try launch("sessions")
        try capture("layout-projects", when: app.buttons["New session in moss"])
        app.buttons["sessions-more"].tap()
        try capture("layout-list-menu", when: app.buttons["View"].firstMatch)
    }

    /// The list's menu with three environments, as an ordinary iPhone shows it when it opens.
    func testListMenu() throws {
        try launch("sessions", scenario: "threeHosts")
        app.buttons["sessions-more"].tap()
        try capture("list-menu", when: item("New session"))
    }

    /// A routine's name that is longer than its field, once one writes elsewhere in the form: its beginning shows.
    func testRoutineName() throws {
        try routineForm()
        let name = app.textFields["code-routine-name"].firstMatch, long = "Look over the open changes and write what still waits"
        try ready(name)
        name.tap()
        name.typeText(long)
        XCTAssertEqual(name.value as? String, long)
        identified("code-routine-instructions").tap()
        XCTAssertEqual(name.value as? String, long)
        try capture("routine-name", when: name)
    }

    /// And its working folder: the path's end shows.
    func testRoutineFolder() throws {
        try routineForm()
        let folder = app.textFields["code-routine-folder"].firstMatch, path = "/Users/me/Projects/moss/apps/ios/Packages/MossPhoneKit"
        try ready(app.textFields["code-routine-name"].firstMatch)
        for _ in 0..<5 where !(folder.exists && folder.isHittable) { app.swipeUp(velocity: .slow) }
        // The last used folder stands in it already.
        folder.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        let had = (folder.value as? String) ?? ""
        folder.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: had.count) + path)
        XCTAssertEqual(folder.value as? String, path)
        folder.typeText("\n")
        XCTAssertEqual(folder.value as? String, path)
        try capture("routine-folder", when: folder)
    }

    /// A new routine's form, by the list's search: each opening of a system menu would cost the test tool a minute.
    private func routineForm() throws {
        app.launchArguments = ["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace", "-stillMotion", "-searchOpen"]
        app.launch()
        let search = app.searchFields.firstMatch
        try ready(search)
        if !app.keyboards.firstMatch.waitForExistence(timeout: 5) { search.tap() }
        search.typeText(">Routines")
        let place = app.buttons["Routines"].firstMatch
        try ready(place)
        place.tap()
        let new = app.buttons["New routine"].firstMatch
        try ready(new)
        new.tap()
    }

    /// What stands behind its rows, a test each: on iOS 27 each opening of a system menu costs the test tool a minute.
    func testListMenuView() throws { try listMenu("view", ["View"], last: "Archived") }
    func testListMenuMore() throws { try listMenu("more", ["More"], last: "Account") }
    func testListMenuAccount() throws { try listMenu("account", ["More", "Account"], last: "Phone apps") }
    private func listMenu(_ name: String, _ path: [String], last: String) throws {
        try launch("sessions", scenario: "threeHosts")
        app.buttons["sessions-more"].tap()
        for step in path { try pressStill(app.buttons[step].firstMatch) }
        // A button alone is asked for: a look through everything on the page, with two menus over it, took longer than a busy Mac gives it.
        try capture("list-menu-" + name, when: app.buttons[last].firstMatch)
    }
    /// Presses an entry once its menu has come to rest: where it stands is read until it stays the same.
    private func pressStill(_ entry: XCUIElement) throws {
        try ready(entry)
        var at = entry.frame
        for _ in 0..<20 {
            Thread.sleep(forTimeInterval: 0.4)
            let now = entry.frame
            if now == at, !now.isEmpty { break }
            at = now
        }
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.midX, dy: at.midY)).tap()
    }

    func testListMenuLargest() throws {
        app.launchArguments = ["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace", "-stillMotion",
                               "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        try ready(app.buttons["sessions-more"])
        try ready(identified("list-row"))
        app.buttons["sessions-more"].tap()
        try capture("list-menu-largest", when: item("New session"))
    }

    func testEffort() throws {
        try launch("session")
        try focus()
        app.buttons["composer-model"].tap()
        try capture("layout-effort", when: identified("composer-effort-slider"))
        identified("composer-effort-title").tap()
        try ready(identified("composer-model-sheet"))
        try capture("layout-advanced", when: identified("composer-sheet-speed"))
    }

    func testPlus() throws {
        try launch("session")
        try focus()
        app.buttons["Add to message"].tap()
        try capture("layout-plus", when: item("Photos"))
    }

    func testCompactPicker() throws {
        try launch("session", session: "c3", scenario: "quiet")
        app.buttons["Add to message"].tap()
        try capture("composer-picker", when: item("Photos"))
    }

    func testExpandedPicker() throws {
        try launch("session", session: "c2", scenario: "composerControls")
        try focus()
        app.buttons["Add to message"].tap()
        try capture("composer-plus", when: item("Photos"))
    }

    /// The model menu with the models of today: each family's current ones, and the older ones under Other models.
    func testModelMenu() throws {
        try launch("session", session: "c2", scenario: "newModels")
        try focus()
        app.buttons["composer-model"].tap()
        try ready(identified("composer-effort-title"))
        identified("composer-effort-title").tap()
        try ready(identified("composer-model-sheet"))
        identified("composer-sheet-model").tap()
        try capture("model-menu", when: item("Claude Sonnet 5.6"))
        item("Other models").tap()
        try capture("model-menu-other", when: item("Claude Sonnet 5.5"))
    }
}

extension XCTestCase {
    /// The page by the ring in the list's bar, in the language the app was started in.
    @MainActor func openUsage(_ app: XCUIApplication, japanese: Bool = false) throws {
        let ring = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", japanese ? "プランの使用状況" : "Plan usage")).firstMatch
        XCTAssertTrue(ring.wait(for: \.isHittable, toEqual: true, timeout: 40))
        XCTAssertGreaterThanOrEqual(min(ring.frame.width, ring.frame.height), 44)
        ring.tap()
        XCTAssertTrue(app.navigationBars[japanese ? "使用状況" : "Usage"].firstMatch.waitForExistence(timeout: 10))
    }

    /// As it opens, then all time by bot.
    @MainActor func usagePictures(japanese: Bool = false, dark: Bool = false, shot: (String, XCUIElement) throws -> Void) throws {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-scenario", "work", "-stillMotion", "-moss.phone.language", japanese ? "ja" : "en"] + (dark ? ["-dark"] : [])
        app.launch()
        try openUsage(app, japanese: japanese)
        let after = japanese ? "-ja" : ""
        try shot("usage" + after, app.descendants(matching: .any).matching(identifier: "usage-plan-unread-antigravity").firstMatch)
        func choose(_ row: String, _ name: String) {
            let field = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", row)).firstMatch
            // Up the list only as far as it takes: a pull at its top would close the sheet.
            for _ in 0..<6 where !(field.exists && field.isHittable) { app.swipeDown(velocity: .slow) }
            field.tap()
            let choice = app.buttons[name].firstMatch
            XCTAssertTrue(choice.wait(for: \.isHittable, toEqual: true, timeout: 10), name)
            choice.tap()
        }
        // An earlier day tapped.
        let chart = app.descendants(matching: .any).matching(identifier: "usage-chart").firstMatch, sum = app.descendants(matching: .any).matching(identifier: "usage-sum").firstMatch
        for _ in 0..<4 where !(sum.exists && sum.isHittable) { app.swipeUp(velocity: .slow) }
        let day = app.descendants(matching: .any).matching(identifier: "usage-day-chosen").firstMatch, latest = day.label
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.56, dy: 0.5)).tap()
        XCTAssertNotEqual(day.label, latest)
        try shot("usage-chart" + after, sum)
        choose(japanese ? "表示" : "Show", japanese ? "トークン" : "Tokens")
        choose(japanese ? "グループ化" : "Group by", japanese ? "ボット" : "Bot")
        choose(japanese ? "期間" : "Period", japanese ? "全期間" : "All time")
        let own = app.descendants(matching: .any).matching(identifier: "usage-own").firstMatch
        for _ in 0..<4 where !(own.exists && own.isHittable) { app.swipeUp() }
        try shot("usage-bots" + after, own)
    }
}
