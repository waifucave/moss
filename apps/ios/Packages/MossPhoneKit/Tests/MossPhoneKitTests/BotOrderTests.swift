import XCTest
@testable import MossPhoneKit

/// The person's order of their bots: the shared cases, how the phone and its environment agree on it, and where a held bot lands.
@MainActor
final class BotOrderTests: XCTestCase {
    private struct Cases: Decodable {
        struct B: Decodable { let id: String, name: String, lastAt: Int64? }
        struct O: Decodable { let pinned: [String], others: [String]?
            var order: BotOrder { BotOrder(pinned: pinned, others: others) } }
        struct Arrange: Decodable { let what: String, order: O, pinned: [String], others: [String] }
        struct To: Decodable { let pinned: Bool, index: Int }
        struct Place: Decodable { let what: String, order: O, id: String, to: To, after: O }
        struct Pin: Decodable { let what: String, order: O, id: String, pinned: Bool, after: O }
        let bots: [B], arrange: [Arrange], place: [Place], pin: [Pin]
    }

    func testTheSharedCases() throws {
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: repoRoot().appendingPathComponent("packages/protocol/test/bot-order-cases.json")))
        let rows = cases.bots.map { b in
            BotRow(bot: Bot(id: b.id, name: b.name, mainSession: "s_" + b.id), summary: b.lastAt.map { BotSummary(id: b.id, last: .init(text: "x", from: .bot, at: $0), unread: false) }, statusLine: nil)
        }
        XCTAssertGreaterThan(cases.arrange.count + cases.place.count + cases.pin.count, 10)
        for c in cases.arrange {
            let got = c.order.order.arrange(rows)
            XCTAssertEqual(got.pinned.map(\.id), c.pinned, c.what); XCTAssertEqual(got.others.map(\.id), c.others, c.what)
        }
        for c in cases.place { XCTAssertEqual(c.order.order.placing(c.id, at: .init(pinned: c.to.pinned, index: c.to.index), among: rows), c.after.order, c.what) }
        for c in cases.pin { XCTAssertEqual(c.order.order.pinning(c.id, c.pinned, among: rows), c.after.order, c.what) }
    }

    private func settled(_ what: () async -> Bool) async -> Bool {
        for _ in 0..<200 { if await what() { return true }; try? await Task.sleep(for: .milliseconds(10)) }
        return false
    }
    private func ids(_ m: BotsListModel) -> [String] { (m.pinned + m.others).map(\.id) }

    func testAMovedBotStaysWhereItWasPutAlsoAfterARestartAndNothingJumps() async {
        let c = FakeEngineClient(), store = MemoryPinStore()
        let m = BotsListModel(client: c, store: store)
        await m.load()
        let before = ids(m), last = before.last!
        m.place(last, at: .init(pinned: false, index: 0))
        XCTAssertEqual(ids(m), [last] + before.dropLast(), "at once")
        let told = await settled { await c.keptOrder?.others?.first == last }
        XCTAssertTrue(told, "its environment keeps it")
        // A message in another conversation moves nothing.
        m.apply(.message(subject: m.others.last!.bot.mainSession, ChatMessage(id: "x", role: .bot, text: "New", at: .max / 2)))
        XCTAssertEqual(ids(m), [last] + before.dropLast())
        XCTAssertTrue(m.others.last!.unread, "but it shows")
        // The app again, and another phone of theirs.
        for store in [store, MemoryPinStore()] {
            let again = BotsListModel(client: c, store: store)
            await again.load()
            XCTAssertEqual(ids(again), [last] + before.dropLast())
        }
        // Moved at the desk: here too.
        m.apply(.botOrderChanged(BotOrder(pinned: [before[1]], others: before)))
        XCTAssertEqual(ids(m).first, before[1])
    }

    func testAnOlderEnvironmentLeavesTheOrderToThePhone() async {
        let c = FakeEngineClient(), store = MemoryPinStore(["pip"])
        await c.keepNoOrder()
        let m = BotsListModel(client: c, store: store)
        await m.load()
        let last = m.others.last!.id
        m.place(last, at: .init(pinned: true, index: 0))
        XCTAssertEqual(m.pinned.map(\.id), [last, "pip"])
        try? await Task.sleep(for: .milliseconds(50))
        let again = BotsListModel(client: c, store: store)
        await again.load()
        XCTAssertEqual(ids(again), ids(m)); XCTAssertNil(again.errorText)
    }

    func testPinsFromBeforeGoToTheEnvironmentOnceAndItsOwnOrderWins() async {
        let c = FakeEngineClient()
        let first = BotsListModel(client: c, store: MemoryPinStore(["pip", "alpha"]))
        await first.load()
        let kept = await c.keptOrder
        XCTAssertEqual(kept, BotOrder(pinned: ["pip", "alpha"]))
        // A second phone with pins of its own takes the environment's.
        let second = BotsListModel(client: c, store: MemoryPinStore(["luna"]))
        await second.load()
        XCTAssertEqual(second.pinned.map(\.id), ["pip", "alpha"])
    }

    func testAMoveMadeWhileTheEnvironmentIsAwayIsToldWhenItIsBack() async {
        let c = FakeEngineClient(), store = MemoryPinStore()
        let m = BotsListModel(client: c, store: store)
        await m.load()
        let last = m.others.last!.id
        await c.setFail(.init("away"))
        m.togglePin(last)
        let tried = await settled { await c.failNext == nil }
        XCTAssertTrue(tried)
        XCTAssertEqual(m.pinned.map(\.id), [last])
        await m.load()
        let kept = await c.keptOrder
        XCTAssertEqual(kept?.pinned, [last])
    }

    func testVoiceOversStepsCrossTheLine() async {
        let m = BotsListModel(client: FakeEngineClient(), store: MemoryPinStore(["pip", "alpha"]))
        await m.load()
        XCTAssertFalse(m.canStep("pip", by: -1)); XCTAssertFalse(m.canStep(m.others.last!.id, by: 1))
        m.step("pip", by: 1)
        XCTAssertEqual(m.pinned.map(\.id), ["alpha", "pip"])
        m.step("pip", by: 1)
        XCTAssertEqual(m.pinned.map(\.id), ["alpha"]); XCTAssertEqual(m.others.first?.id, "pip")
        m.step("pip", by: -1)
        XCTAssertEqual(m.pinned.map(\.id), ["alpha", "pip"])
    }

    func testWhereAHeldBotLands() {
        let p = RailPlaces(count: 5, pinned: 2)
        func at(_ from: Int, _ y: CGFloat) -> BotOrder.Place { p.landing(from: from, y: y).place }
        let mid = { p.middle($0, pinned: 2) }
        for i in 0..<5 { XCTAssertEqual(p.landing(from: i, y: mid(i)).at, i, "lifted, it is where it was") }
        XCTAssertEqual(at(2, mid(3) + 1), .init(pinned: false, index: 1))
        XCTAssertEqual(at(4, -50), .init(pinned: true, index: 0))
        XCTAssertEqual(at(3, mid(1) + 2), .init(pinned: true, index: 2), "over the line, last of the pinned")
        XCTAssertEqual(at(0, mid(2) - 2), .init(pinned: false, index: 0), "and the other way, first of the others")
        XCTAssertEqual(RailPlaces(count: 3, pinned: 0).landing(from: 2, y: -40).place, .init(pinned: false, index: 0), "nobody pinned: no line to cross")
        XCTAssertEqual(RailPlaces.drift(y: 300, top: 60, bottom: 600), 0)
        XCTAssertLessThan(RailPlaces.drift(y: 70, top: 60, bottom: 600), 0); XCTAssertGreaterThan(RailPlaces.drift(y: 590, top: 60, bottom: 600), 0)
    }
}
