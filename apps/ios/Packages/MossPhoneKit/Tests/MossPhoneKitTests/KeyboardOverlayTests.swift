import XCTest
import SwiftUI
@testable import MossPhoneKit

/// The menu over the keys, without a keyboard: nothing to lay it into means no window, and a tap handed on finds its row.
@MainActor
final class KeyboardOverlayTests: XCTestCase {
    func testWithNoKeyboardWindowKnownThereIsNone() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.isHidden = false
        XCTAssertFalse(KeyboardOverlay.shared.isReady)
        XCTAssertNil(KeyboardOverlay.shared.window(over: window))
    }

    func testATapHandedToTheCardPressesTheRowDrawnThere() throws {
        let presses = CardPresses()
        var chosen: [String] = []
        let offers = ComposerOffers(pictures: true, commands: [PluginCommand(id: "a", title: "Daily summary")])
        let card = CodeAttachmentCard(offers: offers, cameraAvailable: false, showsPlugins: .constant(true),
                                      camera: {}, photos: {}, files: {}, command: { chosen.append($0.title) }, choose: { _ in })
            .environment(\.cardPresses, presses).coordinateSpace(.named(CardPresses.space))
        let host = UIHostingController(rootView: card)
        host.safeAreaRegions = []
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: CodeAttachmentCard.width, height: 400))
        window.rootViewController = host
        window.isHidden = false
        window.layoutIfNeeded()
        let end = Date().addingTimeInterval(5)
        while presses.rows.count < 2, Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
        let rows = presses.rows.values.map(\.frame).sorted { $0.minY < $1.minY }
        XCTAssertEqual(rows.count, 2, "Back and the one plugin")
        XCTAssertEqual(rows.map(\.height), [68, 68])
        XCTAssertEqual(rows.map(\.width), [320, 320])
        let plugin = try XCTUnwrap(rows.last)
        presses.press(at: CGPoint(x: plugin.midX, y: plugin.midY))
        XCTAssertEqual(chosen, ["Daily summary"])
        presses.press(at: CGPoint(x: -20, y: -20))
        XCTAssertEqual(chosen.count, 1, "beside every row nothing is pressed")
    }
}
