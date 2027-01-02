import SwiftUI
import UIKit
import XCTest
@testable import MossPhoneKit

/// Places that could end or hang the app: what arrives from outside, and what a view does while SwiftUI changes it.
@MainActor
final class AppEndingTests: XCTestCase {
    private func until(_ what: String, _ condition: @MainActor () -> Bool) async {
        for _ in 0..<200 {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(25))
        }
        XCTFail("timed out waiting for \(what)")
    }

    private func page<V: View>(_ view: V, size: CGSize = CGSize(width: 390, height: 600)) -> UIWindow {
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        return window
    }

    private func close(_ window: UIWindow) { window.isHidden = true; window.rootViewController = nil }

    // MARK: Numbers from outside

    func testABrowserCallWithANumberNoCountCanHoldIsAnswered() async throws {
        let backend = WebKitBrowserBackend()
        let tab = try await backend.openTab(html: "<button style='width:100px;height:100px'>b</button>")
        func devtools(_ method: String, _ params: [String: Any]) async throws {
            let json = String(decoding: try JSONSerialization.data(withJSONObject: params), as: UTF8.self)
            _ = try await backend.run(.devtools(method: method, paramsJSON: json), in: tab.id)
        }
        do {
            try await devtools("Page.navigateToHistoryEntry", ["entryId": 1e300])
            XCTFail("there is no such entry")
        } catch let e as PhoneBrowserError {
            XCTAssertEqual(e.message, "There is no such history entry.")
        }
        for count in [1e300, -1e300] {
            try await devtools("Input.dispatchMouseEvent", ["type": "mouseReleased", "x": 10, "y": 10, "button": "left", "clickCount": count])
        }
        await backend.abandon(tabs: [tab.id])
    }

    /// The system's own slider, given these steps, held the whole test run still (a CI run of 29 December): a reply's slider doesn't give them to it.
    func testAReplysSliderOfAMillionStepsIsDrawnAtOnce() async throws {
        let code = "root = Slider(\"v\", 0, 1000000, 1)"
        XCTAssertTrue(VisualLibrary.drawable(code))
        let block = try XCTUnwrap(Markdown.blocks("```openui-lang\n" + code + "\n```").first)
        let context = ReplyInterfaceContext(turn: ReplyTurn(), send: { _ in true })
        let began = Date()
        let window = page(visualSlot(code: code, block: block, messageID: "m1", context: context))
        defer { close(window) }
        func slider(in view: UIView) -> Bool { view is UISlider || String(describing: type(of: view)).contains("Slider") || view.subviews.contains { slider(in: $0) } }
        await until("the slider drawn") { window.layoutIfNeeded(); return slider(in: window) }
        let took = Date().timeIntervalSince(began)
        print("IW slider: a reply's million steps drawn in \(Int(took * 1000)) ms")
        XCTAssertLessThan(took, 5)
    }

    /// Past the marks the system would draw, the value is still put on the reply's step.
    func testAValueFromAFreeSliderIsPutOnItsStep() {
        XCTAssertEqual(StepSlider<EmptyView>.onStep(1234.4, in: 0...1_000_000, by: 1), 1234)
        XCTAssertEqual(StepSlider<EmptyView>.onStep(1260, in: 1000...100_000, by: 250), 1250)
        XCTAssertEqual(StepSlider<EmptyView>.onStep(999_999.9, in: 0...999_999.9, by: 1), 999_999.9)
    }

    // MARK: The keyboard of a watched screen and tab

    @Observable final class Held { var on = true }
    private struct KeysPage: View {
        let held: Held
        let screen: Bool
        var body: some View {
            VStack {
                Text(verbatim: held.on ? "on" : "off")
                if screen {
                    ScreenKeyboard(active: held.on, soft: true, onText: { _ in }, onDelete: {}, onKey: { _, _, _ in false }, onCancelKeys: {}).frame(width: 1, height: 1)
                } else {
                    TabKeyboard(active: held.on, onText: { _ in }, onReturn: {}, onBackspace: {}).frame(width: 1, height: 1)
                }
            }
        }
    }

    private func keys(in view: UIView) -> UIView? {
        if view is ScreenKeyboard.KeyView || view is TabKeyboard.KeyInputView { return view }
        return view.subviews.lazy.compactMap { self.keys(in: $0) }.first
    }

    private func letsGoOfTheKeys(screen: Bool) async throws {
        let held = Held()
        let window = page(KeysPage(held: held, screen: screen))
        defer { close(window) }
        let view = try XCTUnwrap(keys(in: window))
        await until("the keys taken") { view.isFirstResponder }
        for _ in 0..<3 {
            held.on = false
            await until("the keys let go") { !view.isFirstResponder }
            held.on = true
            await until("the keys taken again") { view.isFirstResponder }
        }
        // Off and on again before the page has answered: it ends as the last word says.
        held.on = false; window.layoutIfNeeded(); held.on = true
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(view.isFirstResponder)
    }

    /// A question opens over the page the moment the keys were asked for: they stay with the question's field.
    func testAWatchedTabsKeysAskedForTooLateAreNotTaken() async throws {
        let field = UITextField(), window = page(Text(verbatim: "page"))
        defer { close(window) }
        let keys = TabKeyboard.KeyInputView()
        for view in [field, keys] { window.addSubview(view) }
        keys.wants(true)
        keys.wants(false)
        XCTAssertTrue(field.becomeFirstResponder())
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(field.isFirstResponder)
        XCTAssertFalse(keys.isFirstResponder)
        keys.wants(true)
        await until("the keys taken once the question is gone") { keys.isFirstResponder }
    }

    func testAWatchedScreensKeysAreLetGoWhenControlEnds() async throws { try await letsGoOfTheKeys(screen: true) }
    func testAWatchedTabsKeysAreLetGoWhenItIsGivenBack() async throws { try await letsGoOfTheKeys(screen: false) }

    // MARK: The video decoder

    func testComingBackToTheFrontFromSeveralPlacesAtOnceKeepsTheDecoderWhole() async throws {
        let frames = try TabWatchTests.encodeSamples(frames: 1)
        let first = try XCTUnwrap(frames.first)
        let decoder = H264TabDecoder()
        for round in 0..<300 {
            let picture = await decoder.decode(annexB: first.data, key: true, timestampUs: Int64(round) * 1_000_000)
            XCTAssertNotNil(picture, "round \(round)")
            DispatchQueue.concurrentPerform(iterations: 8) { _ in decoder.reset() }
            XCTAssertTrue(decoder.needsKey)
        }
    }

    // MARK: A list that names a thing twice

    func testAListThatNamesASessionTwiceStillDrawsTheMap() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        let row = try XCTUnwrap(SampleData.sessions.first { $0.kind == "coding" || $0.kind == "agent" })
        await client.setSessions([row, row])
        let model = SessionsListModel(client: client)
        await model.load()
        XCTAssertEqual(model.sessions.count, 2)
        let window = page(SessionMap(sessions: model, client: client, open: { _ in }))
        defer { close(window) }
        try await Task.sleep(for: .milliseconds(200))
        window.layoutIfNeeded()
    }
}
