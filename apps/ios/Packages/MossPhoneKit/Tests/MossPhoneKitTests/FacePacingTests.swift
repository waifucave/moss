import XCTest
@testable import MossPhoneKit

final class FacePacingTests: XCTestCase {
    func testMixedFacesOnlyTakeTheirOwnDisplayTicks() {
        for refresh in [60, 120] {
            for target in [15, 30, 60] {
                var clock = FaceCadence(interval: 1 / Double(target))
                let count = (0..<refresh).filter { clock.due(100 + Double($0) / Double(refresh)) }.count
                XCTAssertEqual(count, target)
            }
        }
    }

    func testStallDoesNotQueueACatchUpBurst() {
        var clock = FaceCadence(interval: 1.0 / 30)
        XCTAssertTrue(clock.due(0))
        XCTAssertTrue(clock.due(0.5))
        XCTAssertFalse(clock.due(0.5))
        XCTAssertFalse(clock.due(0.516))
        XCTAssertTrue(clock.due(0.533))
    }
}
