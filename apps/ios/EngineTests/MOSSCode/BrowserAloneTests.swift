import MossEngineClient
import MossEngineCore
import MossPhoneKit
import XCTest

/// The phone's browser with a freshly started app and nothing before it: the first tab an agent opens starts the system's web view.
extension MOSSCodeEngineFlowTests {
    @MainActor
    func testTheBrowserRightAfterTheStart() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let service = "com.waifucave.moss.phone.iwtest.browser"
        try KeychainItems(service: service).deleteAll()
        let started = try await harness.run("startCoding") as? [String: Any], session = try XCTUnwrap(started?["session"] as? String)
        let begun = try await harness.run("begin") as! [String: Any], pairing = begun["pairingId"] as! String
        let browser = PhoneBrowserHost()
        let client = MossEngine.client(app: .code, service: service, deviceName: "iPhone browser", relays: false, phoneBrowser: browser.backend)
        let proposal = try await client.beginPairing(code: begun["qr"] as! String)
        let words = try await harness.run("words", ["pairingId": pairing]) as? [String]
        XCTAssertEqual(proposal.words, words)
        async let confirmed = client.confirmPairing(proposal)
        _ = try await harness.run("confirm", ["pairingId": pairing, "words": words ?? []])
        _ = try await confirmed
        try await eventually("the link up") { await client.connectionState() == .connected }
        try await browserOnPhone(harness, client: client, host: browser, session: session)
        await client.unpair()
    }
}
