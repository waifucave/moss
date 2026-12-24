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

    func testAnAgentsSessionIsListedOnceThePersonGaveItAPlace() {
        XCTAssertFalse(row("a", parent: "lead").isListed)
        XCTAssertTrue(row("a", parent: "lead", placed: true).isListed)
        XCTAssertNil(row("a", parent: "lead", placed: true).standsUnder)
        XCTAssertEqual(row("a", parent: "lead").standsUnder, "lead")
    }
}
