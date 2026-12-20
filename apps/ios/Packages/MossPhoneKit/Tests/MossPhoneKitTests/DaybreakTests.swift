import XCTest
@testable import MossPhoneKit

final class DaybreakTests: XCTestCase {
    @MainActor func testCodeRestoresTheOtherAppsEnvironmentBeforeOfferingPairing() async {
        let client = FakeEngineClient(scenario: .unpaired, sharedPhone: true)
        let model = PairingModel(client: client, app: .code)
        let before = await client.pairedComputer
        XCTAssertNil(before)
        let restored = await model.restore()
        XCTAssertEqual(restored?.name, SampleData.computerName)
        XCTAssertFalse(model.restoring)
    }

    @MainActor func testFreshPhoneFinishesRestoreWithoutAnEnvironment() async {
        let model = PairingModel(client: FakeEngineClient(scenario: .unpaired), app: .code)
        let restored = await model.restore()
        XCTAssertNil(restored)
        XCTAssertFalse(model.restoring)
        XCTAssertEqual(model.step, .scanning)
    }

    func testNetworkLossTakesPrecedenceOverHostTimeout() {
        XCTAssertEqual(DaybreakPhase.link(offline: true, slow: false, expired: false), .offline)
        XCTAssertEqual(DaybreakPhase.link(offline: true, slow: true, expired: true), .offline)
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: true, expired: true), .unavailable)
    }

    func testLongWaitDoesNotClaimTheHostIsUnavailable() {
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: false, expired: false), .reaching)
        XCTAssertEqual(DaybreakPhase.link(offline: false, slow: true, expired: false), .waiting)
    }
}
