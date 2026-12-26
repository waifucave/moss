import CryptoKit
import UIKit
import XCTest

@MainActor
final class SessionWorkUITests: XCTestCase {
    func testChooseWorktree() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "home", "-scenario", "work", "-stillMotion"]
        app.launch()
        let place = app.buttons["start-in"]
        XCTAssertTrue(place.waitForExistence(timeout: 40))
        place.tap()
        let browse = app.buttons["browse-start-folders"]
        XCTAssertTrue(browse.waitForExistence(timeout: 20))
        browse.tap()
        app.buttons["shop"].firstMatch.tap()
        let checkout = app.switches["start-worktree"].firstMatch
        XCTAssertTrue(checkout.waitForExistence(timeout: 20))
        checkout.tap()
        XCTAssertTrue(app.buttons["Use new worktree"].waitForExistence(timeout: 10))
        app.buttons["Use new worktree"].tap()
        XCTAssertTrue(place.waitForExistence(timeout: 10))
        XCTAssertTrue(place.label.contains("shop"))
    }
    func testLiveCommand() throws { try workPictures() }
}

@MainActor
extension XCTestCase {
    /// One path through the native sheet on either device. Capture only after the actual content is on screen.
    func workPictures() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        let pad = UIDevice.current.userInterfaceIdiom == .pad
        for look in ["light", "dark"] {
            func shot(_ part: String, _ element: XCUIElement) throws {
                XCTAssertTrue(element.waitForExistence(timeout: 40))
                let shot = XCUIScreen.main.screenshot()
                if pad {
                    let file = "code-ipad-work-\(part)-\(look).png"
                    try shot.pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent(file), options: .atomic)
                } else {
                    let file = "code-phone-work-\(part)-\(look).png"
                    let data = shot.pngRepresentation
                    let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                    print("IW @@BEGIN test \(file) \(data.count) \(sha)")
                    var rest = Substring(data.base64EncodedString())
                    while !rest.isEmpty { print("IW @@D \(rest.prefix(280))"); rest = rest.dropFirst(280) }
                    print("IW @@END \(file)")
                }
            }
            app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "work", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let live = app.buttons["view-live-output"]
            XCTAssertTrue(live.waitForExistence(timeout: 40))
            try shot("step", app.staticTexts["Watch folder picker tests"].firstMatch)
            live.tap()
            let output = app.descendants(matching: .any)["task-output"].firstMatch
            try shot("output", output)
            XCTAssertTrue(output.label.contains("12 passed"))
            app.buttons["Done"].firstMatch.tap()
            app.buttons["session-more"].tap()
            app.buttons["Background tasks"].firstMatch.tap()
            try shot("tasks", app.buttons["Clear finished"].firstMatch)
            app.buttons["Clear finished"].firstMatch.tap()
            XCTAssertTrue(app.buttons["Clear finished"].firstMatch.waitForNonExistence(timeout: 10))
            app.buttons["Done"].firstMatch.tap()
            app.buttons["session-more"].tap()
            app.buttons["Overview"].firstMatch.tap()
            try shot("overview", app.buttons["Reorder"].firstMatch)
        }
    }
}
