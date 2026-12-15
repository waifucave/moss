import XCTest
@testable import MossPhoneKit

/// The pairing link the computer's QR carries (`https://moss.waifucave.com/pair/moss#<code>`), read for each phone app: the
/// same code reaches the engine as a scan of the raw code gives, the other app's link is told to open there, and anything
/// else that looks like a web address never pairs. Text in, verdict out: no camera, no keychain, no network.
@MainActor
final class PairingLinkTests: XCTestCase {
    /// What an older computer's QR holds, and what the new link carries after the #.
    let raw = "clover-pair:1:AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA"
    func link(_ app: String, _ code: String) -> String { "https://moss.waifucave.com/pair/\(app)#\(code)" }
    func fake() -> FakeEngineClient { FakeEngineClient(scenario: .unpaired) }

    // MARK: Reading

    func testTheLinkForItsOwnAppGivesTheCodeExactly() {
        XCTAssertEqual(PairingLink.resolve(link("moss", raw), for: .moss), .code(raw))
        XCTAssertEqual(PairingLink.resolve(link("code", raw), for: .code), .code(raw))
        // A trailing slash (the site serves /pair/moss/), a capital in the host and a space around the text change nothing.
        XCTAssertEqual(PairingLink.resolve("https://moss.waifucave.com/pair/moss/#\(raw)", for: .moss), .code(raw))
        XCTAssertEqual(PairingLink.resolve("HTTPS://MOSS.Waifucave.com/pair/moss#\(raw)", for: .moss), .code(raw))
        XCTAssertEqual(PairingLink.resolve("  \(link("moss", raw))\n", for: .moss), .code(raw))
    }

    func testTheOtherAppsLinkIsToldToOpenThere() {
        XCTAssertEqual(PairingLink.resolve(link("code", raw), for: .moss), .otherApp(.code))
        XCTAssertEqual(PairingLink.resolve(link("moss", raw), for: .code), .otherApp(.moss))
    }

    func testARawCodeFromAnOlderComputerStillReadsAsItIs() {
        XCTAssertEqual(PairingLink.resolve(raw, for: .moss), .code(raw))
        XCTAssertEqual(PairingLink.resolve(raw, for: .code), .code(raw))
        XCTAssertEqual(PairingLink.resolve("  \(raw)\n", for: .moss), .code(raw))
        XCTAssertEqual(PairingLink.resolve(link("moss", raw), for: .moss), PairingLink.resolve(raw, for: .moss))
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
            "https://moss.waifucave.com/pair/moss#clover pair",          // a space
            "https://moss.waifucave.com/pair/moss#<script>1</script>",
            "https://moss.waifucave.com/pair/moss#\(String(repeating: "A", count: 9000))", // longer than any code
        ]
        for text in refused {
            XCTAssertEqual(PairingLink.resolve(text, for: .moss), .unreadable, text)
            XCTAssertEqual(PairingLink.resolve(text.replacingOccurrences(of: "/pair/moss", with: "/pair/code"), for: .code), .unreadable, text)
        }
    }

    // MARK: Through the same flow as a scan

    func testAnOwnLinkOpensTheSameConfirmationAScanDoes() async {
        let scan = PairingModel(client: fake(), app: .moss)
        await scan.scanned("moss-pair:abc")
        let opened = PairingModel(client: fake(), app: .moss)
        await opened.opened("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        guard case .confirming(let a) = scan.step, case .confirming(let b) = opened.step else { return XCTFail("\(scan.step) \(opened.step)") }
        XCTAssertEqual(a, b)
        XCTAssertEqual(b.words.count, 4)
        // And the in-app scanner reads the link the same way (the new QR is the link).
        let scanned = PairingModel(client: fake(), app: .code)
        await scanned.scanned("https://moss.waifucave.com/pair/code#moss-pair:abc")
        guard case .confirming = scanned.step else { return XCTFail("\(scanned.step)") }
        await opened.confirm()
        XCTAssertEqual(opened.step, .paired(PairedComputer(name: "Studio", deviceName: "Phone")))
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
        let paired = await c.pairedComputer
        XCTAssertNil(paired)
    }

    func testABadLinkGivesTheExistingErrorAndNeverPairs() async {
        let c = fake()
        for text in ["https://example.com/pair/moss#moss-pair:abc", "https://moss.waifucave.com/pair/moss", "https://moss.waifucave.com/pair/moss#%00", "https://moss.waifucave.com/pair/moss#abc"] {
            let m = PairingModel(client: c, app: .moss)
            await m.opened(text)
            XCTAssertEqual(m.step, .failed(.unreadableCode), text)
        }
        XCTAssertEqual(PairingError.unreadableCode.message, "That isn't a MOSS pairing code. Scan the code your computer shows.")
        let paired = await c.pairedComputer
        XCTAssertNil(paired)
    }

    func testARawCodeStillPairsFromTheScanner() async {
        let m = PairingModel(client: fake(), app: .moss)
        await m.scanned("moss-pair:abc")
        guard case .confirming = m.step else { return XCTFail("\(m.step)") }
    }

    func testALinkDoesNotInterruptWordsOnScreenButReplacesAFailedTry() async {
        let m = PairingModel(client: fake(), app: .moss)
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:one")
        guard case .confirming(let first) = m.step else { return XCTFail("\(m.step)") }
        await m.opened("https://moss.waifucave.com/pair/code#moss-pair:two")
        XCTAssertEqual(m.step, .confirming(first))
        await m.cancel()
        await m.opened("https://example.com")
        XCTAssertEqual(m.step, .failed(.unreadableCode))
        await m.opened("https://moss.waifucave.com/pair/moss#moss-pair:three")
        guard case .confirming = m.step else { return XCTFail("\(m.step)") }
    }
}
