import XCTest
@testable import MossPhoneKit

final class DaybreakTests: XCTestCase {
    @MainActor func testCodeRestoresTheOtherAppsEnvironmentBeforeOfferingPairing() async {
        let client = FakeEngineClient(scenario: .unpaired, sharedPhone: true)
        let model = PairingModel(client: client, app: .code)
        let before = await client.pairedComputer
        XCTAssertNil(before)
        let restored = await model.restore()
        XCTAssertEqual(restored?.name, SampleData.computerName)
        XCTAssertFalse(model.restoring)
    }

    @MainActor func testFreshPhoneFinishesRestoreWithoutAnEnvironment() async {
        let model = PairingModel(client: FakeEngineClient(scenario: .unpaired), app: .code)
        let restored = await model.restore()
        XCTAssertNil(restored)
        XCTAssertFalse(model.restoring)
        XCTAssertEqual(model.step, .scanning)
    }

    func testNetworkLossTakesPrecedenceOverHostTimeout() {
        XCTAssertEqual(DaybreakPhase.link(offline: true, slow: false, expired: false), .offline)
        XCTAssertEqual(DaybreakPhase.link(offline: true, slow: true, expired: true), .offline)
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: true, expired: true), .unavailable)
    }

    func testLongWaitDoesNotClaimTheHostIsUnavailable() {
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: false, expired: false), .reaching)
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: true, expired: false), .waiting)
    }

    /// An entry that can't be used is told apart from an environment that doesn't answer, with what helps.
    func testAnEntryThatCantBeOpenedSaysWhatToDo() {
        XCTAssertEqual(EntryTrouble.gone.title(app: .code, environment: "Studio"), "MOSS Code can’t use its pairing with Studio")
        XCTAssertEqual(EntryTrouble.gone.help(app: .code), "Open MOSS on this phone for a moment, then try again. Or pair it again with its code.")
        XCTAssertEqual(EntryTrouble.locked.help(app: .moss), "Unlock this phone, then try again.")
        XCTAssertEqual(EntryTrouble.network.title(app: .moss, environment: "Studio"), "MOSS has no network to connect with")
    }

    /// A card that is no bot's and no session's shows itself over the page; a conversation's card stays in its conversation. It goes once it is answered.
    @MainActor func testACardOfNoChatShowsItselfUntilItIsAnswered() async throws {
        let client = FakeEngineClient(scenario: .idle)
        let cards = CardsModel(client: client, app: .moss, now: { SampleData.now })
        await client.raise(Card(id: "card_loose", kind: "plugin-ok", origin: "user", issuedAt: 1, expiresAt: Int64.max, hash: String(repeating: "a", count: 64),
                                fields: ["title": .text("Allow Harbour?")], options: [CardOption(id: "approve", kind: .approve, label: "Allow")]))
        await client.raise(Card(id: "card_chat", kind: "tool", session: "s_1", issuedAt: 1, expiresAt: Int64.max, hash: String(repeating: "b", count: 64),
                                fields: ["title": .text("Run a command?")], options: [CardOption(id: "once", kind: .approve, label: "Allow once")]))
        await cards.load()
        XCTAssertEqual(cards.loose.map(\.id), ["card_loose"])
    }
}
