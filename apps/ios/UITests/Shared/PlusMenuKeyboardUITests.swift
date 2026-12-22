import XCTest
import UIKit
import CryptoKit

/// The plus menu of both apps with the keyboard up, in both appearances: it opens without the keyboard closing or moving, its lowest
/// row stands above the keys and takes a tap, and after a pick or a tap outside, typing goes on at the cursor's old place.
/// (On iOS 27 the system draws the keyboard over every window an app has, so no row lies over the keys.)
@MainActor
final class PlusMenuKeyboardUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    override func setUp() { continueAfterFailure = false }

    func testInLight() { check(dark: false) }
    func testInDark() { check(dark: true) }

    private func check(dark: Bool) {
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = (code ? ["-screen", "session", "-open", "c2", "-scenario", "composerControls"] : ["-screen", "conversation"])
            + ["-stillMotion"] + (dark ? ["-dark"] : [])
        app.launch()
        let bar = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        var field: XCUIElement { bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch }
        let keys = app.keyboards.firstMatch
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10), "the keyboard is up")
        field.typeText("Draft a note")
        // The cursor to the text's start, by touch: where typing must go on.
        field.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 2, dy: 0)).tap()
        Thread.sleep(forTimeInterval: 1)
        let up = keys.frame
        let plus = app.buttons["Add to message"]
        func item(_ title: String) -> XCUIElement { app.menuItems[title].exists ? app.menuItems[title] : app.buttons[title] }
        func open() {
            plus.tap()
            XCTAssertTrue(item("Photos").waitForExistence(timeout: 5), "the plus opens its menu")
            Thread.sleep(forTimeInterval: 0.8)
            XCTAssertTrue(keys.exists, "the keyboard stays up")
            XCTAssertEqual(keys.frame, up, "and does not move")
        }

        open()
        let lowest = item(code ? "Plan" : "Plugins")
        print("IW plus menu \(code ? "code" : "moss") lowest row \(lowest.frame) keyboard \(up)")
        XCTAssertLessThan(lowest.frame.maxY, up.minY + 1, "the lowest row stands above the keys")
        picture("plus-keyboard", dark)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.2)).tap()
        XCTAssertTrue(item("Photos").waitForNonExistence(timeout: 5), "a tap outside closes it")
        XCTAssertEqual(keys.frame, up, "with the keyboard where it was")
        app.typeText("X")
        XCTAssertEqual(field.value as? String, "XDraft a note", "typing goes on at the cursor")

        open()
        item(code ? "Plan" : "Plugins").tap()
        if !code {
            XCTAssertTrue(item("Daily summary").waitForExistence(timeout: 5))
            item("Daily summary").tap()
        }
        XCTAssertTrue(item("Photos").waitForNonExistence(timeout: 5), "a pick closes it")
        Thread.sleep(forTimeInterval: 0.8)
        XCTAssertEqual(keys.frame, up, "with the keyboard where it was")
        app.typeText("Y")
        XCTAssertEqual(field.value as? String, "XYDraft a note", "typing goes on at the cursor")
    }

    /// The screen now, printed in the picture flow's format.
    private func picture(_ name: String, _ dark: Bool) {
        let image = XCUIScreen.main.screenshot().image
        let size = CGSize(width: 603, height: (image.size.height * 603 / image.size.width).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.75) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let file = "\(code ? "code" : "moss")-\(name)-\(dark ? "dark" : "light").jpg"
        print("IW @@BEGIN test \(file) \(data.count) \(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())")
        var rest = Substring(data.base64EncodedString())
        while !rest.isEmpty { print("IW @@D \(rest.prefix(300))"); rest = rest.dropFirst(300) }
        print("IW @@END \(file)")
    }
}
