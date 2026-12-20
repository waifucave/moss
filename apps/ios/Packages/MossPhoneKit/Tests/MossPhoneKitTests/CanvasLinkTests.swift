import XCTest
@testable import MossPhoneKit

final class CanvasLinkTests: XCTestCase {
    func testLivePairsExtendTheSnapshotAndDisappearWithEitherEndpoint() throws {
        let wire = #"{"type":"session_link","ts":123,"from":{"end":"session","session":"s:a","kind":"coding"},"to":{"session":"s_b","kind":"agent"},"link":"message"}"#
        let pair = try XCTUnwrap(SessionConnection.live(wire))
        let another = try XCTUnwrap(SessionConnection.live(wire.replacingOccurrences(of: "s_b", with: "s_c")))
        var graph = CanvasLinks()
        graph.replace([pair])
        graph.received(another)
        graph.received(pair)
        XCTAssertEqual(graph.pairs, [pair, another])
        graph.remove("s_b")
        XCTAssertEqual(graph.pairs, [another])
        graph.remove("s:a")
        XCTAssertTrue(graph.pairs.isEmpty)
        graph.replace([another, another])
        XCTAssertEqual(graph.pairs, [another])
        graph.replace([])
        XCTAssertTrue(graph.pairs.isEmpty)
        XCTAssertNil(SessionConnection.live(wire.replacingOccurrences(of: "session_link", with: "session_changed")))
        XCTAssertNil(SessionConnection.live(wire.replacingOccurrences(of: "s_b", with: "bad id")))
        XCTAssertNil(SessionConnection.live(wire.replacingOccurrences(of: "s_b", with: "s:a")))
        XCTAssertNil(SessionConnection.live(#"{"type":"session_link","from":{"end":"user"},"to":{"session":"a"},"link":"message"}"#))
    }
}
