import CryptoKit
import XCTest

/// Settings, This phone: the environments a phone is paired with, one added and thought better of, one removed, the phone unpaired, each
/// with its second thoughts. And the other app's pairing link on a Japanese phone. All on the sample data.
@MainActor
final class EnvironmentsWalkUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"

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
        let file = "moss-env-\(name).jpg"
        print("IW @@BEGIN test \(file) \(data.count) \(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())")
        var rest = Substring(data.base64EncodedString())
        while !rest.isEmpty { print("IW @@D \(rest.prefix(300))"); rest = rest.dropFirst(300) }
        print("IW @@END \(file)")
    }
    /// A question's Cancel, or a touch beside it where the system shows it without one.
    private func thinkBetter(_ app: XCUIApplication, of question: XCUIElement) {
        let cancel = app.buttons["Cancel"].firstMatch
        if cancel.exists && cancel.isHittable { cancel.tap() }
        else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap() }
        XCTAssertTrue(question.waitForNonExistence(timeout: 10))
    }
    /// The question's own button: the last of that name that can be pressed.
    private func answer(_ app: XCUIApplication, _ label: String) {
        let buttons = app.buttons.matching(NSPredicate(format: "label == %@", label))
        XCTAssertTrue(buttons.firstMatch.waitForExistence(timeout: 10))
        guard let button = buttons.allElementsBoundByIndex.last(where: { $0.isHittable }) else { return XCTFail("no \(label) to press") }
        button.tap()
    }
    private func words(_ app: XCUIApplication, holding part: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    func testAnEnvironmentIsAddedThoughtBetterOfRemovedAndThePhoneUnpaired() {
        let app = launch(["-screen", "settings", "-scenario", "multiHost", "-settingsTab", "phone"])
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "settings-host-"))
        XCTAssertTrue(rows.element(boundBy: 1).waitForExistence(timeout: 40))
        XCTAssertEqual(rows.count, 2)

        app.buttons["settings-add-host-button"].tap()
        let cancel = app.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 10), "the sheet comes up with the pairing in it, and a way back")
        picture("add-environment")
        cancel.tap()
        XCTAssertTrue(app.buttons["settings-add-host-button"].waitForExistence(timeout: 10))
        XCTAssertEqual(rows.count, 2, "nothing was added")

        let other = rows.element(boundBy: 1)
        XCTAssertFalse(other.isSelected, "the second is not the one in use")
        let removing = words(app, holding: "will stay connected")
        func askToRemove() {
            other.swipeLeft()
            XCTAssertTrue(app.buttons["Remove"].firstMatch.waitForExistence(timeout: 10))
            picture("swipe-remove")
            answer(app, "Remove")
            XCTAssertTrue(removing.waitForExistence(timeout: 10))
        }
        askToRemove()
        picture("remove-asked")
        thinkBetter(app, of: removing)
        XCTAssertEqual(rows.count, 2, "Cancel removes nothing")
        askToRemove()
        answer(app, "Remove")
        XCTAssertTrue(rows.element(boundBy: 1).waitForNonExistence(timeout: 20))
        XCTAssertEqual(rows.count, 1)

        let unpair = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Unpair ")).firstMatch
        for _ in 0..<5 where !(unpair.exists && unpair.isHittable) { app.swipeUp() }
        XCTAssertTrue(unpair.waitForExistence(timeout: 10))
        let unpairing = words(app, holding: "scan the code on your environment again")
        unpair.tap()
        XCTAssertTrue(unpairing.waitForExistence(timeout: 10))
        thinkBetter(app, of: unpairing)
        XCTAssertTrue(unpair.exists)
        unpair.tap()
        XCTAssertTrue(unpairing.waitForExistence(timeout: 10))
        answer(app, "Unpair")
        XCTAssertTrue(unpair.waitForNonExistence(timeout: 20), "the last environment gone, the phone is back at pairing")
        XCTAssertEqual(app.state, .runningForeground)
        picture("unpaired")
    }

    func testTheOtherAppsLinkIsSaidInJapanese() {
        let app = launch(["-screen", "pairWords", "-pairLinkOther", "-moss.phone.language", "ja",
                          "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let line = app.staticTexts["これはMOSS Codeのコードです。この端末でMOSS Codeを開いてペアリングしてください。"]
        XCTAssertTrue(line.waitForExistence(timeout: 40))
        picture("other-apps-link-ja")
    }
}
