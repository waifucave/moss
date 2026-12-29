import CryptoKit
import UIKit
import XCTest

/// What MOSS Code's panels do on the phone as on the desktop: the terminal key by key, a file changed and saved. Pictures of each go into the log (`code-phone-rest-…`) or,
/// on an iPad, into the runner's folder (`code-ipad-rest-…`).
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
        let line = app.buttons[panel].firstMatch
        XCTAssertTrue(line.wait(for: \.isHittable, toEqual: true, timeout: 10), panel)
        line.tap()
    }
    private func shows(_ words: String, _ why: String) {
        let screen = app.staticTexts["terminal-screen"].firstMatch
        let there = NSPredicate { _, _ in screen.exists && screen.label.contains(words) }
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: there, evaluatedWith: nil)], timeout: 10), .completed, "\(why): \(screen.exists ? screen.label : "no screen")")
    }

    /// The keys on the screen: letters, an interactive program with the arrows, Escape, and Control held for one letter.
    func testTerminalKeyByKey() throws {
        for (look, more) in [("light", []), ("dark", ["-dark"]), ("largest", largest)] {
            open("Terminal", more)
            app.buttons["New terminal"].firstMatch.tap()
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
            guard look == "light" else { continue }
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
    }

    /// An attached keyboard's own keys reach the program, not the sheet or the page's focus.
    func testTerminalWithAttachedKeys() throws {
        open("Terminal")
        app.buttons["New terminal"].firstMatch.tap()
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

    /// A file is opened, changed and saved; one that changed meanwhile is asked about, and unsaved words are before they go.
    func testAFileIsChangedAndSaved() throws {
        for (look, more) in [("light", []), ("dark", ["-dark"]), ("largest", largest)] {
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
    }
}
