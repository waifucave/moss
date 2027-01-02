import Foundation
import XCTest
@testable import MossPhoneCore

/// The host app's storage, in memory for the pairing test.
final class MemStorage: SecretStorage, @unchecked Sendable {
    private var items: [String: Data] = [:]
    private let lock = NSLock()
    func load(name: String) throws -> Data? { lock.withLock { items[name] } }
    func save(name: String, value: Data) throws { lock.withLock { items[name] = value } }
    func delete(name: String) throws { lock.withLock { _ = items.removeValue(forKey: name) } }
}

/// Proof C, in the iPhone simulator through the Swift binding: the async calls complete, and the core pairs with an engine running on the runner (the four words compared with the
/// engine's), connects, and answers the card it displayed with a signature the engine takes.
final class PhoneCoreTests: XCTestCase {
    func testAsyncCallsComplete() async throws {
        let steps = try await loopbackSelfTest()
        XCTAssertEqual(steps, ["bind server", "bind client", "dial", "open stream", "write", "read echo", "close"])
    }

    /// Waited for longer than it may take, or not there at all: says for what.
    private struct Missing: Error, CustomStringConvertible { let description: String }

    /// The runner's engine hands its QR and then its words over loopback sockets: never on a command line or in a log. It ends by itself: refused, or after
    /// `seconds` with nothing to read, it says what it waited for. (A `Stream` read with no run loop never comes back from a refused connection.)
    private func fromRunner(_ port: UInt16, _ what: String, within seconds: Double = 120) throws -> String {
        func missing(_ why: String) -> Missing { Missing(description: "\(what), asked of the runner's engine at 127.0.0.1:\(port): \(why)") }
        let end = Date().addingTimeInterval(seconds), s = socket(AF_INET, SOCK_STREAM, 0)
        guard s >= 0 else { throw missing("no socket (\(String(cString: strerror(errno))))") }
        defer { close(s) }
        _ = fcntl(s, F_SETFL, fcntl(s, F_GETFL) | O_NONBLOCK)
        func waits(_ events: Int32, _ why: String) throws {
            var p = pollfd(fd: s, events: Int16(events), revents: 0), n: Int32
            repeat { n = poll(&p, 1, Int32(max(0, end.timeIntervalSinceNow) * 1000)) } while n < 0 && errno == EINTR
            guard n > 0 else { throw missing("\(why) in \(seconds) s") }
        }
        var to = sockaddr_in()
        to.sin_len = UInt8(MemoryLayout<sockaddr_in>.size); to.sin_family = sa_family_t(AF_INET); to.sin_port = port.bigEndian; to.sin_addr.s_addr = inet_addr("127.0.0.1")
        let began = withUnsafePointer(to: &to) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        if began != 0 {
            guard errno == EINPROGRESS else { throw missing(String(cString: strerror(errno))) }
            try waits(POLLOUT, "it took no connection")
            var wrong: Int32 = 0, size = socklen_t(MemoryLayout<Int32>.size)
            getsockopt(s, SOL_SOCKET, SO_ERROR, &wrong, &size)
            guard wrong == 0 else { throw missing(String(cString: strerror(wrong))) }
        }
        var data = Data(), buf = [UInt8](repeating: 0, count: 4096)
        while true {
            try waits(POLLIN, "it didn't say all of it")
            let n = read(s, &buf, buf.count)
            if n == 0 { break }
            if n > 0 { data.append(buf, count: n) } else if errno != EAGAIN, errno != EINTR { throw missing(String(cString: strerror(errno))) }
        }
        guard !data.isEmpty else { throw missing("it closed the connection and said nothing") }
        return String(decoding: data, as: UTF8.self)
    }

    /// Whichever comes first is the answer.
    private final class First<T>: @unchecked Sendable {
        private let lock = NSLock()
        private var waits: CheckedContinuation<T, any Error>?
        init(_ c: CheckedContinuation<T, any Error>) { waits = c }
        func ends(_ r: Result<T, any Error>) { lock.withLock { defer { waits = nil }; return waits }?.resume(with: r) }
    }

    /// One step of the core's, which ends by itself: past `seconds` the test goes on with an error that says what was waited for (more than a
    /// runner that stands still for half a minute needs; the core's own waits are shorter). (Not a task group: that waits
    /// for the step all the same.)
    private func step<T>(_ what: @escaping @autoclosure () -> String, within seconds: Double, _ work: @escaping () async throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<T, any Error>) in
            let first = First(c)
            Task { do { first.ends(.success(try await work())) } catch { first.ends(.failure(error)) } }
            Task { try? await Task.sleep(for: .seconds(seconds)); first.ends(.failure(Missing(description: "waited \(seconds) s for \(what())"))) }
        }
    }

    /// A test whose engine isn't there, or says nothing, ends by itself and says what it waited for.
    func testAnEngineThatIsntThereIsSaid() throws {
        func said(_ port: UInt16) -> (String, Double) {
            let began = Date()
            do { return ("read: \(try fromRunner(port, "the QR", within: 2))", 0) } catch { return ("\(error)", Date().timeIntervalSince(began)) }
        }
        // A place of our own: its connections are taken and nothing is said, and then nobody listens there any more.
        let s = socket(AF_INET, SOCK_STREAM, 0)
        var at = sockaddr_in(), size = socklen_t(MemoryLayout<sockaddr_in>.size)
        at.sin_len = UInt8(size); at.sin_family = sa_family_t(AF_INET); at.sin_addr.s_addr = inet_addr("127.0.0.1")
        withUnsafeMutablePointer(to: &at) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { XCTAssertEqual(Darwin.bind(s, $0, size), 0); XCTAssertEqual(getsockname(s, $0, &size), 0) } }
        XCTAssertEqual(listen(s, 1), 0)
        let port = UInt16(bigEndian: at.sin_port), silent = said(port)
        XCTAssertEqual(silent.0, "the QR, asked of the runner's engine at 127.0.0.1:\(port): it didn't say all of it in 2.0 s")
        XCTAssertLessThan(silent.1, 20)
        close(s)
        let refused = said(port)
        XCTAssertEqual(refused.0, "the QR, asked of the runner's engine at 127.0.0.1:\(port): Connection refused")
        XCTAssertLessThan(refused.1, 10)
    }

    /// And a step of the core's that doesn't come back.
    func testAStepThatDoesntEndIsSaid() async throws {
        do { _ = try await step("a word that never comes", within: 1) { try await Task.sleep(for: .seconds(600)) }; XCTFail("it ended") }
        catch { XCTAssertEqual("\(error)", "waited 1.0 s for a word that never comes") }
    }

    func testPairsWithTheEngineAndAnswersTheCardItShows() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_PC_ENGINE"] == "1" else { throw XCTSkip("no engine (MOSS_PC_ENGINE=1)") }
        let qr = try fromRunner(8787, "the QR")
        XCTAssertTrue(qr.hasPrefix("clover-pair:1:"))
        let core = try PhoneCore(storage: MemStorage(), config: CoreConfig(deviceName: "iPhone test", holder: .keychain, os: .ios, relay: .disabled, bindAddr: nil))
        let pairing = try await step("the four words (beginPairing)", within: 180) { try await core.beginPairing(qr: qr, app: .code) }
        // The person compares the four words: these are the ones the engine's person read on its add card.
        let engineWords = try fromRunner(8788, "the four words on its add card").split(separator: " ").map(String.init)
        XCTAssertEqual(pairing.words(), engineWords)
        let computer = try await step("the engine's yes to the pairing (confirm)", within: 180) { try await pairing.confirm() }
        XCTAssertEqual(computer.app, .code)
        let conn = try await step("the connection's start (connect)", within: 120) { try await core.connect(computerId: computer.id, options: ConnectOptions(clientName: "iphone test", areas: ["approvals", "bots"], callTimeoutMs: 30_000)) }
        var answered = false, heard: [String] = []
        let end = Date().addingTimeInterval(180)
        while !answered {
            let so = heard.suffix(8).joined(separator: ", ")
            guard let e = try await step("a card to answer; the connection said so far: \(so.isEmpty ? "nothing" : so)", within: max(0, end.timeIntervalSinceNow), { await conn.nextEvent() }) else { XCTFail("the connection closed; it had said: \(so)"); return }
            heard.append(String(String(describing: e).prefix { $0 != "(" }))
            var shown: CardView?
            switch e {
            case let .cardRequested(card): shown = card
            case let .pendingCards(cards): shown = cards.first
            default: continue
            }
            guard let card = shown else { continue }
            // The card as displayed is what is answered: no fetch between the tap and the signature.
            let outcome = try await step("the engine's word on the answer", within: 120) { try await conn.answerCard(card: card, option: "approve", children: []) }
            XCTAssertTrue(outcome.accepted)
            answered = true
        }
        conn.disconnect()
        await core.shutdown()
    }
}
