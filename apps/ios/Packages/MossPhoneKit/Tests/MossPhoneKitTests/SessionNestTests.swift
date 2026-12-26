import XCTest
@testable import MossPhoneKit

final class SessionNestTests: XCTestCase {
    private func row(_ id: String, parent: String? = nil, placed: Bool? = nil, under: String? = nil, pinned: Bool? = nil) -> SessionRow {
        SessionRow(id: id, parent: parent, computer: "Studio", title: id, status: .idle, startedAt: 0, updatedAt: 0, pinned: pinned, placed: placed, under: under)
    }
    private func drawn(_ rows: [SessionRow]) -> [String] {
        let nest = SessionNest(rows)
        return nest.opened(nest.tops).map { String(repeating: "  ", count: nest.depth($0)) + $0.id }
    }

    func testASessionStandsWhereThePersonPutIt() {
        XCTAssertEqual(drawn([row("a"), row("b", placed: true, under: "c"), row("c"), row("d", placed: true, under: "b")]), ["a", "c", "  b", "    d"])
        // Its upper one gone from the list, pinned, or in a round: at the top level, never out of sight.
        XCTAssertEqual(drawn([row("b", placed: true, under: "gone"), row("c"), row("p", placed: true, under: "c", pinned: true)]), ["b", "c", "p"])
        XCTAssertEqual(drawn([row("a", placed: true, under: "b"), row("b", placed: true, under: "a"), row("c", placed: true, under: "a")]), ["a", "b", "c"])
    }

    func testItCanStandUnderAnyListedSessionButThoseBelowIt() {
        let rows = [row("a"), row("b", placed: true, under: "a"), row("c", placed: true, under: "b"), row("d"), row("begun", parent: "d")]
        func places(_ id: String) -> [String] { SessionNest.places(for: rows.first { $0.id == id }!, in: rows).map(\.id).sorted() }
        XCTAssertEqual(places("a"), ["d"])
        XCTAssertEqual(places("c"), ["a", "b", "d"])
        XCTAssertEqual(places("begun"), ["a", "b", "c", "d"])
        XCTAssertEqual(["a", "c", "begun"].map { id in SessionNest.upper(of: rows.first { $0.id == id }!, in: rows)?.id }, [nil, "b", "d"])
    }

    func testWhatIsSentToPutItThere() throws {
        func sent(_ edit: SessionEdit) throws -> String { String(decoding: try JSONEncoder().encode(edit), as: UTF8.self) }
        XCTAssertEqual(try sent(.under("c2")), #"{"under":"c2"}"#)
        XCTAssertEqual(try sent(.under(nil)), #"{"under":null}"#)
    }

    @MainActor func testPutUnderAnotherAndBackTheListShowsIt() async throws {
        let model = SessionsListModel(client: FakeEngineClient(scenario: .nested))
        await model.load()
        func depth(_ id: String) -> Int { let nest = SessionNest(model.rows); return nest.depth(model.rows.first { $0.id == id }!) }
        XCTAssertEqual(["c2", "c3", "c4"].map(depth), [0, 1, 2])
        try await model.organize("c4", .under(nil))
        await model.load()
        XCTAssertEqual(depth("c4"), 0)
        try await model.organize("c4", .under("c1"))
        await model.load()
        XCTAssertEqual(depth("c4"), 1)
    }

    @MainActor func testASessionStandsUnderTheOneThatStartedItABotsOwnToo() async throws {
        let model = SessionsListModel(client: FakeEngineClient(scenario: .nested))
        await model.load()
        func started(_ id: String, kind: String = "coding", bot: String? = nil, by: String? = nil) -> SessionRow {
            SessionRow(id: id, kind: kind, bot: bot, computer: "Studio", title: id, status: .idle, startedAt: 0, updatedAt: 0, root: "home/Studio/shop", startedBy: by)
        }
        for row in [started("mine"), started("own", by: "mine"), started("bots", kind: "agent", bot: "alpha"), started("tests", by: "bots"), started("idle", kind: "agent", bot: "alpha")] { model.apply(.sessionChanged(row)) }
        let shop = model.groups.first { $0.project == "shop" }!.sessions, nest = SessionNest(shop)
        // A bot's session with nothing under it is seen with its bot.
        XCTAssertEqual(Set(shop.map(\.id)), ["mine", "own", "bots", "tests"])
        XCTAssertEqual(["mine", "own", "bots", "tests"].map { id in nest.depth(shop.first { $0.id == id }!) }, [0, 1, 0, 1])
        XCTAssertEqual(SessionNest.upper(of: shop.first { $0.id == "tests" }!, in: model.rows)?.id, "bots")
    }

    func testAnAgentsSessionIsListedOnceThePersonGaveItAPlace() {
        XCTAssertFalse(row("a", parent: "lead").isListed)
        XCTAssertTrue(row("a", parent: "lead", placed: true).isListed)
        XCTAssertNil(row("a", parent: "lead", placed: true).standsUnder)
        XCTAssertEqual(row("a", parent: "lead").standsUnder, "lead")
    }
}
