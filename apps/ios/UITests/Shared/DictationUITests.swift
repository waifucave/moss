import XCTest
import UIKit
import CryptoKit

/// Both apps: speaking into the message box, with a scripted ear in place of the system's (a simulator has no voice to hear). A tap on
/// the microphone and the words appear at the cursor; another tap, typing, the plus menu and leaving the app end it with the words
/// kept; nothing is sent. A refused microphone is said once, with the way to Settings.
@MainActor
final class DictationUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private var app: XCUIApplication!
    override func setUp() { continueAfterFailure = false }

    private var bar: XCUIElement { app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch }
    private var field: XCUIElement {
        // The new session page's box is the only one on its screen.
        let box = bar.exists ? bar : app.windows.firstMatch
        return box.textViews.firstMatch.exists ? box.textViews.firstMatch : box.textFields.firstMatch
    }
    private var keys: XCUIElement { app.keyboards.firstMatch }
    private var text: String { (field.value as? String) ?? "" }
    private var microphone: XCUIElement { app.buttons.matching(identifier: "composer-microphone").firstMatch }
    private let words = "Can you look at the invoice and send"

    private func launch(_ ear: String, _ more: [String] = []) {
        app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", code ? "session" : "conversation", "-open", code ? "c2" : "alpha", "-scenario", "quiet", "-stillMotion", "-dictation", ear] + more
        app.launch()
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        XCTAssertTrue(microphone.waitForExistence(timeout: 10), "the microphone is a button a screen reader finds")
    }
    private func says(_ e: XCUIElement, _ label: String, _ why: String) {
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: NSPredicate(format: "label == %@", label), evaluatedWith: e)], timeout: 10), .completed, why)
    }
    private func holds(_ part: String, _ why: String) {
        for _ in 0..<40 { if text.contains(part) { return }; Thread.sleep(forTimeInterval: 0.25) }
        XCTFail("\(why): the box holds '\(text)'")
    }
    private var sent: Bool {
        app.scrollViews["conversation-transcript"].firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "You: Can you look")).firstMatch.exists
    }

    /// The screen, small, in the workflow's log (`IW @@BEGIN`, `IW @@D`, `IW @@END`).
    private func picture(_ name: String) {
        let shot = XCUIScreen.main.screenshot()
        let keep = XCTAttachment(screenshot: shot); keep.name = name; keep.lifetime = .keepAlways; add(keep)
        let width: CGFloat = 482, image = shot.image
        guard image.size.width > 0 else { return }
        let size = CGSize(width: width, height: (image.size.height * width / image.size.width).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.6) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let file = "\(code ? "code" : "moss")-\(name).jpg"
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

    func testTheWordsAppearWhileSpeakingAndASecondTapStops() {
        launch("speak")
        XCTAssertEqual(microphone.label, "Dictate")
        picture("dictation-before-light")
        microphone.tap()
        says(microphone, "Stop dictation", "it listens")
        XCTAssertEqual(microphone.value as? String, "Listening")
        holds(words, "the words appear while the person speaks")
        XCTAssertFalse(keys.exists, "no keyboard comes up for it")
        picture("dictation-listening-light")
        microphone.tap()
        says(microphone, "Dictate", "another tap stops it")
        holds(words, "the words stay")
        XCTAssertFalse(sent, "nothing is sent by itself")
        XCTAssertTrue(bar.buttons["Send"].exists, "the person sends it")
        // Read, changed and sent as anything typed is.
        bar.buttons["Send"].tap()
        for _ in 0..<40 where !sent { Thread.sleep(forTimeInterval: 0.25) }
        XCTAssertTrue(sent)
        XCTAssertFalse(text.contains("invoice"), "the box is empty again")
    }

    func testListeningInDark() {
        launch("speak", ["-dark"])
        microphone.tap()
        holds(words, "the words appear")
        picture("dictation-listening-dark")
    }

    func testTheWordsGoWhereTheCursorIsAndTypingEndsIt() {
        launch("speak")
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        field.typeText("tomorrow")
        field.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 2, dy: 0)).tap()
        Thread.sleep(forTimeInterval: 1)
        microphone.tap()
        says(microphone, "Stop dictation", "it listens with the keyboard up")
        holds(words, "the words appear")
        XCTAssertEqual(text, words + " tomorrow", "before the word the cursor stood at")
        picture("dictation-keyboard-light")
        // The cursor follows the words, and a key ends it.
        app.typeText("!")
        says(microphone, "Dictate", "typing ends it")
        XCTAssertEqual(text, words + "! tomorrow")
    }

    func testTheKeyboardComingUpThePlusMenuAndLeavingTheAppEndIt() {
        launch("speak")
        microphone.tap()
        holds("Can you", "the first words")
        app.buttons["Add to message"].tap()
        XCTAssertTrue((app.menuItems["Photos"].exists ? app.menuItems["Photos"] : app.buttons["Photos"]).waitForExistence(timeout: 5))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
        says(microphone, "Dictate", "the plus menu ends it")
        let first = text
        XCTAssertTrue(first.contains("Can you"), "with the words so far: '\(first)'")

        microphone.tap()
        says(microphone, "Stop dictation", "it goes on")
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        says(microphone, "Dictate", "the keyboard ends it")

        microphone.tap()
        says(microphone, "Stop dictation", "and on again")
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        app.activate()
        says(microphone, "Dictate", "leaving the app ends it")
        XCTAssertTrue(text.contains("Can you"))
        XCTAssertFalse(sent)
    }

    func testARefusedMicrophoneIsSaidWithTheWayToSettings() {
        launch("denied")
        microphone.tap()
        let alert = app.alerts["The microphone is off"]
        XCTAssertTrue(alert.waitForExistence(timeout: 10))
        XCTAssertTrue(alert.buttons["Open Settings"].exists)
        picture("dictation-refused-light")
        alert.buttons["Not now"].tap()
        says(microphone, "Dictate", "it is off")
    }

    func testTheFirstTimeSaysThatTheLanguageIsFetched() {
        launch("fetch")
        microphone.tap()
        says(microphone, "Stop dictation", "it can be stopped meanwhile")
        for _ in 0..<20 where (microphone.value as? String) != "Getting your language ready" { Thread.sleep(forTimeInterval: 0.25) }
        XCTAssertEqual(microphone.value as? String, "Getting your language ready")
        picture("dictation-fetching-light")
        microphone.tap()
        says(microphone, "Dictate", "a tap ends it at once")
    }

    func testTheNewSessionPageHasItToo() throws {
        try XCTSkipUnless(code, "MOSS has no new session page")
        app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "home", "-stillMotion", "-dictation", "speak"]
        app.launch()
        XCTAssertTrue(microphone.waitForExistence(timeout: 30))
        picture("dictation-new-session-before-light")
        microphone.tap()
        holds(words, "the words appear")
        picture("dictation-new-session-light")
        microphone.tap()
        says(microphone, "Dictate", "another tap stops it")
        XCTAssertTrue(app.buttons["Start and send"].exists, "nothing started by itself")
    }
}
