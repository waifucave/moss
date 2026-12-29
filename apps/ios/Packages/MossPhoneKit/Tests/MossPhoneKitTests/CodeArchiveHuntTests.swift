import XCTest
@testable import MossPhoneKit

/// Earlier conversations, a page of them read again after a step into one and back.
@MainActor
final class CodeArchiveHuntTests: XCTestCase {
    func testAPageReadAgainIsNotListedTwice() {
        func row(_ id: String) -> SessionArchive.Row { .init(id: id, title: id, project: "shop", messages: 1) }
        let first = [row("a"), row("b")], second = [row("b"), row("c")]
        let listed = [SessionArchive.Row]().adding(first).adding(second)
        XCTAssertEqual(listed.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(listed.adding(second).map(\.id), ["a", "b", "c"])
    }
}
