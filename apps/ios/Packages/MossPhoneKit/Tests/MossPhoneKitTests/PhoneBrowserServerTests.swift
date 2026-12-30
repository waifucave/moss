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

    func until(_ what: String, _ condition: @MainActor () async -> Bool) async {
        for _ in 0..<200 { if await condition() { return }; try? await Task.sleep(for: .milliseconds(25)) }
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

    func testBlankTabThenBackgroundAndBackOnTheSameLink() async throws {
        let wire = Wire()
        let server = server(FakePhoneBrowserBackend(), wire)
        await server.receive(#"{"id":1,"method":"tab.open","params":{"id":"t"}}"#)
        XCTAssertEqual((wire.messages.last?["value"] as? [String: Any])?["url"] as? String, "about:blank")
        await server.inFront(false)
        await server.receive(#"{"id":2,"method":"tab.list"}"#)
        XCTAssertEqual((wire.messages.last?["error"] as? [String: Any])?["code"] as? String, "no_app")
        await server.inFront(true)
        await server.receive(#"{"id":3,"method":"tab.list"}"#)
        XCTAssertEqual(wire.messages.last?["ok"] as? Bool, true)
        XCTAssertEqual(wire.messages.compactMap { $0["ev"] as? String }, ["ready", "ready"])
    }

    /// A page busy with itself for twenty seconds, on a real web view, and the requests taken as the client takes them from the link.
    @MainActor
    func testAPageWhoseScriptDoesntEndHoldsUpNoOtherTabAndCanBeClosedAtOnce() async throws {
        let wire = Wire()
        let s = server(WebKitBrowserBackend(), wire)
        let (requests, link) = AsyncStream<String>.makeStream()
        let taking = Task { for await r in requests { await s.take(r) } }
        defer { link.finish(); taking.cancel() }
        func answer(_ id: Int) -> [String: Any]? { wire.messages.first { ($0["id"] as? Int) == id } }
        link.yield(#"{"id":1,"method":"tab.open","params":{"id":"busy"}}"#)
        await until("the tab") { answer(1) != nil }
        link.yield(#"{"id":2,"method":"tab.command","params":{"id":"busy","command":{"kind":"cdp","method":"Runtime.evaluate","params":{"expression":"(() => { const end = Date.now() + 20000; while (Date.now() < end) {} return 1; })()"}}}}"#)
        // One more for the same tab waits its turn behind it.
        link.yield(#"{"id":3,"method":"tab.command","params":{"id":"busy","command":{"kind":"cdp","method":"Page.getFrameTree"}}}"#)
        try await Task.sleep(for: .seconds(1))
        let asked = Date()
        link.yield(#"{"id":4,"method":"tab.open","params":{"id":"next"}}"#)
        link.yield(#"{"id":5,"method":"tab.command","params":{"id":"next","command":{"kind":"cdp","method":"Runtime.evaluate","params":{"expression":"6 * 7"}}}}"#)
        link.yield(#"{"id":6,"method":"tab.list","params":{}}"#)
        for _ in 0..<400 where answer(5) == nil { try await Task.sleep(for: .milliseconds(25)) }
        XCTAssertEqual(((answer(5)?["value"] as? [String: Any])?["result"] as? [String: Any])?["value"] as? Int, 42, "the other tab's page answers")
        XCTAssertEqual(((answer(6)?["value"] as? [String: Any])?["tabs"] as? [Any])?.count, 2)
        XCTAssertNil(answer(2), "the busy page is still at it")
        XCTAssertNil(answer(3), "a tab's requests keep their order")
        link.yield(#"{"id":7,"method":"tab.command","params":{"id":"busy","command":{"kind":"close"}}}"#)
        await until("the busy tab closed, and what waited on it told") { answer(7) != nil && answer(2) != nil && answer(3) != nil }
        XCTAssertEqual(answer(7)?["ok"] as? Bool, true)
        XCTAssertEqual((answer(2)?["error"] as? [String: Any])?["code"] as? String, "tab_closed")
        XCTAssertEqual((answer(2)?["error"] as? [String: Any])?["message"] as? String, "The tab was closed before this was done.")
        XCTAssertEqual((answer(3)?["error"] as? [String: Any])?["code"] as? String, "no_tab")
        XCTAssertLessThan(Date().timeIntervalSince(asked), 15, "nobody waited for the busy page")
    }

    /// Asked at the priority the app reads its link at.
    @MainActor
    private func ask(_ s: PhoneBrowserServer, _ text: String) { Task(executorPreference: OwnQueue.browser, priority: .userInitiated) { await s.take(text) } }
    private func evaluate(_ id: Int, _ script: String) -> String { #"{"id":\#(id),"method":"tab.command","params":{"id":"a","command":{"kind":"cdp","method":"Runtime.evaluate","params":{"expression":"\#(script)"}}}}"# }

    /// Requests and a page's script are answered and a tab closes with none of Swift's shared threads free: the browser has a queue of its own.
    /// The limit: a page to load waits. The system asks whether it may open, is told at once, and then waits for those threads itself, in an open tab
    /// too; it loads when they are free.
    @MainActor
    func testThePhonesTabsAnswerWhileTheSystemHoldsEveryOneOfSwiftsThreads() {
        let wire = Wire()
        let backend = WebKitBrowserBackend()
        let s = server(backend, wire)
        func answer(_ id: Int) -> [String: Any]? { wire.messages.first { ($0["id"] as? Int) == id } }
        ask(s, #"{"id":1,"method":"tab.open","params":{"id":"a"}}"#)
        // Its page has answered once: the system's web program runs.
        ask(s, evaluate(2, "1"))
        XCTAssertTrue(ThreadsWaiting.main(35) { answer(2) != nil })
        var open: PhoneTab?
        Task(priority: .userInitiated) { @MainActor in open = try? await backend.openTab(html: "<title>Harbour</title>A walk") }
        XCTAssertTrue(ThreadsWaiting.main(35) { open != nil }, backend.howFar)
        guard let shown = open.flatMap({ backend.tabs[$0.id] }) else { return }
        var loaded: Result<Void, Error>?
        ThreadsWaiting().during {
            ask(s, evaluate(3, "6 * 7"))
            ask(s, #"{"id":4,"method":"tab.command","params":{"id":"a","command":{"kind":"cdp","method":"Page.getFrameTree"}}}"#)
            XCTAssertTrue(ThreadsWaiting.main(35) { answer(3) != nil && answer(4) != nil }, "a request, and the one behind it")
            XCTAssertEqual(((answer(3)?["value"] as? [String: Any])?["result"] as? [String: Any])?["value"] as? Int, 42)
            Task(executorPreference: OwnQueue.browser, priority: .userInitiated) { @MainActor in
                do { loaded = .success(try await backend.load(shown) { $0.loadHTMLString("<title>Market</title>Back", baseURL: URL(string: "https://example.com/")) }) } catch { loaded = .failure(error) }
            }
            ask(s, #"{"id":5,"method":"tab.command","params":{"id":"a","command":{"kind":"close"}}}"#)
            XCTAssertTrue(ThreadsWaiting.main(10) { answer(5) != nil }, "it closes")
        }
        XCTAssertTrue(ThreadsWaiting.main(35) { loaded != nil }, "the page asked for meanwhile, once the threads are free")
        if case .failure(let error) = loaded { XCTFail("\(error); \(backend.howFar)") }
    }

    @MainActor
    func testAPageThatDoesntAnswerIsGivenUpOnWhileTheSystemHoldsEveryOneOfSwiftsThreads() {
        let wire = Wire()
        let s = server(WebKitBrowserBackend(answerLimit: .seconds(2)), wire)
        func answer(_ id: Int) -> [String: Any]? { wire.messages.first { ($0["id"] as? Int) == id } }
        ask(s, #"{"id":1,"method":"tab.open","params":{"id":"a"}}"#)
        XCTAssertTrue(ThreadsWaiting.main(35) { answer(1) != nil })
        ThreadsWaiting().during {
            ask(s, evaluate(2, "(() => { const end = Date.now() + 6000; while (Date.now() < end) {} return 1; })()"))
            XCTAssertTrue(ThreadsWaiting.main(35) { answer(2) != nil })
            XCTAssertEqual((answer(2)?["error"] as? [String: Any])?["message"] as? String, PhoneBrowserError.stuck.message)
        }
    }

    @MainActor
    func testAnOldStreamsAnswersDontReachTheNextOne() async throws {
        let wire = Wire()
        let backend = WebKitBrowserBackend()
        let s = server(backend, wire)
        await s.receive(#"{"id":1,"method":"tab.open","params":{"id":"busy"}}"#)
        let late = await s.take(#"{"id":2,"method":"tab.command","params":{"id":"busy","command":{"kind":"cdp","method":"Runtime.evaluate","params":{"expression":"(() => { const end = Date.now() + 10000; while (Date.now() < end) {} return 1; })()"}}}}"#)
        try await Task.sleep(for: .seconds(1))
        await s.streamEnded()
        await late?.value
        XCTAssertFalse(wire.messages.contains { ($0["id"] as? Int) == 2 })
        let left = await backend.listTabs()
        XCTAssertTrue(left.isEmpty)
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
        // The engine asked for this close: its answer is what it needs, and the tab is gone. It isn't told "closed" besides.
        XCTAssertEqual(wire.messages.first { ($0["id"] as? Int) == 3 }?["ok"] as? Bool, true)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(wire.messages.contains { $0["ev"] as? String == "tab.closed" })
        let left = await backend.listTabs()
        XCTAssertTrue(left.isEmpty)
        await s.stop()
    }

    func testATabThePersonClosesIsToldToTheComputer() async throws {
        let wire = Wire()
        let backend = FakePhoneBrowserBackend()
        let s = server(backend, wire)
        await s.start()
        await s.receive(#"{"id":1,"method":"tab.open","params":{"id":"t1","owner":{"kind":"bot","bot":"alpha"}}}"#)
        try await Task.sleep(for: .milliseconds(100))
        // Not by the engine's close command: the person's sheet closes the tab.
        try await backend.closeTab(id: "t1")
        await until("tab.closed") { wire.messages.contains { $0["ev"] as? String == "tab.closed" && $0["id"] as? String == "t1" && $0["by"] as? String == "user" } }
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
        let out = try XCTUnwrap(PhoneBrowserServer.pieces(of: big))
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

    /// Every piece as written is within the frame size, in order, and they put the text back.
    private func assertCutWell(_ text: String, file: StaticString = #filePath, line: UInt = #line) throws {
        let out = try XCTUnwrap(PhoneBrowserServer.pieces(of: text), file: file, line: line)
        XCTAssertGreaterThan(out.count, 1, file: file, line: line)
        XCTAssertTrue(out.allSatisfy { $0.utf8.count <= PhoneBrowserServer.frameBytes }, "a piece is over the engine's frame size", file: file, line: line)
        var joined = ""
        for (k, o) in out.enumerated() {
            let m = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(o.utf8)) as? [String: Any], file: file, line: line)
            XCTAssertEqual(m["part"] as? Int, k, file: file, line: line)
            joined += m["data"] as? String ?? ""
        }
        XCTAssertEqual(joined, text, file: file, line: line)
    }

    func testPiecesAreCutByTheBytesTheyTakeNotByCharacters() throws {
        // Clusters of many scalars and bytes: Hindi conjuncts, Thai with marks, a ZWJ family (25 bytes a Character).
        try assertCutWell(String(repeating: "\u{915}\u{94D}\u{937}\u{93F}", count: 150_000))
        try assertCutWell(String(repeating: "\u{E01}\u{E49}\u{E33}", count: 150_000))
        try assertCutWell(String(repeating: "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}", count: 50_000))
        // Text that grows when escaped: quotes, backslashes and control characters.
        try assertCutWell(String(repeating: "\"\\\u{1}", count: 200_000))
        try assertCutWell(String(repeating: "\u{2028}", count: 200_000))
    }

    func testAnAnswerTooLargeToSendIsAnErrorAnswerAndAFailedPieceEndsTheAnswerWithAnError() async throws {
        let wire = Wire()
        let s = server(FakePhoneBrowserBackend(), wire)
        // Over 8 MiB: no pieces, a plain error for that ask.
        await s.reply(["id": 5, "ok": true, "value": String(repeating: "a", count: (8 << 20) + 10)], id: 5)
        let r = try XCTUnwrap(wire.messages.first)
        XCTAssertEqual(r["id"] as? Int, 5)
        XCTAssertEqual(r["ok"] as? Bool, false)
        XCTAssertEqual((r["error"] as? [String: Any])?["code"] as? String, "app_failed")
        XCTAssertEqual(wire.raw.count, 1)
        XCTAssertNil(PhoneBrowserServer.pieces(of: String(repeating: "a", count: (8 << 20) + 1)))

        // A middle piece fails to go: the answer ends with an error instead of being left half sent.
        final class Flaky: @unchecked Sendable {
            let lock = NSLock(); var calls = 0; var sent: [String] = []
            func write(_ s: String) throws {
                try lock.withLock { calls += 1; if calls == 2 { throw PhoneBrowserError("x", "link") }; sent.append(s) }
            }
        }
        let flaky = Flaky()
        let s2 = PhoneBrowserServer(backend: FakePhoneBrowserBackend(), computer: "phone") { try flaky.write($0) }
        await s2.reply(["id": 6, "ok": true, "value": String(repeating: "b", count: 1_300_000)], id: 6)
        let sent = flaky.lock.withLock { flaky.sent }
        XCTAssertEqual(sent.count, 2, "the first piece, then the error")
        let last = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent[1].utf8)) as? [String: Any])
        XCTAssertEqual(last["id"] as? Int, 6)
        XCTAssertEqual(last["ok"] as? Bool, false)
    }

    func testADuplicateTabIdFailsAndLeavesTheTabsOwnerAndAHeldTabIsNotClosed() async throws {
        let wire = Wire()
        let backend = FakePhoneBrowserBackend()
        let s = server(backend, wire)
        await s.receive(#"{"id":1,"method":"tab.open","params":{"id":"t","owner":{"kind":"bot","bot":"alpha"}}}"#)
        await s.receive(#"{"id":2,"method":"tab.open","params":{"id":"t","owner":{"kind":"session","session":"s1"}}}"#)
        func reply(_ id: Int) -> [String: Any]? { wire.messages.first { ($0["id"] as? Int) == id } }
        XCTAssertEqual(reply(2)?["ok"] as? Bool, false)
        await s.receive(#"{"id":3,"method":"tab.list","params":{}}"#)
        let tabs = try XCTUnwrap((reply(3)?["value"] as? [String: Any])?["tabs"] as? [[String: Any]])
        XCTAssertEqual((tabs.first?["owner"] as? [String: Any])?["bot"] as? String, "alpha", "the failed open left the tab's owner as it was")
        // The person holds it: the engine's close is refused as held, and the tab is still there.
        await backend.setHeld(true, tab: "t")
        await s.receive(#"{"id":4,"method":"tab.command","params":{"id":"t","command":{"kind":"close"}}}"#)
        XCTAssertEqual((reply(4)?["error"] as? [String: Any])?["code"] as? String, "held")
        let still = await backend.listTabs()
        XCTAssertEqual(still.map(\.id), ["t"])
        await backend.setHeld(false, tab: "t")
        await s.receive(#"{"id":5,"method":"tab.command","params":{"id":"t","command":{"kind":"close"}}}"#)
        XCTAssertEqual(reply(5)?["ok"] as? Bool, true)
    }

    func testABotsPhoneTabsCloseWhenTheComputersStreamEndsAndAHeldOneStays() async throws {
        let wire = Wire()
        let backend = FakePhoneBrowserBackend()
        let s = server(backend, wire)
        await s.start()
        for id in ["a", "b", "c"] {
            await s.receive(#"{"id":1,"method":"tab.open","params":{"id":"\#(id)","owner":{"kind":"bot","bot":"alpha"},"url":"https://example.com/\#(id)"}}"#)
        }
        try await Task.sleep(for: .milliseconds(100))
        // The person is touching b when the computer's stream ends (or a newer stream replaces it).
        await backend.setHeld(true, tab: "b")
        try await Task.sleep(for: .milliseconds(100))
        let told = wire.messages.count
        await s.streamEnded()
        try await Task.sleep(for: .milliseconds(200))
        let left = await backend.listTabs()
        XCTAssertEqual(left.map(\.id), ["b"], "the others are closed; the held one stays open as the person's own")
        XCTAssertEqual(wire.messages.count, told, "nothing is told to the stream that is gone")
        // The engine forgot b, so a new stream does not see it, and its events are not the computer's to hear of.
        await s.receive(#"{"id":9,"method":"tab.list","params":{}}"#)
        let list = try XCTUnwrap(wire.messages.first { ($0["id"] as? Int) == 9 }?["value"] as? [String: Any])
        XCTAssertEqual((list["tabs"] as? [[String: Any]])?.count, 0)
        let heard = wire.raw.count
        await backend.setHeld(false, tab: "b")
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(wire.raw.count, heard, "b's release is not the environment's to hear of")
        // The person leaves its sheet: the tab goes with it.
        let m = await MainActor.run { PhoneBrowserModel(tab: PhoneTab(id: "b", url: "https://example.com/b"), backend: backend) }
        await backend.setHeld(true, tab: "b")
        await m.leave()
        let after = await backend.listTabs()
        XCTAssertTrue(after.isEmpty)
        await s.stop()
    }

    func testACommandForATabTheComputerDoesNotOwnAnswersNoTab() async throws {
        let wire = Wire()
        let backend = FakePhoneBrowserBackend()
        let s = server(backend, wire)
        await s.start()
        await s.receive(#"{"id":1,"method":"tab.open","params":{"id":"b","owner":{"kind":"bot","bot":"alpha"},"url":"https://example.com/b"}}"#)
        try await Task.sleep(for: .milliseconds(100))
        // The person is touching b when the computer's stream ends: b stays, theirs, and is hidden from the engine.
        await backend.setHeld(true, tab: "b")
        await s.streamEnded()
        // They give it back; the next stream's bot still cannot reach it.
        await backend.setHeld(false, tab: "b")
        await s.receive(#"{"id":2,"method":"tab.command","params":{"id":"b","command":{"kind":"navigate","url":"https://example.com/"}}}"#)
        await s.receive(#"{"id":3,"method":"tab.command","params":{"id":"b","command":{"kind":"close"}}}"#)
        func code(_ id: Int) -> String? { (wire.messages.first { ($0["id"] as? Int) == id }?["error"] as? [String: Any])?["code"] as? String }
        XCTAssertEqual(code(2), "no_tab")
        XCTAssertEqual(code(3), "no_tab")
        let still = await backend.listTabs()
        XCTAssertEqual(still.map(\.id), ["b"], "the person's tab is untouched")
        await s.stop()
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

/// Swift's shared threads all waiting, as the system has them wait while the answer to a lookup of its own is late.
final class ThreadsWaiting: @unchecked Sendable {
    private let gate = DispatchSemaphore(value: 0)
    private let all = ProcessInfo.processInfo.activeProcessorCount
    private func hold() { gate.wait() }
    /// Runs `body` meanwhile, on the main thread, which goes on as an app's does.
    @MainActor
    func during(_ body: () -> Void) {
        for _ in 0..<all { Task.detached(priority: .userInitiated) { self.hold() } }
        defer { for _ in 0..<all { gate.signal() } }
        // Asked for after them, so it gets a thread only when each of them has one and one is left. Who holds the threads isn't counted: a task left over from an
        // earlier row may have one of them, and one of these then waits for its place.
        let other = OtherWork()
        Task.detached(priority: .userInitiated) { other.done = true }
        XCTAssertFalse(Self.main(0.5) { other.done }, "other work of the app waits for a thread")
        body()
        XCTAssertFalse(other.done, "and did so all the while")
    }
    private final class OtherWork: @unchecked Sendable { var done = false }
    /// The main thread goes on until `condition`, `seconds` at most.
    @MainActor
    static func main(_ seconds: Double, until condition: () -> Bool) -> Bool {
        let end = Date(timeIntervalSinceNow: seconds)
        while Date() < end { if condition() { return true }; RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02)) }
        return condition()
    }
}
