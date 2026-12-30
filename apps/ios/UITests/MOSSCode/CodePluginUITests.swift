import CryptoKit
import XCTest

@MainActor
final class CodePluginUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.code.ios"

    private func picture(_ name: String) {
        let shot = XCUIScreen.main.screenshot(), width: CGFloat = 482, image = shot.image
        guard image.size.width > 0 else { return }
        let size = CGSize(width: width, height: (image.size.height * width / image.size.width).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.6) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let file = "code-\(name).jpg"
        print("IW @@BEGIN test \(file) \(data.count) \(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())")
        var rest = Substring(data.base64EncodedString())
        while !rest.isEmpty { print("IW @@D \(rest.prefix(300))"); rest = rest.dropFirst(300) }
        print("IW @@END \(file)")
    }
    func testPluginLogAndVersionFromSettings() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "work", "-settingsTab", "plugins|weather"])
        let log = SettingsTabsChecks.element(app, "plugin-log")
        XCTAssertTrue(log.waitForExistence(timeout: 40))
        picture("plugin-settings")
        log.tap()
        let started = app.staticTexts["Started Weather"].firstMatch
        XCTAssertTrue(started.waitForExistence(timeout: 12))
        app.buttons["Refresh"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Ready"].firstMatch.waitForExistence(timeout: 10))
        picture("plugin-log")
        app.navigationBars["Plugin log"].buttons.firstMatch.tap()
        let details = app.buttons["Version and access"].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 10))
        details.tap()
        XCTAssertTrue(SettingsTabsChecks.element(app, "plugin-version").waitForExistence(timeout: 10))
    }

    func testAnOlderEnvironmentDoesNotOfferItsLog() {
        let app = SettingsTabsChecks.launch(bundle, ["-scenario", "quiet", "-settingsTab", "plugins|weather"])
        XCTAssertTrue(app.switches["settings-plugin-switch"].firstMatch.waitForExistence(timeout: 40))
        XCTAssertFalse(SettingsTabsChecks.element(app, "plugin-log").exists)
    }
}
