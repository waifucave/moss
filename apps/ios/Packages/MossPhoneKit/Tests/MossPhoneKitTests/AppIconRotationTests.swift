import XCTest
@testable import MossPhoneKit

final class AppIconRotationTests: XCTestCase {
    private func withDefaults(_ body: (UserDefaults) throws -> Void) throws {
        let suite = "MossIconTests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        try body(defaults)
    }

    func testAutoNeverRepeatsAndKeepsThreeHourLimitAcrossRestarts() throws {
        try withDefaults { defaults in
            var installed: String?
            var now = Date(timeIntervalSince1970: 100000)
            for _ in 0..<120 {
                let plan = AppIconRotation(defaults: defaults, installed: installed)
                XCTAssertEqual(plan.choice, 0)
                let face = try XCTUnwrap(plan.reserveNext(installed: installed, now: now))
                XCTAssertTrue((1...6).contains(face))
                XCTAssertNotEqual(AppIconRotation.name(for: face), installed)
                installed = AppIconRotation.name(for: face)
                let restarted = AppIconRotation(defaults: defaults, installed: installed)
                XCTAssertNil(restarted.reserveNext(installed: installed, now: now.addingTimeInterval(10799)))
                now.addTimeInterval(10800)
            }
        }
    }

    func testAllManualChoicesIncludingPrimarySurviveRestartUntilAutoIsChosen() throws {
        try withDefaults { defaults in
            for face in 1...6 {
                let plan = AppIconRotation(defaults: defaults, installed: nil)
                plan.select(face)
                let installed = AppIconRotation.name(for: face)
                let restarted = AppIconRotation(defaults: defaults, installed: installed)
                XCTAssertEqual(restarted.choice, face)
                XCTAssertNil(restarted.reserveNext(installed: installed, now: .distantFuture))
            }
            AppIconRotation(defaults: defaults, installed: "AppIcon6").select(0)
            let auto = AppIconRotation(defaults: defaults, installed: "AppIcon6")
            XCTAssertEqual(auto.choice, 0)
            XCTAssertNotNil(auto.reserveNext(installed: "AppIcon6", now: Date()))
        }
    }

    func testUpgradeKeepsPreviouslySelectedAlternate() throws {
        try withDefaults { defaults in
            let plan = AppIconRotation(defaults: defaults, installed: "AppIcon3")
            XCTAssertEqual(plan.choice, 3)
            XCTAssertNil(plan.reserveNext(installed: "AppIcon3", now: Date()))
        }
    }
}
