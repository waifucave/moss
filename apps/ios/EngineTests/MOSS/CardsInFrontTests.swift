import SwiftUI
import UIKit
import XCTest
@testable import MossPhoneKit

/// Whether the app is in front is said to the cards by the app alone. A screen in a window of its own knows only of itself: whether it stands
/// there, comes or goes, the cards on every screen go on taking a yes.
final class CardsInFrontTests: XCTestCase {
    @MainActor
    func testNoScreenOfTheCardsSaysForTheOthersThatTheAppIsNotInFront() async throws {
        let client = FakeEngineClient(scenario: .idle)
        let cards = CardsModel(client: client, app: .moss, now: { SampleData.now }, settleWait: .milliseconds(10))
        await cards.load()
        let card = try XCTUnwrap(cards.cards.first { $0.cutFields.isEmpty && $0.broken == nil })
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        func show(_ view: some View) -> UIWindow {
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: view)
            window.isHidden = false
            return window
        }
        let stays = show(NotificationsSheet(cards: cards, notices: NoticesModel(client: client), bot: { _ in nil }, onDone: {}))
        defer { stays.isHidden = true }
        try await Task.sleep(for: .seconds(1))
        XCTAssertTrue(cards.appActive, "one screen")
        let bots = try await client.bots()
        let bot = try XCTUnwrap(bots.first)
        var goes: UIWindow? = show(ConversationScreen(model: ConversationModel(source: .bot(bot), client: client), cards: cards))
        try await Task.sleep(for: .seconds(1))
        goes?.isHidden = true
        try await Task.sleep(for: .seconds(1))
        goes?.rootViewController = nil; goes = nil
        try await Task.sleep(for: .seconds(1))
        XCTAssertTrue(cards.appActive, "another came and went")

        // Seen on a place of its own, frame by frame, as a screen reports it.
        func frame() { if let t = cards.frameRequest["here"] { cards.framePresented("here", ticket: t) } }
        func seen() { cards.sighted(card, on: "here"); frame() }
        cards.surface("here", inFront: true)
        cards.layout("here", CardsModel.SurfaceLayout(contentSize: CGSize(width: 1, height: 1), visible: CGRect(x: 0, y: 0, width: 1, height: 1)), userScrolling: false)
        frame(); seen()
        XCTAssertTrue(cards.mayAnswer(card), cards.waitReason(card) ?? "")
    }

    /// The app's own word still rules: put away, nothing on a card counts; back, it does.
    @MainActor
    func testACardOfAnAppInTheBackgroundTakesNoYes() async throws {
        let client = FakeEngineClient(scenario: .idle)
        let cards = CardsModel(client: client, app: .moss, now: { SampleData.now }, settleWait: .milliseconds(10))
        await cards.load()
        let card = try XCTUnwrap(cards.cards.first { $0.cutFields.isEmpty && $0.broken == nil })
        func frame() { if let t = cards.frameRequest["here"] { cards.framePresented("here", ticket: t) } }
        func seen() { cards.sighted(card, on: "here"); frame() }
        cards.setAppActive(false)
        cards.surface("here", inFront: true)
        cards.layout("here", CardsModel.SurfaceLayout(contentSize: CGSize(width: 1, height: 1), visible: CGRect(x: 0, y: 0, width: 1, height: 1)), userScrolling: false)
        frame(); seen()
        XCTAssertFalse(cards.mayAnswer(card), "in the background")
        cards.setAppActive(true); frame()
        cards.surface("here", inFront: false); seen()
        XCTAssertFalse(cards.mayAnswer(card), "covered")
        cards.surface("here", inFront: true); frame(); seen()
        XCTAssertTrue(cards.mayAnswer(card), cards.waitReason(card) ?? "")
    }
}
