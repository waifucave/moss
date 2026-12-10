import XCTest
@testable import MossPhoneKit

/// The `browser.phone` messages on a fake link: requests answered, the held event, and long messages cut and put back together.
final class PhoneBrowserServerTests: XCTestCase {
    final class Wire: @unchecked Sendable {
        private let lock = NSLock()
        private var sent: [String] = []
        func write(_ s: String) { lock.withLock { sent.append(s) } }
        var messages: [[String: Any]] { lock.withLock { sent.compactMap { (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any] } } }
        var raw: [String] { lock.withLock { sent } }
    }

    func server(_ backend: PhoneBrowserBackend, _ wire: Wire) -> PhoneBrowserServer {
        PhoneBrowserServer(backend: backend, computer: "Sam-phone") { wire.write($0) }
    }

    func until(_ what: String, _ f: () -> Bool) async {
        for _ in 0..<200 { if f() { return }; try? await Task.sleep(for: .milliseconds(25)) }
        XCTFail("timed out waiting for \(what)")
    }

    func testOpeningATabUsesTheEnginesIdAndAnswersATabView() async throws {
        let wire = Wire()
        let s = server(FakePhoneBrowserBackend(), wire)
        await s.receive(#"{"id":7,"method":"tab.open","params":{"id":"tab_9","owner":{"kind":"bot","bot":"alpha"},"url":"https://example.com/a"}}"#)
        let r = try XCTUnwrap(wire.messages.first { ($0["id"] as? Int) == 7 })
        XCTAssertEqual(r["ok"] as? Bool, true)
        let tab = try XCTUnwrap(r["value"] as? [String: Any])
        XCTAssertEqual(tab["id"] as? String, "tab_9")
        XCTAssertEqual(tab["computer"] as? String, "Sam-phone")
        XCTAssertEqual((tab["owner"] as? [String: Any])?["bot"] as? String, "alpha")
        XCTAssertEqual(tab["url"] as? String, "https://example.com/a")
        XCTAssertEqual(tab["heldByUser"] as? Bool, false)
        XCTAssertEqual((tab["viewport"] as? [String: Any])?["width"] as? Int, 390)
        // tab.list shows it.
        await s.receive(#"{"id":8,"method":"tab.list","params":{}}"#)
        let list = try XCTUnwrap(wire.messages.first { ($0["id"] as? Int) == 8 }?["value"] as? [String: Any])
        XCTAssertEqual((list["tabs"] as? [[String: Any]])?.map { $0["id"] as? String }, ["tab_9"])
    }

    func testARefusedRequestAnswersAKnownErrorCode() async throws {
        let wire = Wire()
        let s = server(FakePhoneBrowserBackend(), wire)
        await s.receive(#"{"id":1,"method":"tab.open","params":{"id":"t","owner":{"kind":"user"},"url":"file:///etc/hosts"}}"#)
        await s.receive(#"{"id":2,"method":"tab.command","params":{"id":"nope","command":{"kind":"close"}}}"#)
        await s.receive(#"{"id":3,"method":"tab.command","params":{"id":"t","command":{"kind":"stream","stream":"x","on":true}}}"#)
        await s.receive(#"{"id":4,"method":"tab.zap","params":{}}"#)
        func err(_ id: Int) -> [String: Any]? { wire.messages.first { ($0["id"] as? Int) == id }?["error"] as? [String: Any] }
        XCTAssertEqual(err(1)?["code"] as? String, "url_refused")
        XCTAssertEqual(err(2)?["code"] as? String, "no_tab")
        XCTAssertEqual(err(3)?["code"] as? String, "no_tab", "no such tab here: the command is never reached")
        XCTAssertEqual(err(4)?["code"] as? String, "method_refused")
        XCTAssertEqual(wire.messages.filter { $0["ok"] as? Bool == false }.count, 4)
    }

    func testTheHeldEventAndAHeldTabsRefusal() async throws {
        let wire = Wire()
        let backend = FakePhoneBrowserBackend()
        let s = server(backend, wire)
        await s.start()
        await s.receive(#"{"id":1,"method":"tab.open","params":{"id":"t1","owner":{"kind":"user"}}}"#)
        try await Task.sleep(for: .milliseconds(100))
        await backend.setHeld(true, tab: "t1")
        await until("tab.held true") { wire.messages.contains { $0["ev"] as? String == "tab.held" && $0["held"] as? Bool == true && $0["id"] as? String == "t1" } }
        await s.receive(#"{"id":2,"method":"tab.command","params":{"id":"t1","command":{"kind":"navigate","url":"https://example.com/"}}}"#)
        let refused = try XCTUnwrap(wire.messages.first { ($0["id"] as? Int) == 2 }?["error"] as? [String: Any])
        XCTAssertEqual(refused["code"] as? String, "held")
        await backend.setHeld(false, tab: "t1")
        await until("tab.held false") { wire.messages.contains { $0["ev"] as? String == "tab.held" && $0["held"] as? Bool == false } }
        await s.receive(#"{"id":3,"method":"tab.command","params":{"id":"t1","command":{"kind":"close"}}}"#)
        await until("tab.closed") { wire.messages.contains { $0["ev"] as? String == "tab.closed" && $0["id"] as? String == "t1" } }
        await s.stop()
    }

    func testALongRequestComesInPiecesAndALongAnswerGoesOutInPieces() async throws {
        let wire = Wire()
        let s = server(FakePhoneBrowserBackend(), wire)
        // A request cut in three by the engine, put back together here.
        let url = "https://example.com/" + String(repeating: "a", count: 3000)
        let whole = #"{"id":5,"method":"tab.open","params":{"id":"big","owner":{"kind":"user"},"url":"\#(url)"}}"#
        let n = whole.count / 3 + 1
        var pieces: [String] = []
        var i = whole.startIndex
        while i < whole.endIndex { let j = whole.index(i, offsetBy: n, limitedBy: whole.endIndex) ?? whole.endIndex; pieces.append(String(whole[i..<j])); i = j }
        for (k, p) in pieces.enumerated() {
            let part = String(decoding: try JSONSerialization.data(withJSONObject: ["part": k, "of": pieces.count, "data": p]), as: UTF8.self)
            await s.receive(part)
        }
        let r = try XCTUnwrap(wire.messages.first { ($0["id"] as? Int) == 5 })
        XCTAssertEqual(r["ok"] as? Bool, true)
        XCTAssertEqual((r["value"] as? [String: Any])?["id"] as? String, "big")
        // An out-of-order piece is dropped, and nothing is answered for it.
        let before = wire.raw.count
        await s.receive(#"{"part":1,"of":2,"data":"x"}"#)
        XCTAssertEqual(wire.raw.count, before)
        // An answer over the frame size goes out in pieces that put the text back.
        let big = #"{"id":1,"ok":true,"value":""# + String(repeating: "é", count: 400_000) + #""}"#
        let out = PhoneBrowserServer.pieces(of: big)
        XCTAssertGreaterThan(out.count, 1)
        XCTAssertTrue(out.allSatisfy { $0.utf8.count <= PhoneBrowserServer.frameBytes })
        var joined = ""
        for (k, o) in out.enumerated() {
            let m = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(o.utf8)) as? [String: Any])
            XCTAssertEqual(m["part"] as? Int, k)
            XCTAssertEqual(m["of"] as? Int, out.count)
            joined += m["data"] as? String ?? ""
        }
        XCTAssertEqual(joined, big)
        XCTAssertEqual(PhoneBrowserServer.pieces(of: "{}"), ["{}"])
    }

    func testTheTabsComputerNameIsOneTheEngineTakes() {
        XCTAssertEqual(PhoneBrowserServer.computerName("iPhone test"), "iPhone-test")
        XCTAssertEqual(PhoneBrowserServer.computerName("Sam's iPhone"), "Sam-s-iPhone")
        XCTAssertEqual(PhoneBrowserServer.computerName("  "), "phone")
        XCTAssertEqual(PhoneBrowserServer.computerName(String(repeating: "a", count: 90)).count, 63)
    }

    func testTheErrorCodesAreTheEnginesKnownOnes() {
        for (mine, wire) in [("held", "held"), ("no_tab", "no_tab"), ("bad_url", "url_refused"), ("secure", "method_refused"), ("gone", "app_failed"), ("timeout", "app_failed")] {
            XCTAssertEqual(PhoneBrowserServer.wireCode(mine), wire, mine)
        }
    }
}
