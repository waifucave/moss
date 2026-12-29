import UIKit
import XCTest
@testable import MossPhoneKit

/// Speaking into a message box: where the words go, and what ends it.
@MainActor
final class DictationTests: XCTestCase {
    private var box = ""
    private var cursor = -1

    private func start(_ d: Dictation, at range: NSRange? = nil) {
        d.start(text: box, cursor: range) { [unowned self] text, at in box = text; cursor = at; d.changed(to: text) }
    }
    private func until(_ what: String, _ done: () -> Bool) async throws {
        for _ in 0..<400 { if done() { return }; try await Task.sleep(for: .milliseconds(5)) }
        XCTFail("not within 2 s: \(what)")
    }
    private func ear(_ steps: [(String, String)]) -> ScriptedEar { ScriptedEar(steps: steps, pause: .milliseconds(5)) }

    func testTheWordsGoWhereTheCursorIs() {
        func put(_ text: String, _ at: NSRange?, _ said: String) -> String { DictationText(text, at: at).with(said).text }
        XCTAssertEqual(put("", nil, " hello there "), "hello there")
        XCTAssertEqual(put("Look at this", nil, "invoice"), "Look at this invoice")
        XCTAssertEqual(put("Look now", NSRange(location: 4, length: 0), "at it"), "Look at it now")
        XCTAssertEqual(put("Look at this now", NSRange(location: 8, length: 4), "the invoice"), "Look at the invoice now", "a selection is replaced")
        XCTAssertEqual(put("Done.", NSRange(location: 4, length: 0), "today"), "Done today.")
        XCTAssertEqual(put("Line\n", nil, "next"), "Line\nnext")
        XCTAssertEqual(put("請看", nil, "這個"), "請看這個", "no space between Chinese words")
        XCTAssertEqual(put("Hi", NSRange(location: 40, length: 2), "there"), "Hi there", "a cursor the text no longer has is its end")
        XCTAssertEqual(DictationText("Look 👀 now", at: NSRange(location: 7, length: 0)).with("here").cursor, 12, "the cursor counts as the field does")
        XCTAssertEqual(put("Keep me", NSRange(location: 4, length: 0), ""), "Keep me")
    }

    func testARecognizerThatEndsOnItsOwnReleasesTheMicrophone() async throws {
        let e = FinishingEar()
        let d = Dictation(ear: e)
        start(d)
        try await until("recognizer finished") { !d.isOn }
        XCTAssertEqual(box, "Keep these words")
        let closes = await e.closes
        XCTAssertEqual(closes, 1)
    }

    func testTheWordsAppearWhileSpeakingAndATapStops() async throws {
        let d = Dictation(ear: ear([("", "Can"), ("", "Can you"), ("Can you look", ""), ("Can you look", " at it")]))
        box = "Hi Alpha."
        XCTAssertFalse(d.isOn)
        start(d)
        XCTAssertTrue(d.isOn)
        try await until("the last words") { box == "Hi Alpha. Can you look at it" }
        XCTAssertEqual(cursor, (box as NSString).length)
        XCTAssertEqual(d.state, .listening)
        d.end()
        try await until("it is off") { !d.isOn }
        XCTAssertEqual(box, "Hi Alpha. Can you look at it", "what was said stays")
        XCTAssertNil(d.refusal)
    }

    func testTypingEndsItAndKeepsWhatIsThere() async throws {
        let d = Dictation(ear: ear([("", "Can you"), ("", "Can you see"), ("", "Can you see this"), ("Can you see this now", "")]))
        start(d)
        try await until("the first words") { box.hasPrefix("Can you") }
        box = "Could you"
        d.changed(to: box)
        try await until("it is off") { !d.isOn }
        try await Task.sleep(for: .milliseconds(60))
        XCTAssertEqual(box, "Could you", "no late word lands in what the person changed")
    }

    func testASentBoxStaysEmpty() async throws {
        let d = Dictation(ear: ear([("", "Send"), ("", "Send this"), ("Send this today", "")]))
        start(d)
        try await until("the first words") { box.hasPrefix("Send") }
        d.letGo(); d.end(); box = ""; d.changed(to: "")
        try await until("it is off") { !d.isOn }
        XCTAssertEqual(box, "")
    }

    func testACallEndsItWithTheWordsKept() async throws {
        let e = ear([("Can you call", "")])
        let d = Dictation(ear: e)
        start(d)
        try await until("the words") { box == "Can you call" }
        e.interrupt()
        try await until("it is off") { !d.isOn }
        XCTAssertEqual(box, "Can you call")
        XCTAssertNil(d.refusal)
        // And it can start again, after what is there.
        start(d)
        XCTAssertTrue(d.isOn)
        d.end()
        try await until("it is off again") { !d.isOn }
    }

    func testARefusalIsSaidOnceAndChangesNothing() async throws {
        box = "Hi"
        for r in [DictationRefusal.microphone, .language("Klingon"), .model, .busy] {
            let d = Dictation(ear: ScriptedEar(steps: [], refuses: r))
            start(d)
            try await until("it is off") { !d.isOn }
            XCTAssertEqual(d.refusal, r)
            XCTAssertFalse(r.title.isEmpty || r.text.isEmpty)
            XCTAssertEqual(box, "Hi")
        }
    }

    func testTheFirstTimeItSaysThatItFetchesTheLanguageAndCanBeStopped() async throws {
        let d = Dictation(ear: ScriptedEar(steps: [], fetches: true))
        start(d)
        try await until("it says so") { d.state == .getting }
        d.end()
        XCTAssertFalse(d.isOn, "a tap while it fetches is the end at once")
        XCTAssertNil(d.refusal)
    }

    private func sign(_ name: Notification.Name) { NotificationCenter.default.post(name: name, object: UIApplication.shared) }

    func testTheFirstSignOfLeavingTheAppEndsItWithTheWordsKept() async throws {
        let d = Dictation(ear: ear([("Can you call", "")]))
        start(d)
        try await until("the words") { box == "Can you call" }
        sign(UIApplication.willResignActiveNotification)
        XCTAssertEqual(d.state, .ending, "at once, not when the app is in the background")
        try await until("it is off") { !d.isOn }
        XCTAssertEqual(box, "Can you call")
        // Off, it hears of no leaving, and it can start again.
        sign(UIApplication.didEnterBackgroundNotification)
        start(d)
        try await until("it listens again") { d.state == .listening }
        d.end()
        try await until("it is off again") { !d.isOn }
    }

    func testTheSystemsQuestionForTheMicrophoneIsNoLeavingButTheBackgroundIs() async throws {
        let asked = ToldEar(), d = Dictation(ear: asked)
        start(d)
        try await until("it begins") { d.state == .getting }
        sign(UIApplication.willResignActiveNotification)
        XCTAssertTrue(d.isOn, "the question takes the app's front for a moment")
        sign(UIApplication.didEnterBackgroundNotification)
        XCTAssertFalse(d.isOn)
        try await until("the ear is told, so it opens no microphone") { asked.ended }
        XCTAssertNil(d.refusal)
    }
}

/// An ear that goes on beginning until it is told that nobody waits any more.
private final class ToldEar: DictationEar, @unchecked Sendable {
    private let lock = NSLock()
    private var told = false
    var ended: Bool { lock.withLock { told } }
    func begin(getting: @escaping @MainActor @Sendable () -> Void) async throws -> AsyncStream<DictationHeard> {
        await getting()
        while !ended { try? await Task.sleep(for: .milliseconds(5)) }
        throw CancellationError()
    }
    func end() async { lock.withLock { told = true } }
}

private actor FinishingEar: DictationEar {
    private(set) var closes = 0
    func begin(getting: @escaping @MainActor @Sendable () -> Void) async throws -> AsyncStream<DictationHeard> {
        AsyncStream { out in
            out.yield(.words(kept: "Keep these words", guess: ""))
            out.finish()
        }
    }
    func end() async { closes += 1 }
}
