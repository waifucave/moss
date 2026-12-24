import XCTest
import UIKit
import CryptoKit

/// MOSS Code's composer, state by state, as a person uses it: open, it has one model and effort label, the approval shield and the
/// microphone, and the send button only with something to send; the label opens the effort slider over the blurred screen with the
/// keyboard still up, and a drag there changes the session's effort; the slider's title opens the model and effort sheet, whose menus
/// each change their value; the shield opens the levels and a choice sets the session's level; the plus menu grows out of the plus
/// over the keyboard's top rows (PlusMenuKeyboardUITests has that menu's own rows).
/// Frames are printed with the prefix `IW ` (the one the workflow's log filter keeps), and the three menus open are printed as small
/// pictures in the picture flow's format (`IW @@BEGIN`, `IW @@D`, `IW @@END`), since a menu can only be opened by a touch.
@MainActor
final class ComposerShapeUITests: XCTestCase {
    private var running: XCUIApplication?
    override func setUp() { continueAfterFailure = false }
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        if let app = running, app.state == .runningForeground {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "view hierarchy at failure"; tree.lifetime = .keepAlways
            issue.add(tree)
        }
        super.record(issue)
    }

    // MARK: Helpers

    private func launch(dark: Bool = false) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c2", "-scenario", "composerControls", "-stillMotion"] + (dark ? ["-dark"] : [])
        app.launch()
        running = app
        XCTAssertTrue(bar(app).waitForExistence(timeout: 30), "the composer is drawn")
        return app
    }
    private func bar(_ app: XCUIApplication) -> XCUIElement { app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch }
    private func any(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private func field(_ app: XCUIApplication) -> XCUIElement {
        let b = bar(app)
        return b.textViews.firstMatch.exists ? b.textViews.firstMatch : b.textFields.firstMatch
    }
    /// In one look: every question goes through the whole screen again, which on a busy runner took the system up to half a minute.
    private func words(_ e: XCUIElement) -> String { (try? e.snapshot()).map { "\($0.label) \(($0.value as? String) ?? "")" } ?? "" }
    private func steady(_ e: XCUIElement) -> CGRect {
        var last = CGRect.zero
        for _ in 0..<20 { if e.frame == last { break }; last = e.frame; Thread.sleep(forTimeInterval: 0.3) }
        return e.frame
    }
    /// Taps into the field: the composer opens with its second row.
    private func open(_ app: XCUIApplication) {
        // There before it can be touched: a tap sent then goes beside the screen, and nothing opens.
        let box = field(app), end = Date().addingTimeInterval(10)
        while !box.isHittable && Date() < end { Thread.sleep(forTimeInterval: 0.25) }
        XCTAssertTrue(box.isHittable, "the field can be touched")
        box.tap()
        XCTAssertTrue(app.buttons["composer-model"].waitForExistence(timeout: 10), "the model and effort label shows once it is open")
        _ = steady(bar(app))
    }
    /// A row of the model and effort sheet: by its identifier, else by its label (the word alone, or the word and its value).
    private func sheetRow(_ app: XCUIApplication, _ id: String, _ word: String) -> XCUIElement {
        let byID = app.buttons[id]
        if byID.waitForExistence(timeout: 5) { return byID }
        return any(app, "composer-model-sheet").buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", word, word + ",")).firstMatch
    }
    /// An item of an open menu.
    private func menuItem(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        // The system says one or the other.
        let item = app.menuItems[title], button = app.buttons[title], end = Date().addingTimeInterval(8)
        repeat {
            if button.exists { return button }
            if item.exists { return item }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < end
        XCTFail("the menu offers \(title)")
        return button
    }
    /// Waits until the element's label or value says `text`.
    private func waitFor(_ e: XCUIElement, toSay text: String, timeout: TimeInterval = 10) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline { if words(e).contains(text) { return true }; Thread.sleep(forTimeInterval: 0.25) }
        return false
    }

    /// The screen now, small, printed in the picture flow's format: `code-<name>-<appearance>.jpg`.
    private func picture(_ name: String, _ appearance: String) {
        Thread.sleep(forTimeInterval: 0.8)
        let shot = XCUIScreen.main.screenshot()
        let keep = XCTAttachment(screenshot: shot); keep.name = name; keep.lifetime = .keepAlways; add(keep)
        let image = shot.image
        guard image.size.width > 0 else { print("IW @@FAIL picture \(name)"); return }
        let width: CGFloat = 482
        let size = CGSize(width: width, height: (image.size.height * width / image.size.width).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.6) { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let file = "code-\(name)-\(appearance).jpg"
        print("IW @@BEGIN test \(file) \(data.count) \(sha)")
        let b64 = data.base64EncodedString()
        var i = b64.startIndex
        while i < b64.endIndex {
            let j = b64.index(i, offsetBy: 300, limitedBy: b64.endIndex) ?? b64.endIndex
            print("IW @@D \(b64[i..<j])")
            i = j
        }
        print("IW @@END \(file)")
    }

    // MARK: Rows

    func testSwipeDownKeepsTheDraftAndClosesTheComposer() {
        let app = launch()
        open(app)
        field(app).typeText("Keep this draft")
        let start = bar(app).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 100)))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.buttons["composer-model"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(waitFor(field(app), toSay: "Keep this draft"))
        open(app)
        XCTAssertTrue(waitFor(field(app), toSay: "Keep this draft"))
    }

    func testOpenItHasOneLabelTheShieldAndTheSendButtonOnlyWithText() {
        let app = launch()
        XCTAssertFalse(app.buttons["composer-model"].exists, "at rest the composer is one row with no model")
        open(app)
        let label = app.buttons["composer-model"], shield = app.buttons["composer-permission"], f = field(app)
        print("IW open: field \(f.frame) label \(label.frame) '\(words(label))' shield \(shield.frame)")
        XCTAssertFalse(words(label).contains("Series"))
        XCTAssertTrue(words(label).contains("6.3 Astra") && words(label).contains("High"), "one label: the model and its effort")
        XCTAssertGreaterThan(label.frame.minY, f.frame.minY + 10, "the label is on the second row")
        XCTAssertTrue(shield.isHittable, "the approval shield can be pressed")
        XCTAssertGreaterThan(shield.frame.minX, label.frame.maxX - 1, "the shield is right of the label")
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard is up")
        // The composer's own Send (the keyboard's return key is not it: a coding session keeps the plain return key).
        let send = bar(app).buttons["Send"]
        XCTAssertFalse(send.exists, "no send button while there is nothing to send")

        f.typeText("Hi")
        XCTAssertTrue(send.waitForExistence(timeout: 5), "the send button shows with text")
        print("IW send \(send.frame)")
        XCTAssertGreaterThan(send.frame.minX, shield.frame.maxX - 1, "send is at the far right")
        f.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4))
        XCTAssertTrue(send.waitForNonExistence(timeout: 5), "and goes with it")
    }

    func testTheLabelOpensTheSliderOverTheBlurredScreenAndADragChangesTheEffort() {
        let app = launch()
        open(app)
        app.buttons["composer-model"].tap()
        let backdrop = any(app, "composer-effort-backdrop"), title = any(app, "composer-effort-title"), slider = any(app, "composer-effort-slider")
        XCTAssertTrue(backdrop.waitForExistence(timeout: 5), "the screen behind is blurred")
        XCTAssertTrue(slider.waitForExistence(timeout: 5), "the slider shows")
        XCTAssertEqual(slider.elementType, .slider)
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard is still up behind it")
        XCTAssertTrue(words(title).contains("High"), "the title says the effort now: \(words(title))")
        let frame = steady(slider)
        print("IW slider \(frame) title \(title.frame)")
        XCTAssertGreaterThanOrEqual(frame.height, 44, "the slider can be pressed")

        // Drag from the knob's place to the far end: the last stop of this model ("persistent").
        slider.coordinate(withNormalizedOffset: CGVector(dx: 0.62, dy: 0.5))
            .press(forDuration: 0.1, thenDragTo: slider.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)))
        XCTAssertTrue(waitFor(title, toSay: "Persistent"), "the title follows the drag: \(words(title))")
        XCTAssertTrue(any(app, "composer-effort-note").waitForExistence(timeout: 5), "the persistent stop says it can cost more")

        // A tap outside closes it; the composer's label says the session's new effort.
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
        XCTAssertTrue(slider.waitForNonExistence(timeout: 5), "a tap outside closes the slider")
        XCTAssertTrue(waitFor(app.buttons["composer-model"], toSay: "Persistent"), "the session's effort changed: \(words(app.buttons["composer-model"]))")
    }

    func testTheTitleOpensTheSheetAndEachOfItsMenusChangesItsValue() {
        for name in ["light", "dark"] {
            // The app's own dark launch argument (the device's appearance set from a test did not reach the app).
            let app = launch(dark: name == "dark")
            open(app)
            app.buttons["composer-model"].tap()
            let title = any(app, "composer-effort-title")
            XCTAssertTrue(title.waitForExistence(timeout: 5))
            title.tap()
            XCTAssertTrue(any(app, "composer-model-sheet").waitForExistence(timeout: 5), "the title opens the model and effort sheet")
            Thread.sleep(forTimeInterval: 1)

            // The model menu: the session's models, a tick on the one in use.
            let modelRow = sheetRow(app, "composer-sheet-model", "Model")
            print("IW sheet model row \(modelRow.frame) '\(words(modelRow))'")
            XCTAssertTrue(words(modelRow).contains("Series 6.3 Astra"))
            modelRow.tap()
            _ = menuItem(app, "Other models")
            picture("menu-model", name)
            menuItem(app, "Series 6.3 Astra").tap()   // the one in use: the menu closes, nothing changes
            // Its effort levels; Medium chosen.
            let effortRow = sheetRow(app, "composer-sheet-effort", "Effort")
            XCTAssertTrue(effortRow.waitForExistence(timeout: 5))
            effortRow.tap()
            _ = menuItem(app, "Persistent")
            picture("menu-effort", name)
            menuItem(app, "Medium").tap()
            XCTAssertTrue(waitFor(effortRow, toSay: "Medium"), "the effort menu changes the effort: \(words(effortRow))")

            // Another model: GPT-5, which has a faster mode, so a Speed row shows.
            XCTAssertFalse(app.buttons["composer-sheet-speed"].exists, "no Speed row for a model with one speed")
            modelRow.tap()
            menuItem(app, "Other models").tap()
            menuItem(app, "GPT-5").tap()
            XCTAssertTrue(waitFor(modelRow, toSay: "GPT-5"), "the model menu changes the model: \(words(modelRow))")
            let speedRow = sheetRow(app, "composer-sheet-speed", "Speed")
            XCTAssertTrue(speedRow.waitForExistence(timeout: 5), "a model with a faster mode has a Speed row")
            XCTAssertTrue(words(speedRow).contains("Standard"))
            speedRow.tap()
            _ = menuItem(app, "Fast")
            picture("menu-speed", name)
            menuItem(app, "Fast").tap()
            XCTAssertTrue(waitFor(speedRow, toSay: "Fast"), "the speed menu changes the speed: \(words(speedRow))")
            app.terminate()
        }
    }

    func testTheShieldOpensTheLevelsAndAChoiceSetsTheSessionsLevel() {
        let app = launch()
        open(app)
        let shield = app.buttons["composer-permission"]
        XCTAssertEqual(shield.label, "Ask before risky actions")
        shield.tap()
        XCTAssertTrue(any(app, "composer-permission-sheet").waitForExistence(timeout: 5), "the shield opens the levels")
        let more = app.buttons["permission-learn-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 5), "the sheet has a Learn more")
        more.tap()
        XCTAssertTrue(any(app, "permission-more").waitForExistence(timeout: 5), "Learn more opens a short note in place")
        let edits = app.buttons["permission-accept-edits"]
        XCTAssertTrue(edits.isHittable)
        edits.tap()
        XCTAssertTrue(any(app, "composer-permission-sheet").waitForNonExistence(timeout: 5), "a choice closes the sheet")
        XCTAssertTrue(waitFor(app.buttons["composer-permission"], toSay: "edits allowed"), "the session's level changed: \(app.buttons["composer-permission"].label)")
    }

    /// The system's check on a menu's item is its selected state, which VoiceOver reads.
    private func checked(_ title: String, in app: XCUIApplication) -> Bool {
        let item = menuItem(app, title)
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, !item.isSelected { Thread.sleep(forTimeInterval: 0.25) }
        print("IW menu \(title): type \(item.elementType.rawValue) selected \(item.isSelected) says '\(words(item))'")
        return item.isSelected
    }

    func testChoosingAModeMovesTheCheck() {
        let app = launch()
        open(app)
        let plus = app.buttons["Add to message"]
        plus.tap()
        XCTAssertTrue(checked("Work", in: app), "the mode in use is checked")
        let plan = menuItem(app, "Plan")
        plan.tap()
        XCTAssertTrue(plan.waitForNonExistence(timeout: 5))
        plus.tap()
        XCTAssertTrue(checked("Plan", in: app), "the check moved to the mode chosen")
        XCTAssertFalse(menuItem(app, "Work").isSelected)
    }

    func testThePlusMenuGrowsOutOfThePlus() {
        let app = launch()
        open(app)
        let plus = app.buttons["Add to message"]
        XCTAssertTrue(plus.isHittable)
        let p = plus.frame
        plus.tap()
        let photos = menuItem(app, "Photos"), plugins = menuItem(app, "Plugins")
        XCTAssertTrue(photos.waitForExistence(timeout: 5), "the plus opens its menu")
        let plan = menuItem(app, "Plan")
        XCTAssertTrue(plugins.exists && plan.exists)
        let menu = photos.frame.union(plan.frame)
        let window = app.windows.firstMatch.frame
        print("IW plus \(p) menu rows \(menu) window \(window)")
        XCTAssertLessThan(abs(menu.minX - p.minX), 48, "the menu starts at the plus")
        XCTAssertLessThan(abs(menu.midY - p.midY), 160, "the menu is drawn about the plus")
        XCTAssertGreaterThan(menu.maxY, app.keyboards.firstMatch.frame.minY, "its lowest row stands over the keys")
        XCTAssertLessThan(menu.height, window.height / 2, "a menu, not a full-height sheet")
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard stays up under it")
        XCTAssertFalse(app.buttons["Effort"].exists, "the model and effort are the composer's own label, not rows of the plus")
    }
}
