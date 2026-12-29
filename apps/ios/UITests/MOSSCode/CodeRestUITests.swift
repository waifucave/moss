import CryptoKit
import UIKit
import XCTest

/// What MOSS Code's panels do on the phone as on the desktop: the terminal key by key, a file changed and saved, a place on a page pointed at, the page as a phone's, a routine set up. Pictures of each go into the log (`code-phone-rest-…`) or,
/// on an iPad, into the runner's folder (`code-ipad-rest-…`). A test for each look: opening a system menu costs the test tool up to a minute on iOS 27.
@MainActor
final class CodeRestUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]

    override func setUp() { continueAfterFailure = false }

    private func shot(_ part: String) throws {
        Thread.sleep(forTimeInterval: 0.6)
        let data = XCUIScreen.main.screenshot().pngRepresentation
        if pad {
            try data.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("code-ipad-rest-\(part).png"), options: .atomic)
            return
        }
        let file = "code-phone-rest-\(part).png"
        print("IW @@BEGIN test \(file) \(data.count) \(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())")
        var rest = Substring(data.base64EncodedString())
        while !rest.isEmpty { print("IW @@D \(rest.prefix(280))"); rest = rest.dropFirst(280) }
        print("IW @@END \(file)")
    }

    /// A panel of the sample session `c3`, by its line in the session's menu.
    private func open(_ panel: String, _ more: [String] = []) {
        app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "work", "-stillMotion", "-moss.phone.language", "en"] + more
        app.launch()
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
    private func newTerminal() {
        let new = app.buttons["New terminal"].firstMatch
        XCTAssertTrue(new.wait(for: \.isHittable, toEqual: true, timeout: 10))
        // The sheet is still on its way up.
        Thread.sleep(forTimeInterval: 0.8)
        new.tap()
        XCTAssertTrue(app.staticTexts["terminal-screen"].firstMatch.waitForExistence(timeout: 10), "the terminal is open")
    }
    private func shows(_ words: String, _ why: String) {
        let screen = app.staticTexts["terminal-screen"].firstMatch
        let there = NSPredicate { _, _ in screen.exists && screen.label.contains(words) }
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: there, evaluatedWith: nil)], timeout: 10), .completed, "\(why): \(screen.exists ? screen.label : "no screen")")
    }

    /// The keys on the screen: letters, an interactive program with the arrows, Escape, and Control held for one letter.
    func testTerminalKeyByKey() throws { try terminalKeyByKey("light", []) }
    func testTerminalKeyByKeyDark() throws { try terminalKeyByKey("dark", ["-dark"]) }
    func testTerminalKeyByKeyLargestText() throws { try terminalKeyByKey("largest", largest) }
    private func terminalKeyByKey(_ look: String, _ more: [String]) throws {
        open("Terminal", more)
        newTerminal()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20), "a new terminal takes the keys at once")
        for letter in ["p", "i", "c", "k"] { app.keys[letter].firstMatch.tap() }
        shows("$ pick", "each letter comes as it is typed")
        try shot("terminal-shell-\(look)")
        app.keyboards.buttons["Return"].firstMatch.tap()
        shows(" > Apples", "the program has the whole screen")
        app.buttons["Down"].firstMatch.tap()
        app.buttons["Down"].firstMatch.tap()
        shows(" > Coffee", "the arrows move in it")
        try shot("terminal-program-\(look)")
        app.buttons["Esc"].firstMatch.tap()
        shows("Nothing picked", "Escape leaves it")
        guard look == "light" else { return }
        app.keys["x"].firstMatch.tap()
        let control = app.buttons["Control"].firstMatch
        control.tap()
        XCTAssertTrue(control.isSelected)
        app.keys["c"].firstMatch.tap()
        shows("$ x^C", "Control goes with the next letter")
        XCTAssertFalse(control.isSelected)
        app.buttons["Hide keyboard"].firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Send"].firstMatch.waitForExistence(timeout: 10), "a whole line can be written too")
        try shot("terminal-line-\(look)")
    }

    /// An attached keyboard's own keys reach the program, not the sheet or the page's focus.
    func testTerminalWithAttachedKeys() throws {
        // The message box under the sheet takes its cursor by itself while keys are attached: never from the terminal.
        open("Terminal", ["-keyboard", "attached"])
        newTerminal()
        shows("$", "the shell is there")
        Thread.sleep(forTimeInterval: 1)
        for letter in "pick" { app.typeKey(String(letter), modifierFlags: []) }
        app.typeKey(.return, modifierFlags: [])
        shows(" > Apples", "letters and Return")
        app.typeKey(.downArrow, modifierFlags: [])
        shows(" > Bread", "an arrow, once")
        app.typeKey(.escape, modifierFlags: [])
        shows("Nothing picked", "Escape goes to the program")
        XCTAssertTrue(app.staticTexts["terminal-screen"].firstMatch.exists, "and the sheet stays")
        app.typeKey("y", modifierFlags: [])
        app.typeKey("c", modifierFlags: .control)
        shows("$ y^C", "Control with a letter")
        try shot("terminal-attached")
    }

    func testWhatAttachedKeysSend() {
        open("Terminal", ["-keyboard", "attached"])
        newTerminal()
        shows("$", "the shell is there")
        Thread.sleep(forTimeInterval: 1)
        func say(_ step: String) {
            Thread.sleep(forTimeInterval: 1.5)
            let heard = app.descendants(matching: .any)["terminal-heard"].firstMatch, screen = app.staticTexts["terminal-screen"].firstMatch
            print("IW KEYS \(step) | heard: \(heard.exists ? String(describing: heard.value) : "none") | screen: \(screen.exists ? screen.label.debugDescription : "none")")
        }
        app.typeKey("a", modifierFlags: []); say("a")
        app.typeKey(.return, modifierFlags: []); say("return")
        app.typeKey(.enter, modifierFlags: []); say("enter")
        app.typeKey("\r", modifierFlags: []); say("CR")
        app.typeKey("\n", modifierFlags: []); say("LF")
        app.typeKey(.tab, modifierFlags: []); say("tab")
        app.typeKey(.downArrow, modifierFlags: []); say("down")
        app.typeKey("y", modifierFlags: []); say("y")
        app.typeKey("c", modifierFlags: .control); say("control c")
        app.typeKey(.escape, modifierFlags: []); say("escape")
        app.typeText("b\n"); say("text b LF")
    }

    /// A file is opened, changed and saved; one that changed meanwhile is asked about, and unsaved words are before they go.
    func testAFileIsChangedAndSaved() throws { try fileChanged("light", []) }
    func testAFileIsChangedAndSavedDark() throws { try fileChanged("dark", ["-dark"]) }
    func testAFileIsChangedAndSavedLargestText() throws { try fileChanged("largest", largest) }
    private func fileChanged(_ look: String, _ more: [String]) throws {
        open("Files", ["-fileChanges"] + more)
        app.buttons["Sources"].firstMatch.tap()
        let file = app.buttons["Retry.swift"].firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10))
        file.tap()
        let edit = app.buttons["edit-file"].firstMatch
        XCTAssertTrue(edit.wait(for: \.isHittable, toEqual: true, timeout: 10))
        edit.tap()
        let words = app.textViews["file-editor"].firstMatch, save = app.buttons["edit-save"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 10))
        XCTAssertFalse(save.isEnabled, "nothing to save yet")
        words.tap()
        words.typeText(" // it's \"slow\" -- wait")
        XCTAssertTrue((words.value as? String)?.contains("// it's \"slow\" -- wait") == true, "typed as it is, no curly quotes: \(words.value ?? "")")
        XCTAssertTrue(save.isEnabled)
        try shot("file-edit-\(look)")
        // Another version is there by now.
        save.tap()
        let replace = app.buttons["Replace with mine"].firstMatch
        XCTAssertTrue(replace.wait(for: \.isHittable, toEqual: true, timeout: 10))
        try shot("file-changed-\(look)")
        replace.tap()
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: false, timeout: 10), "saved")
        words.typeText("!")
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        app.buttons["edit-close"].firstMatch.tap()
        let drop = app.buttons["Don’t save"].firstMatch
        XCTAssertTrue(drop.wait(for: \.isHittable, toEqual: true, timeout: 10))
        try shot("file-unsaved-\(look)")
        drop.tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 10))
        let shown = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND NOT label CONTAINS %@", "-- wait", "wait!")).firstMatch
        XCTAssertTrue(shown.waitForExistence(timeout: 10), "the page shows what was saved")
    }

    /// A save into another environment's folder that asks first says so, and leads to the card in the session.
    func testASaveThatWaitsLeadsToItsCard() throws {
        open("Files", ["-saveWaits"])
        app.buttons["Sources"].firstMatch.tap()
        let file = app.buttons["Retry.swift"].firstMatch, edit = app.buttons["edit-file"].firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10)); file.tap()
        XCTAssertTrue(edit.wait(for: \.isHittable, toEqual: true, timeout: 10)); edit.tap()
        let words = app.textViews["file-editor"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 10))
        words.tap(); words.typeText("// ")
        app.buttons["edit-save"].firstMatch.tap()
        let show = app.buttons["edit-answer"].firstMatch
        XCTAssertTrue(show.wait(for: \.isHittable, toEqual: true, timeout: 10), "it says that it waits")
        try shot("file-waits")
        show.tap()
        XCTAssertTrue(words.waitForNonExistence(timeout: 10), "the panels over the session leave")
        let allow = app.buttons["Allow once"].firstMatch
        XCTAssertTrue(allow.wait(for: \.isHittable, toEqual: true, timeout: 10), "the card is there")
        try shot("file-card")
        allow.tap()
        XCTAssertTrue(allow.waitForNonExistence(timeout: 10))
    }

    /// A sample page the session opened, watched.
    private func watchPage(_ more: [String]) {
        open("Browser", more)
        let address = app.textFields["browser-address"].firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        address.tap(); address.typeText("https://example.com/reports/q3")
        app.buttons["Open in session"].firstMatch.tap()
        XCTAssertTrue(app.buttons["tab-point"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 20))
    }

    /// A part of the page, or an area of it, goes into the message.
    func testAPlaceOnAPageGoesIntoTheMessage() throws { try placeOnAPage("light", []) }
    func testAPlaceOnAPageGoesIntoTheMessageDark() throws { try placeOnAPage("dark", ["-dark"]) }
    func testAPlaceOnAPageGoesIntoTheMessageLargestText() throws { try placeOnAPage("largest", largest) }
    private func placeOnAPage(_ look: String, _ more: [String]) throws {
        watchPage(more)
        app.buttons["tab-point"].firstMatch.tap()
        let page = app.descendants(matching: .any)["page-pointer"].firstMatch, name = app.staticTexts["page-chosen-name"].firstMatch
        XCTAssertTrue(app.buttons["point-stop"].firstMatch.waitForExistence(timeout: 10), "the page is read")
        XCTAssertTrue(page.waitForExistence(timeout: 10), "its picture can be pointed in")
        XCTAssertTrue(app.buttons["Button “Download”"].firstMatch.exists, "each part can be reached without a finger on the picture")
        XCTAssertFalse(app.buttons["point-add"].firstMatch.isEnabled, "nothing is chosen yet")
        func at(_ x: Double, _ y: Double) -> XCUICoordinate { page.coordinate(withNormalizedOffset: CGVector(dx: x / 640, dy: y / 400)) }
        at(400, 180).press(forDuration: 0.1, thenDragTo: at(600, 300))
        XCTAssertTrue(name.wait(for: \.label, toEqual: "Marked area", timeout: 10), name.label)
        if look == "light" { try shot("page-area-\(look)") }
        at(120, 262).tap()
        XCTAssertTrue(name.wait(for: \.label, toEqual: "Button “Download”", timeout: 10), name.label)
        try shot("page-part-\(look)")
        let window = app.windows.firstMatch.frame, add = app.buttons["point-add"].firstMatch.frame
        XCTAssertTrue(window.contains(add) && window.contains(page.frame), "the page and its buttons stand inside the screen: \(add) \(page.frame)")
        app.buttons["point-add"].firstMatch.tap()
        XCTAssertTrue(page.waitForNonExistence(timeout: 10))
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'What the page says'")).firstMatch
        XCTAssertTrue(file.wait(for: \.isHittable, toEqual: true, timeout: 10), "back at the message, with what was chosen in it")
        try shot("page-message-\(look)")
    }

    /// The page as a phone's, turned, at a size of the person's, and as it was.
    func testAPageIsShownAsAPhones() throws { try pageAsAPhones("light", []) }
    func testAPageIsShownAsAPhonesDark() throws { try pageAsAPhones("dark", ["-dark"]) }
    func testAPageIsShownAsAPhonesLargestText() throws { try pageAsAPhones("largest", largest) }
    private func pageAsAPhones(_ look: String, _ more: [String]) throws {
        watchPage(more)
        let device = app.buttons["page-device"].firstMatch
        func says(_ size: String) {
            let there = expectation(for: NSPredicate(format: "value == %@", size), evaluatedWith: device)
            XCTAssertEqual(XCTWaiter.wait(for: [there], timeout: 10), .completed, "\(device.value ?? "")")
        }
        func press(_ row: String) {
            device.tap()
            let there = app.buttons[row].firstMatch
            XCTAssertTrue(there.wait(for: \.isHittable, toEqual: true, timeout: 10), row)
            if row == "Rotate" { try? shot("page-devices-\(look)") }
            there.tap()
        }
        press("Phone"); says("390 × 844")
        try shot("page-phone-\(look)")
        guard look == "light" else { return }
        press("Rotate"); says("844 × 390")
        press("Size")
        let width = app.textFields["Width"].firstMatch
        XCTAssertTrue(width.waitForExistence(timeout: 10))
        try shot("page-size-\(look)")
        width.tap(); width.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4) + "412")
        app.buttons["Apply"].firstMatch.tap(); says("412 × 390")
        press("Fit"); says("Fit")
    }

    /// A routine is set up with pickers: when it runs, its folder, and the agent with its model.
    func testARoutineIsSetUp() throws { try routine("light", []) }
    func testARoutineIsSetUpDark() throws { try routine("dark", ["-dark"]) }
    func testARoutineIsSetUpLargestText() throws { try routine("largest", largest) }
    private func routine(_ look: String, _ more: [String]) throws {
        app.launchArguments = ["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace", "-stillMotion", "-searchOpen", "-moss.phone.language", "en"] + more
        app.launch()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.wait(for: \.isHittable, toEqual: true, timeout: 40))
        if !app.keyboards.firstMatch.waitForExistence(timeout: 5) { search.tap() }
        search.typeText(">Routines")
        let place = app.buttons["Routines"].firstMatch
        XCTAssertTrue(place.wait(for: \.isHittable, toEqual: true, timeout: 10)); place.tap()
        let new = app.buttons["New routine"].firstMatch
        XCTAssertTrue(new.wait(for: \.isHittable, toEqual: true, timeout: 10)); new.tap()
        let name = app.textFields["code-routine-name"].firstMatch
        XCTAssertTrue(name.wait(for: \.isHittable, toEqual: true, timeout: 10))
        name.tap(); name.typeText("Morning look")
        let told = app.descendants(matching: .any)["code-routine-instructions"].firstMatch
        told.tap(); told.typeText("Look over the open changes")
        func reach(_ part: XCUIElement) { for _ in 0..<12 where !(part.exists && part.isHittable) { app.swipeUp(velocity: .slow) } }
        let every = app.descendants(matching: .any)["code-routine-every"].firstMatch
        reach(every)
        every.tap()
        let week = app.buttons["Every week"].firstMatch
        XCTAssertTrue(week.wait(for: \.isHittable, toEqual: true, timeout: 10)); week.tap()
        let day = app.descendants(matching: .any)["code-routine-day"].firstMatch
        // The form makes a row when it comes near the screen: at the largest text this one may stand under it.
        reach(day)
        XCTAssertTrue(day.waitForExistence(timeout: 10), "a week has its day")
        try shot("routine-when-\(look)")
        let agent = app.descendants(matching: .any)["code-routine-agent"].firstMatch
        reach(agent)
        try shot("routine-agent-\(look)")
        let save = app.buttons["code-routine-save"].firstMatch
        XCTAssertTrue(save.isEnabled, "the folder and the agent are chosen already")
        save.tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Morning look'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "it is in the list")
        XCTAssertTrue(row.label.contains("Mon"), row.label)
    }
}
