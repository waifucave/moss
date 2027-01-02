import CryptoKit
import XCTest

/// What a person types in MOSS and saves, in fields no other test writes in, with the ordinary mishaps: nothing typed, the app left and
/// taken up again, the phone turned. All on the sample data.
@MainActor
final class TypedPlacesUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"
    private let empty = "Paste it first, up to 8,192 characters."

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = extra + ["-stillMotion"]
        app.launch()
        return app
    }
    /// The screen, small, in the workflow's log (`IW @@BEGIN`, `IW @@D`, `IW @@END`).
    private func picture(_ name: String) {
        let shot = XCUIScreen.main.screenshot(), width: CGFloat = 482, image = shot.image
        guard image.size.width > 0 else { return }
        let size = CGSize(width: width, height: (image.size.height * width / image.size.width).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.6) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let file = "moss-typed-\(name).jpg"
        print("IW @@BEGIN test \(file) \(data.count) \(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())")
        var rest = Substring(data.base64EncodedString())
        while !rest.isEmpty { print("IW @@D \(rest.prefix(300))"); rest = rest.dropFirst(300) }
        print("IW @@END \(file)")
    }
    /// The sheet is pulled by its title bar to the foot of the screen; one of two heights may stop at the lower one first.
    private func swipeAway(_ app: XCUIApplication, _ title: String, while there: XCUIElement) {
        for _ in 0..<3 where there.exists {
            let bar = app.navigationBars[title]
            if bar.exists {
                bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
                    .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.99)), withVelocity: .fast, thenHoldForDuration: 0)
            }
            _ = there.waitForNonExistence(timeout: 3)
        }
    }
    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    private func leaveAndReturn(_ app: XCUIApplication) {
        XCUIDevice.shared.press(.home)
        _ = app.wait(for: .runningBackground, timeout: 10)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
    }

    func testSaveWithNoKeyTypedSaysSoAndATypedOneIsTaken() {
        let app = launch(["-screen", "settings", "-scenario", "quiet"])
        HostSettingsChecks.open(app, "settings-tab-keys", "Keys and sign-ins")
        HostSettingsChecks.open(app, "settings-add-provider", "Add a provider")
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'settings-provider-moss/model-groq'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let save = element(app, "settings-key-save")
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        save.tap()
        XCTAssertTrue(app.staticTexts[empty].waitForExistence(timeout: 5), "an empty Save says why nothing happened")
        picture("key-empty-save")
        let field = app.secureTextFields["private-entry-field"]
        field.tap(); field.typeText("made-up-key")
        save.tap()
        XCTAssertTrue(app.navigationBars["Keys and sign-ins"].waitForExistence(timeout: 10), "a taken key closes its page")
        XCTAssertEqual(app.state, .runningForeground)
        // Looked at again: the others are still asked for, and this one no more.
        HostSettingsChecks.open(app, "settings-add-provider", "Add a provider")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'settings-provider-moss/model-xai'")).firstMatch.waitForExistence(timeout: 20))
        XCTAssertFalse(row.exists, "and the provider has its key")
    }

    func testASecretKeepsWhatWasTypedWhenTheAppIsLeftAndTheSecretItselfIsAskedFor() {
        let app = launch(["-screen", "settings", "-scenario", "quiet"])
        HostSettingsChecks.open(app, "settings-tab-keys", "Keys and sign-ins")
        HostSettingsChecks.open(app, "settings-add-secret", "Add a secret")
        let name = app.textFields["settings-secret-name"], purpose = app.textFields["settings-secret-purpose"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap(); name.typeText("train")
        purpose.tap(); purpose.typeText("Book the 9:40 🚆 予約")
        XCUIDevice.shared.orientation = .landscapeLeft
        addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
        leaveAndReturn(app)
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        XCTAssertEqual(name.value as? String, "train")
        XCTAssertEqual(purpose.value as? String, "Book the 9:40 🚆 予約")
        let save = element(app, "settings-secret-save")
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        save.tap()
        XCTAssertTrue(app.staticTexts[empty].waitForExistence(timeout: 5), "an empty Save says why nothing happened")
        let field = app.secureTextFields["private-entry-field"]
        field.tap(); field.typeText("made-up-value")
        save.tap()
        XCTAssertTrue(element(app, "settings-secret-train").waitForExistence(timeout: 10), "it is listed")
        XCTAssertEqual(app.state, .runningForeground)
    }

    /// A reply's number field takes a decimal point and keeps it.
    func testANumberWithADecimalPointStaysAsTyped() {
        let app = launch(["-screen", "conversation", "-scenario", "visualReply", "-scrollTo", "v4"])
        let bill = app.textFields.matching(NSPredicate(format: "label == %@", "Bill")).firstMatch
        XCTAssertTrue(bill.waitForExistence(timeout: 30))
        bill.tap()
        bill.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6))
        // One key at a time, as a finger does: the field is drawn again between them.
        for key in ["1", "0", "0", ".", "0", "5"] { bill.typeText(key) }
        XCTAssertEqual(bill.value as? String, "100.05")
    }

    func testTheBotsNameTakesJapaneseAndEmojiAndAnEmptiedOneIsRefusedInWords() {
        let app = launch(["-screen", "conversation", "-scenario", "quiet", "-open", "alpha"])
        let face = element(app, "bot-top-name")
        XCTAssertTrue(face.waitForExistence(timeout: 40))
        XCTAssertTrue(app.scrollViews["conversation-transcript"].firstMatch.waitForExistence(timeout: 15))
        face.tap()
        XCTAssertTrue(app.navigationBars["Customize"].waitForExistence(timeout: 10))
        let name = app.textFields["look-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        // The page comes up in steps: tapped while it still moves, or before it may be written in, the field takes no keyboard.
        var last = CGRect.zero
        for _ in 0..<25 { if name.isEnabled && name.frame == last { break }; last = name.frame; Thread.sleep(forTimeInterval: 0.4) }
        XCTAssertTrue(name.isEnabled)
        func retype(_ words: String) {
            name.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 15))
            name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: (name.value as? String ?? "").utf16.count) + words)
        }
        // The title bar's Done: the keyboard has a key of that name too, which only takes the name.
        let done = app.navigationBars["Customize"].buttons["Done"]
        retype("")
        done.tap()
        XCTAssertTrue(app.staticTexts["Use 1 to 80 characters."].waitForExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars["Customize"].exists, "the page stays for another name")
        retype("さくら 🌸")
        leaveAndReturn(app)
        XCTAssertEqual(name.value as? String, "さくら 🌸", "what is typed is there after the app was left")
        done.tap()
        XCTAssertTrue(app.navigationBars["Customize"].waitForNonExistence(timeout: 15), "said on the page: \(element(app, "look-error").exists ? element(app, "look-error").label : "nothing")")
        XCTAssertEqual(element(app, "bot-top-name").label, "さくら 🌸")
    }

    /// A long address in Settings stands there whole, on lines of its own; Return saves it and is no letter of it.
    func testALongAddressIsReadWholeAndReturnSavesIt() { for look in ["light", "dark"] { longAddress(look) } }
    func testALongAddressIsReadWholeAndReturnSavesItLargest() { longAddress("largest") }
    private func longAddress(_ look: String) {
        let app = launch(["-screen", "settings", "-settingsTab", "opensky"] + (look == "dark" ? ["-dark"] : [])
            + (look == "largest" ? ["-UIPreferredContentSizeCategoryName", AuditRunner.largest] : []))
        let field = app.textFields.matching(NSPredicate(format: "label == %@", "Your proxy's address")).firstMatch
        XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 40))
        // Whole on the screen, its last line too: that one is tapped.
        let screen = app.windows.firstMatch.frame
        func stands() -> Bool { field.exists && field.frame.minY > screen.minY + 100 && field.frame.maxY < screen.maxY - 60 && field.isHittable }
        for _ in 0..<15 where !stands() { app.swipeUp(velocity: .slow) }
        if !stands() { picture("address-not-found-\(look)") }
        XCTAssertTrue(stands(), "the address is on the page")
        let before = field.frame.height
        let whole = "socks5://proxy.workshop-in-the-old-harbour.example:1080"
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 15))
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: (field.value as? String ?? "").count) + whole)
        XCTAssertEqual(field.value as? String, whole)
        XCTAssertGreaterThan(field.frame.height, before + 10, "it goes on under itself")
        let keys = app.keyboards.firstMatch.frame
        // The strip of suggestions over the keys, which the keyboard's own frame leaves out.
        let strip: CGFloat = app.keys.firstMatch.frame.minY - keys.minY < 30 ? 44 : 0
        print("IW ADDRESS \(look): field \(field.frame) keyboard \(keys) first key \(app.keys.firstMatch.frame)")
        XCTAssertLessThanOrEqual(field.frame.maxY, keys.minY - strip + 1, "its end, where it is typed, stands over the keys and their suggestions")
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.exists, "not saved yet")
        picture("address-\(look)")
        field.typeText("\n")
        XCTAssertTrue(save.waitForNonExistence(timeout: 10), "Return saved it")
        XCTAssertEqual(field.value as? String, whole)
        picture("address-saved-\(look)")
        app.terminate()
    }

    func testInstructionsNotSavedYetAreAskedAboutAndKept() {
        let app = launch(["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "bot", "-botTab", "instructions"])
        let words = element(app, "bot-instructions")
        XCTAssertTrue(words.waitForExistence(timeout: 40))
        words.tap()
        words.typeText("Water the plants. 水やり 🪴")
        let typed = words.value as? String ?? ""
        leaveAndReturn(app)
        XCTAssertEqual(words.value as? String, typed)
        app.buttons["Done"].firstMatch.tap()
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10), "Done asks about what isn't saved")
        save.tap()
        XCTAssertTrue(words.waitForNonExistence(timeout: 15))
    }

    /// The same line in Japanese, dark, at the largest letters: whole, and the button still to be pressed.
    func testTheEmptySaveLineStandsWholeInJapaneseAtTheLargestLetters() {
        // Opened on "Add a provider": at these letters the search field covers the first page's foot, and takes a press meant for a row under it.
        let app = launch(["-screen", "settings", "-scenario", "quiet", "-settingsTab", "keys|provider", "-dark", "-moss.phone.language", "ja",
                          "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        func go(_ element: XCUIElement) {
            // (A row further down isn't drawn until it is scrolled to.)
            _ = element.waitForExistence(timeout: 10)
            for _ in 0..<14 where !(element.exists && element.isHittable) { app.swipeUp() }
            XCTAssertTrue(element.waitForExistence(timeout: 10))
            element.tap()
        }
        go(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'settings-provider-moss/model-groq'")).firstMatch)
        let save = element(app, "settings-key-save")
        go(save)
        let line = app.staticTexts["先に8,192文字以内で貼り付けてください。"]
        XCTAssertTrue(line.waitForExistence(timeout: 5))
        for _ in 0..<4 where !line.isHittable { app.swipeUp() }
        XCTAssertTrue(app.frame.contains(line.frame), "the whole of it is on the screen: \(line.frame) in \(app.frame)")
        picture("key-empty-save-ja-largest-dark")
    }

    /// A read that didn't get through says to try again, and there is something to press.
    func testInstructionsThatDidNotComeAreReadAgainAtAPress() {
        let app = launch(["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "bot", "-botTab", "instructions", "-instructionsLost"])
        XCTAssertTrue(element(app, "bot-instructions-note").waitForExistence(timeout: 40))
        let again = element(app, "bot-instructions-again")
        XCTAssertTrue(again.waitForExistence(timeout: 5))
        again.tap()
        XCTAssertTrue(element(app, "bot-instructions").waitForExistence(timeout: 10))
    }

    /// The form for a first bot, opened as a person opens it.
    private func newBot(_ extra: [String] = []) -> XCUIApplication {
        let app = launch(["-screen", "home", "-scenario", "empty"] + extra)
        let button = app.buttons["New bot"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 30))
        button.tap()
        return app
    }

    /// Once a bot is asked for it is being made: Cancel and a swipe would only hide that.
    func testABotBeingMadeIsNotCancelledAway() {
        let app = newBot(["-slowCreate"])
        let name = app.textFields["Name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 20))
        name.tap(); name.typeText("Cook")
        app.buttons["Create"].tap()
        XCTAssertFalse(app.buttons["Cancel"].firstMatch.isEnabled)
        XCTAssertTrue(element(app, "new-bot-making").waitForExistence(timeout: 5), "the sheet says why nothing answers")
        swipeAway(app, "New bot", while: name)
        XCTAssertTrue(name.exists)
        picture("new-bot-being-made")
    }

    /// A long name in two scripts, and the form swiped away while the keyboard is up.
    func testTheNewBotFormIsSwipedAwayWithTheKeyboardUp() {
        let app = newBot()
        let name = app.textFields["Name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 20))
        name.tap(); name.typeText("A very long name for a bot that goes on and on and on, 長い名前のボット 🤖🤖🤖")
        swipeAway(app, "New bot", while: name)
        XCTAssertFalse(name.exists)
        XCTAssertEqual(app.state, .runningForeground)
    }
}
