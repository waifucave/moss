import XCTest
import UIKit
import CryptoKit

/// The plus menu of both apps with the keyboard up: it stands over the keyboard's top rows and takes taps there, the keyboard stays
/// where it was, and after a pick or a tap beside it typing goes on at the cursor's old place, with every key free again. Where the
/// keyboard can't be drawn over, and with no keyboard up, today's menu opens instead.
@MainActor
final class PlusMenuKeyboardUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private var app: XCUIApplication!
    override func setUp() { continueAfterFailure = false }

    private var bar: XCUIElement { app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch }
    private var field: XCUIElement { bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch }
    private var keys: XCUIElement { app.keyboards.firstMatch }
    private var text: String { (field.value as? String) ?? "" }
    private var lowest: String { code ? "Plan" : "Plugins" }
    private func item(_ title: String) -> XCUIElement { app.menuItems[title].exists ? app.menuItems[title] : app.buttons[title] }
    private func tap(_ x: CGFloat, _ y: CGFloat) { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap() }

    private func launch(_ more: [String] = [], typing: Bool = true) {
        app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = (code ? ["-screen", "session", "-open", "c2", "-scenario", "composerControls"] : ["-screen", "conversation", "-open", "ember"]) + ["-stillMotion"] + more
        app.launch()
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        guard typing else { return }
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10), "the keyboard is up")
        field.typeText("Draft a note")
        // The cursor to the text's start, by touch: where typing must go on.
        field.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 2, dy: 0)).tap()
        Thread.sleep(forTimeInterval: 1)
    }
    private func open() {
        app.buttons["Add to message"].tap()
        XCTAssertTrue(item("Photos").waitForExistence(timeout: 5), "the plus opens its menu")
        Thread.sleep(forTimeInterval: 0.8)
    }
    private func closed(_ why: String) {
        XCTAssertTrue(item("Photos").waitForNonExistence(timeout: 5), why)
        XCTAssertFalse(app.buttons["Close"].exists, "nothing of the menu is left")
        Thread.sleep(forTimeInterval: 0.5)
    }

    func testItStandsOverTheKeysInLight() { overTheKeys(dark: false) }
    func testItStandsOverTheKeysInDark() { overTheKeys(dark: true) }

    private func overTheKeys(dark: Bool) {
        launch(dark ? ["-dark"] : [])
        let up = keys.frame
        open()
        picture("plus-keyboard-\(dark ? "dark" : "light")")
        XCTAssertTrue(keys.exists, "the keyboard stays up")
        XCTAssertEqual(keys.frame, up, "and does not move")
        XCTAssertTrue(app.buttons["Close"].exists, "VoiceOver has a way out")
        let row = item(lowest).frame, foot = CGPoint(x: row.midX, y: row.maxY - 4)
        print("IW plus menu \(code ? "code" : "moss") lowest row \(row) keyboard \(up)")
        XCTAssertTrue(up.contains(foot), "the lowest row lies over the keys: \(row) \(up)")

        // Beside it, once over the conversation and once over the keys: it closes, no key is pressed, and typing goes on.
        tap(up.maxX - 40, 220)
        closed("a tap beside it closes it")
        app.typeText("X")
        XCTAssertEqual(text, "XDraft a note", "typing goes on at the cursor")
        open()
        tap(up.maxX - 20, up.minY + 28)
        closed("a tap beside it over the keys closes it")
        XCTAssertEqual(text, "XDraft a note", "and presses no key")

        // The lowest row, pressed where it lies over the keys.
        open()
        tap(foot.x, foot.y)
        if !code {
            XCTAssertTrue(item("Daily summary").waitForExistence(timeout: 5), "the row over the keys is pressed")
            item("Daily summary").tap()
        }
        closed("a pick closes it")
        XCTAssertEqual(keys.frame, up, "with the keyboard where it was")
        app.typeText("Y")
        XCTAssertEqual(text, "XYDraft a note", "typing goes on at the cursor")
        if code {
            open()
            XCTAssertTrue(item("Plan").isSelected, "the row over the keys was pressed")
            tap(up.maxX - 40, 220)
            closed("a tap beside it closes it")
        }
        // The key the menu lay over types again.
        tap(up.minX + 60, up.minY + 28)
        for _ in 0..<20 where text.count < 15 { Thread.sleep(forTimeInterval: 0.25) }
        XCTAssertEqual(text.lowercased(), "xywdraft a note", "the keys under it are free again")
    }

    func testWithoutTheKeyboardsWindowTodaysMenuOpensAboveTheKeys() { aboveTheKeys("missing") }
    func testWhenTheKeyboardsWindowDoesNotShowItTodaysMenuOpensAboveTheKeys() { aboveTheKeys("refuses") }

    private func aboveTheKeys(_ door: String) {
        launch(["-keyboardWindow", door])
        let up = keys.frame
        open()
        picture("plus-above-\(door)")
        XCTAssertEqual(keys.frame, up, "the keyboard stays where it was")
        XCTAssertLessThan(item(lowest).frame.maxY, up.minY + 1, "every row stands above the keys")
        item(lowest).tap()
        if !code { XCTAssertTrue(item("Daily summary").waitForExistence(timeout: 5)); item("Daily summary").tap() }
        closed("a pick closes it")
        app.typeText("X")
        XCTAssertEqual(text, "XDraft a note", "typing goes on at the cursor")
    }

    /// The keyboard's window may leave a touch beside the card to the app under it (iOS decides that by what is drawn there).
    func testATapBesideItThatReachesTheAppClosesItToo() {
        launch(["-keyboardWindow", "noTouches"])
        open()
        tap(keys.frame.maxX - 40, 220)
        closed("a tap beside it closes it")
        XCTAssertTrue(keys.exists, "and the keyboard stays")
        app.typeText("X")
        XCTAssertEqual(text, "XDraft a note")
    }

    func testNothingOfItStaysWhenTheAppLeavesOrTheKeyboardGoes() {
        launch()
        open()
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
        app.activate()
        XCTAssertTrue(bar.waitForExistence(timeout: 10))
        closed("the menu is gone when the app comes back")
        XCTAssertEqual(text, "Draft a note", "the text stays")
        if !keys.exists { field.tap(); XCTAssertTrue(keys.waitForExistence(timeout: 10)) }
        Thread.sleep(forTimeInterval: 1)
        // The photos take the keyboard's place.
        open()
        item("Photos").tap()
        XCTAssertTrue(item("Plugins").waitForNonExistence(timeout: 5), "the menu is gone with the keyboard")
        XCTAssertTrue(keys.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["photo-panel"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1.5)
        picture("plus-photos")
    }

    func testAtTheLargestTextEveryRowCanBeReached() {
        launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        open()
        picture("plus-largest")
        let screen = app.windows.firstMatch.frame, first = item("Photos").frame, last = item(lowest).frame
        print("IW plus menu largest \(first) \(last) in \(screen)")
        XCTAssertTrue(screen.contains(first) && screen.contains(last), "every row is on the screen")
        tap(last.midX, last.midY)
        if code { closed("the last row is pressed") }
        else { XCTAssertTrue(item("Daily summary").waitForExistence(timeout: 5), "the last row is pressed") }
        XCTAssertTrue(keys.exists)
    }

    func testWithNoKeyboardUpTheMenuIsTodays() {
        launch(typing: false)
        open()
        XCTAssertFalse(keys.exists, "no keyboard comes up")
        XCTAssertFalse(app.buttons["Close"].exists, "it is today's menu")
        let row = item(lowest).frame
        tap(row.midX, row.midY)
        if code { XCTAssertTrue(item("Photos").waitForNonExistence(timeout: 5), "its rows work") }
        else { XCTAssertTrue(item("Daily summary").waitForExistence(timeout: 5), "its rows work") }
        XCTAssertFalse(keys.exists)
    }

    /// In MOSS the menu lies over a request waiting for an answer: a tap on a row is the row's, never the button's under it.
    /// (Until 2026-12-24 MOSS's rows could lie over a waiting request's answers. A request has the message box's place now, and the plus goes with it.)
    func testWithNoKeyboardUpARowIsPressed() {
        launch(typing: false)
        open()
        let row = item("Photos").frame
        tap(row.midX, row.midY)
        XCTAssertTrue(item("Plugins").waitForNonExistence(timeout: 5), "the row closes the menu")
        XCTAssertTrue(app.descendants(matching: .any)["photo-panel"].waitForExistence(timeout: 5), "and the photos come up")
        Thread.sleep(forTimeInterval: 2)
        picture("plus-resting-photos")
    }

    /// The screen now, printed in the picture flow's format.
    private func picture(_ name: String) {
        let image = XCUIScreen.main.screenshot().image
        let size = CGSize(width: 603, height: (image.size.height * 603 / image.size.width).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.75) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let file = "\(code ? "code" : "moss")-\(name).jpg"
        print("IW @@BEGIN test \(file) \(data.count) \(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())")
        var rest = Substring(data.base64EncodedString())
        while !rest.isEmpty { print("IW @@D \(rest.prefix(300))"); rest = rest.dropFirst(300) }
        print("IW @@END \(file)")
    }
}
