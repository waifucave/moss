import MossEngineClient
import MossEngineCore
import MossPhoneKit
import XCTest

/// The app taken off the phone and installed again: its keys are still in the Keychain, so it is the same device to the person's environments, with
/// nothing to pair. The workflow runs the first row, uninstalls the app, and runs the second.
final class InstalledAgainTests: XCTestCase {
    private let service = "com.waifucave.moss.phone.iwtest.again"
    private let phone = "iPhone installed again"

    private func up(_ client: any EngineClient) async throws {
        let end = Date().addingTimeInterval(60)
        while await client.connectionState() != .connected {
            if Date() > end { throw Harness.Failure(description: "the link didn't come up") }
            try await Task.sleep(for: .milliseconds(200))
        }
    }
    private func entries(_ harness: Harness) async throws -> [String] {
        let list = try await harness.run("devices") as? [String: Any]
        return (list?["devices"] as? [[String: Any]] ?? []).filter { $0["name"] as? String == phone }.compactMap { $0["id"] as? String }
    }

    func testAPhoneIsPaired() async throws {
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        try KeychainItems(service: service).deleteAll()
        let begun = try await harness.run("begin") as! [String: Any], pairing = begun["pairingId"] as! String
        let client = MossEngine.client(app: .moss, service: service, deviceName: phone, relays: false)
        let proposal = try await client.beginPairing(code: begun["qr"] as! String)
        let words = try await harness.run("words", ["pairingId": pairing]) as? [String]
        XCTAssertEqual(proposal.words, words)
        async let confirmed = client.confirmPairing(proposal)
        _ = try await harness.run("confirm", ["pairingId": pairing, "words": words ?? []])
        _ = try await confirmed
        try await up(client)
        let known = try await entries(harness)
        XCTAssertEqual(known.count, 1)
        print("IW installed again: paired")
    }

    func testInstalledAgainItIsTheSameDevice() async throws {
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let client = MossEngine.client(app: .moss, service: service, deviceName: phone, relays: false)
        let paired = await client.pairedComputer
        XCTAssertEqual(paired?.name, "Studio", "nothing to pair")
        try await up(client)
        _ = try await client.bots()
        let known = try await entries(harness)
        XCTAssertEqual(known.count, 1, "one entry, the one it had")
        await client.unpair()
        print("IW installed again: the same device, connected with nothing to pair")
    }
}
