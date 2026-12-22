import Foundation
import MossEngineClient
import MossEngineCore
import MossPhoneKit
import XCTest

/// How long a phone that comes back to the front waits for a live link, on the app's real client against the runner's real
/// engine: on the direct path (the engine on control port 8790), and through n0's public relay (a second engine on 8791 whose
/// link has no IP transport, so a relay is its only path; started by the workflow).
///
/// Each sample starts the way the owner's phone did: the link is gone (the engine stops) and the phone has been dialling with
/// backoff for 12 s, failing. The engine is started again; then the app's own return to the front (`LinkKeeper.returnedToFront`,
/// what the scene's return runs) and the clock runs until the link is up and a read answers. Two samples without the return
/// dial show the backoff alone, for comparison. Lines start `IW KEEPALIVE` (the job's log keeps `IW ` lines).
final class KeepAliveTimingTests: XCTestCase {
    private func until(_ what: String, seconds: Double = 60, step: Duration = .milliseconds(10), _ f: () async -> Bool) async throws {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if await f() { return }
            try await Task.sleep(for: step)
        }
        XCTFail("timed out: \(what)")
        throw Harness.Failure(description: "timed out: \(what)")
    }

    private func live(_ client: CoreEngineClient) async -> Bool {
        guard await client.connectionState() == .connected else { return false }
        return (try? await client.bots()) != nil
    }

    private func summary(_ path: String, _ what: String, _ ms: [Int]) {
        let s = ms.sorted()
        let median = s.count % 2 == 1 ? s[s.count / 2] : (s[s.count / 2 - 1] + s[s.count / 2]) / 2
        print("IW KEEPALIVE summary ios path=\(path) \(what) n=\(s.count) min=\(s.first!) median=\(median) max=\(s.last!) samples=\(ms.map(String.init).joined(separator: ","))")
    }

    @MainActor
    private func measure(port: UInt16, path: String, relays: Bool, samples: Int, baseline: Int, away: Duration) async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        let harness = Harness(port: port)
        try await harness.open()
        defer { harness.close() }
        let service = "com.waifucave.moss.phone.keepalive.\(path)"
        let items = KeychainItems(service: service)
        try items.deleteAll()
        defer { try? items.deleteAll() }

        let begun = try await harness.run("begin") as! [String: Any]
        let pairingId = begun["pairingId"] as! String
        let client = MossEngine.client(app: .moss, service: service, deviceName: "Keep-alive test (\(path))", relays: relays)
        let proposal = try await client.beginPairing(code: begun["qr"] as! String)
        let words = try await harness.run("words", ["pairingId": pairingId]) as? [String]
        XCTAssertEqual(proposal.words, words)
        async let confirmed = client.confirmPairing(proposal)
        _ = try await harness.run("confirm", ["pairingId": pairingId, "words": words ?? []])
        _ = try await confirmed
        try await until("the link up", seconds: 120, step: .milliseconds(200)) { await self.live(client) }
        print("IW KEEPALIVE paired and up over \(path)")

        let link = LinkKeeper(client: client)
        var withDial: [Int] = []
        var without: [Int] = []
        var discarded = 0
        for i in 1...(samples + baseline) {
            let dials = i <= samples
            // The computer is back before the phone returns; the clock starts when the phone returns, with the link still down.
            // A try where the phone's own backoff dial already brought it up is not a sample: logged and tried again (three
            // tries, then the row fails).
            var t0: ContinuousClock.Instant?
            for attempt in 1...3 {
                // The app is put away, as its root does it: in front, the phone would find the computer again within 5 s by itself.
                link.wentToBackground()
                _ = try await harness.run("halt")
                try await until("the phone sees the link gone", seconds: 30, step: .milliseconds(50)) { await client.connectionState() != .connected }
                // The phone dials with backoff, failing, as it did while the app was away: long enough to be in a long step.
                try await Task.sleep(for: away)
                _ = try await harness.run("resume")
                if await client.connectionState() != .connected { t0 = ContinuousClock.now; break }
                discarded += 1
                print("IW KEEPALIVE discarded: up before the return path=\(path) phone=ios sample=\(i) try=\(attempt)")
            }
            guard let t0 else { XCTFail("the link was up before the return on every try (sample \(i), \(path))"); return }
            if dials { await link.returnedToFront() }
            // Where the wait went: each change of the link's state, and each read that failed on a connected link.
            func since() -> Int {
                let d = ContinuousClock.now - t0
                return Int(d.components.seconds * 1000 + d.components.attoseconds / 1_000_000_000_000_000)
            }
            var lastState = "\(await client.connectionState())"
            var failedReads = 0
            print("IW KEEPALIVE step ms=0 state=\(lastState) path=\(path) sample=\(i)")
            try await until("live again", seconds: 120) {
                let state = "\(await client.connectionState())"
                if state != lastState {
                    lastState = state
                    print("IW KEEPALIVE step ms=\(since()) state=\(state) path=\(path) sample=\(i)")
                }
                guard await client.connectionState() == .connected else { return false }
                let started = since()
                if (try? await client.bots()) != nil { return true }
                failedReads += 1
                print("IW KEEPALIVE step ms=\(since()) read failed (asked at \(started)) n=\(failedReads) path=\(path) sample=\(i)")
                return false
            }
            let ms = since()
            if dials { withDial.append(ms) } else { without.append(ms) }
            print(dials ? "IW KEEPALIVE return→live ms=\(ms) path=\(path) phone=ios sample=\(i)" : "IW KEEPALIVE no-dial baseline ms=\(ms) path=\(path) phone=ios sample=\(i - samples)")
        }
        print("IW KEEPALIVE discarded tries path=\(path) phone=ios n=\(discarded)")
        summary(path, "return→live", withDial)
        if !without.isEmpty { summary(path, "no-dial baseline", without) }
        await client.unpair()
        XCTAssertEqual(withDial.count, samples)
    }

    func testReturnToLiveOnTheDirectPath() async throws {
        try await measure(port: 8790, path: "direct", relays: false, samples: 6, baseline: 2, away: .seconds(12))
    }

    func testReturnToLiveThroughTheRelay() async throws {
        try await measure(port: 8791, path: "relay", relays: true, samples: 4, baseline: 0, away: .seconds(40))
    }
}
