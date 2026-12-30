import XCTest
@testable import MossPhoneKit

/// The pairing link the computer's QR carries (`https://moss.waifucave.com/pair/moss#<code>`), read for each phone app: the
/// same code reaches the engine as a scan of the raw code gives, the other app's link is told to open there, and anything
/// else that looks like a web address never pairs. Text in, verdict out: no camera, no keychain, no network.
@MainActor
final class PairingAddressTests: XCTestCase {
    /// What an older computer's QR holds, and what the new link carries after the #.
    let raw = "clover-pair:1:AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA"
    func link(_ app: String, _ code: String) -> String { "https://moss.waifucave.com/pair/\(app)#\(code)" }
    func fake() -> FakeEngineClient { FakeEngineClient(scenario: .unpaired) }

    // MARK: Reading

    func testTheLinkForItsOwnAppGivesTheCodeExactly() {
        XCTAssertEqual(PairingAddress.resolve(link("moss", raw), for: .moss), .code(raw))
        XCTAssertEqual(PairingAddress.resolve(link("code", raw), for: .code), .code(raw))
        // A trailing slash (the site serves /pair/moss/), a capital in the host and a space around the text change nothing.
        XCTAssertEqual(PairingAddress.resolve("https://moss.waifucave.com/pair/moss/#\(raw)", for: .moss), .code(raw))
        XCTAssertEqual(PairingAddress.resolve("HTTPS://MOSS.Waifucave.com/pair/moss#\(raw)", for: .moss), .code(raw))
        XCTAssertEqual(PairingAddress.resolve("  \(link("moss", raw))\n", for: .moss), .code(raw))
    }

    func testTheOtherAppsLinkIsToldToOpenThere() {
        XCTAssertEqual(PairingAddress.resolve(link("code", raw), for: .moss), .otherApp(.code))
        XCTAssertEqual(PairingAddress.resolve(link("moss", raw), for: .code), .otherApp(.moss))
    }

    /// MOSS opens MOSS Code with a link of its own, which carries nothing: pairing never hears it, whatever is written behind it.
    func testTheLinkThatOpensMossCodeIsNoPairingLink() {
        XCTAssertEqual(MossCodeApp.link.absoluteString, "mosscode://open")
        XCTAssertEqual([true, false].map(MossCodeApp.missing), ["MOSS Code isn’t on this iPad", "MOSS Code isn’t on this phone"])
        XCTAssertTrue(MossCodeApp.isLink(MossCodeApp.link))
        XCTAssertTrue(MossCodeApp.isLink(URL(string: "MOSSCODE://open")!))
        XCTAssertFalse(MossCodeApp.isLink(URL(string: link("code", raw))!))
        XCTAssertFalse(MossCodeApp.isLink(URL(fileURLWithPath: "/tmp/a.txt")))
        for app in [PhoneApp.moss, .code] { XCTAssertEqual(PairingAddress.resolveOpened("mosscode://pair/code#\(raw)", for: app), .unreadable) }
    }

    func testARawCodeFromAnOlderComputerStillReadsAsItIs() {
        XCTAssertEqual(PairingAddress.resolve(raw, for: .moss), .code(raw))
        XCTAssertEqual(PairingAddress.resolve(raw, for: .code), .code(raw))
        XCTAssertEqual(PairingAddress.resolve("  \(raw)\n", for: .moss), .code(raw))
        XCTAssertEqual(PairingAddress.resolve(link("moss", raw), for: .moss), PairingAddress.resolve(raw, for: .moss))
    }

    func testAWrongHostOrPathAMissingOrGarbledCodeIsUnreadable() {
        let refused = [
            "https://example.com/pair/moss#\(raw)",                      // another host
            "https://moss.waifucave.com.example.com/pair/moss#\(raw)",   // its name inside another host
            "https://evil.example/moss.waifucave.com/pair/moss#\(raw)",
            "https://user@moss.waifucave.com/pair/moss#\(raw)",          // a login in front of the host
            "https://moss.waifucave.com:8443/pair/moss#\(raw)",          // a port
            "http://moss.waifucave.com/pair/moss#\(raw)",                // not https
            "https://moss.waifucave.com/pair/mossy#\(raw)",              // another path
            "https://moss.waifucave.com/pair/#\(raw)",
            "https://moss.waifucave.com/pair/moss/extra#\(raw)",
            "https://moss.waifucave.com/#\(raw)",
            "https://moss.waifucave.com/pair/moss?x=1#\(raw)",           // a query
            "https://moss.waifucave.com/pair/moss",                      // no code at all
            "https://moss.waifucave.com/pair/moss#",                     // an empty one
            "https://moss.waifucave.com/pair/moss#%20\(raw)",            // an escape
            "https://moss.waifucave.com/pair/moss#two words",          // a space
            "https://moss.waifucave.com/pair/moss#<script>1</script>",
            "https://moss.waifucave.com/pair/moss#\(String(repeating: "A", count: 9000))", // longer than any code
        ]
        for text in refused {
            XCTAssertEqual(PairingAddress.resolve(text, for: .moss), .unreadable, text)
            XCTAssertEqual(PairingAddress.resolve(text.replacingOccurrences(of: "/pair/moss", with: "/pair/code"), for: .code), .unreadable, text)
        }
    }

    // MARK: Through the same flow as a scan

    func testPairingEndingsHaveDifferentInstructions() {
        let endings: [PairingError] = [.computerDeclined, .cancelledThere, .expired, .connectionLost]
        XCTAssertEqual(Set(endings.map { $0.message }).count, 4)
        XCTAssertTrue(PairingError.connectionLost.message.contains("Connection lost"))
    }

    func testShortCodeExplainsHowToCopyThePhoneText() async {
        let model = PairingModel(client: fake(), app: .moss)
        await model.scanned("ABCD-2345-6789-ABCD-2345-6789")
        guard case .failed(let error) = model.step else { return XCTFail("Expected instructions for a phone") }
        XCTAssertTrue(error.message.contains("Copy pairing text"))
    }

    func testAScannedLinkPairsLikeARawCode() async {
        let c = fake()
        let m = PairingModel(client: c, app: .code)
        await m.scanned("https://moss.waifucave.com/pair/code#moss-pair:abc")
        guard case .confirming(let p) = m.step else { return XCTFail("a scanned link did not reach the words") }
        XCTAssertEqual(p.words.count, 4)
        await m.confirm()
        XCTAssertEqual(m.step, .paired(PairedComputer(name: "Studio", deviceName: "Phone")))
    }

    func testARawCodeStillPairsFromTheScanner() async {
        let m = PairingModel(client: fake(), app: .moss)
        await m.scanned("moss-pair:abc")
        guard case .confirming = m.step else { return XCTFail("a raw code did not reach the words") }
    }

    func testAnOpenedLinkGoesOnLikeAScanWithNothingAsked() async {
        let c = fake()
        let m = PairingModel(client: c, app: .moss)
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        let dials = await c.pairingDials
        XCTAssertEqual(dials, 1)
        let scan = PairingModel(client: fake(), app: .moss)
        await scan.scanned("moss-pair:abc")
        guard case .confirming(let a) = scan.step, case .confirming(let b) = m.step else { return XCTFail("no words") }
        XCTAssertEqual(a, b, "which environment, and the same words, as after a scan")
        await m.confirm()
        XCTAssertEqual(m.step, .paired(PairedComputer(name: "Studio", deviceName: "Phone")))
    }

    func testNothingIsPairedUntilTheEnvironmentConfirms() async throws {
        let c = FakeEngineClient(scenario: .unpaired, waitForComputer: true)
        let m = PairingModel(client: c, app: .moss)
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        let asked = Task { await m.confirm() }
        try await Task.sleep(for: .milliseconds(200))
        guard case .confirming = m.step else { return XCTFail("\(m.step)") }
        var paired = await c.pairedComputer
        XCTAssertNil(paired)
        await c.answerPairing(true)
        await asked.value
        XCTAssertEqual(m.step, .paired(PairedComputer(name: "Studio", deviceName: "Phone")))
        paired = await c.pairedComputer
        XCTAssertNotNil(paired)
    }

    func testCancelWhileTheEnvironmentIsAskedPairsNothingUnlessItsYesCameFirst() async throws {
        for yesFirst in [false, true] {
            let c = FakeEngineClient(scenario: .unpaired, waitForComputer: true)
            let m = PairingModel(client: c, app: .moss)
            await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:abc")
            let asked = Task { await m.confirm() }
            try await Task.sleep(for: .milliseconds(200))
            if yesFirst { await c.answerPairing(true) }
            await m.cancel()
            await asked.value
            XCTAssertEqual(m.step, yesFirst ? .paired(PairedComputer(name: "Studio", deviceName: "Phone")) : .scanning)
            XCTAssertFalse(m.cancelling)
            let paired = await c.pairedComputer
            XCTAssertEqual(paired != nil, yesFirst)
        }
    }

    func testCancelInTheMomentTheWordsAppearEndsAtTheScanner() async {
        let c = FakeEngineClient(scenario: .unpaired, waitForComputer: true)
        let m = PairingModel(client: c, app: .moss)
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        let stop = Task { await m.cancel() }
        let asked = Task { await m.confirm() }
        await stop.value; await asked.value
        XCTAssertEqual(m.step, .scanning)
        XCTAssertFalse(m.cancelling)
        let paired = await c.pairedComputer
        XCTAssertNil(paired)
    }

    func testALinkKeepsWhatWasTypedOfACodeUntilThePhoneIsPaired() async {
        let m = PairingModel(client: fake(), app: .moss)
        m.typedCode = "ABCD-EF"
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:expired")
        XCTAssertEqual(m.step, .failed(.expired))
        m.retry()
        XCTAssertEqual(m.typedCode, "ABCD-EF")
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        await m.confirm()
        XCTAssertEqual(m.typedCode, "")
    }

    func testALinkIsLeftAloneOnAPhoneThatIsPaired() async {
        let c = FakeEngineClient(scenario: .idle)
        let m = PairingModel(client: c, app: .moss)
        let taken = await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        XCTAssertFalse(taken)
        XCTAssertEqual(m.step, .scanning)
        let dials = await c.pairingDials
        XCTAssertEqual(dials, 0)
    }

    func testTheOtherAppsLinkNeverPairsAndSaysWhereToOpenIt() async {
        let c = fake()
        let moss = PairingModel(client: c, app: .moss)
        await moss.opened("https://moss.waifucave.com/pair/code#moss-pair:abc")
        XCTAssertEqual(moss.step, .failed(.openInOtherApp(.code)))
        XCTAssertTrue(PairingError.openInOtherApp(.code).message.contains("Open MOSS Code"))
        let code = PairingModel(client: c, app: .code)
        await code.scanned("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        XCTAssertEqual(code.step, .failed(.openInOtherApp(.moss)))
        XCTAssertTrue(PairingError.openInOtherApp(.moss).message.contains("Open MOSS on this phone"))
        let dials = await c.pairingDials
        XCTAssertEqual(dials, 0)
        let paired = await c.pairedComputer
        XCTAssertNil(paired)
    }

    func testABadLinkGivesTheExistingErrorAndDialsNothing() async {
        let c = fake()
        for text in ["https://example.com/pair/moss#moss-pair:abc", "http://moss.waifucave.com/pair/moss#moss-pair:abc", "https://moss.waifucave.com/pair/other#moss-pair:abc", "https://moss.waifucave.com/pair/moss", "https://moss.waifucave.com/pair/moss#%00"] {
            let opened = PairingModel(client: c, app: .moss)
            await opened.opened(text)
            XCTAssertEqual(opened.step, .failed(.unreadableCode), text)
            let scanned = PairingModel(client: c, app: .moss)
            await scanned.scanned(text)
            XCTAssertEqual(scanned.step, .failed(.unreadableCode), text)
        }
        XCTAssertEqual(PairingError.unreadableCode.message, "A phone needs the full pairing text. Scan the QR code or choose Copy pairing text beside it and paste it here.")
        let dials = await c.pairingDials
        XCTAssertEqual(dials, 0)
    }

    func testARawCodeDeliveredAsAnOpenedLinkIsRefusedAndNothingIsDialled() async {
        let c = fake()
        for text in ["moss-pair:abc", "clover-pair:1:AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA", "http://moss.waifucave.com/pair/moss#moss-pair:abc"] {
            let m = PairingModel(client: c, app: .moss)
            await m.opened(text)
            XCTAssertEqual(m.step, .failed(.unreadableCode), text)
        }
        let dials = await c.pairingDials
        XCTAssertEqual(dials, 0)
        // The same raw code typed or scanned in the app is still taken.
        let scanned = PairingModel(client: c, app: .moss)
        await scanned.scanned("moss-pair:abc")
        guard case .confirming = scanned.step else { return XCTFail("a scanned raw code did not reach the words") }
    }

    func testAnExpiredCodeIsRefusedWhetherScannedOrOpened() async {
        let scanned = PairingModel(client: fake(), app: .moss)
        await scanned.scanned("moss-pair:expired")
        XCTAssertEqual(scanned.step, .failed(.expired))
        let opened = PairingModel(client: fake(), app: .moss)
        await opened.opened("https://moss.waifucave.com/pair/moss#moss-pair:expired")
        XCTAssertEqual(opened.step, .failed(.expired))
        XCTAssertEqual(PairingError.expired.message, "That code has expired. Show a new one on your environment.")
    }

    func testALinkDoesNotInterruptWordsOnScreenButReplacesAFailedTry() async {
        let m = PairingModel(client: fake(), app: .moss)
        await m.scanned("moss-pair:one")
        guard case .confirming(let first) = m.step else { return XCTFail("no words") }
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:two")
        XCTAssertEqual(m.step, .confirming(first))
        await m.cancel()
        await m.opened("https://example.com")
        XCTAssertEqual(m.step, .failed(.unreadableCode))
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:three")
        guard case .confirming(let next) = m.step else { return XCTFail("the new link did not replace the failed try") }
        XCTAssertNotEqual(next, first)
    }
}
