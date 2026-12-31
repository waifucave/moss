import XCTest

/// A separate row per screen keeps both sizes visible in CI and retries only
/// the failing screen. Every scene in the shared manifest must have both rows.
@MainActor
final class MOSSAudits: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"
    func testDark_cards() throws { try AuditRunner.run(bundleID: bundle, screen: "cards", size: nil, dark: true, in: self) }
    func testDark_cardStates() throws { try AuditRunner.run(bundleID: bundle, screen: "cardStates", size: nil, dark: true, in: self) }
    func testDark_providerConsent() throws { try AuditRunner.run(bundleID: bundle, screen: "providerConsent", size: nil, dark: true, in: self) }
    func testDark_manyPaths() throws { try AuditRunner.run(bundleID: bundle, screen: "manyPaths", size: nil, dark: true, in: self) }
    func testDark_settings() throws { try AuditRunner.run(bundleID: bundle, screen: "settings", size: nil, dark: true, in: self) }

    func testEverySceneHasBothSizes() {
        let screens = AuditRunner.screensByApp[bundle] ?? []
        XCTAssertFalse(screens.isEmpty)
        for (name, _) in screens {
            for size in ["DefaultSize", "LargestAccessibilitySize"] {
                let base = "test\(size)_\(name)"
                XCTAssertTrue([base, base + "AndReturnError:"].contains { responds(to: NSSelectorFromString($0)) }, base)
            }
        }
    }

    func testDefaultSize_home() throws { try AuditRunner.run(bundleID: bundle, screen: "home", size: nil, in: self) }
    func testLargestAccessibilitySize_home() throws { try AuditRunner.run(bundleID: bundle, screen: "home", size: AuditRunner.largest, in: self) }
    func testDefaultSize_rail() throws { try AuditRunner.run(bundleID: bundle, screen: "rail", size: nil, in: self) }
    func testLargestAccessibilitySize_rail() throws { try AuditRunner.run(bundleID: bundle, screen: "rail", size: AuditRunner.largest, in: self) }
    func testDefaultSize_composer() throws { try AuditRunner.run(bundleID: bundle, screen: "composer", size: nil, in: self) }
    func testLargestAccessibilitySize_composer() throws { try AuditRunner.run(bundleID: bundle, screen: "composer", size: AuditRunner.largest, in: self) }
    func testDefaultSize_conversation() throws { try AuditRunner.run(bundleID: bundle, screen: "conversation", size: nil, in: self) }
    func testLargestAccessibilitySize_conversation() throws { try AuditRunner.run(bundleID: bundle, screen: "conversation", size: AuditRunner.largest, in: self) }
    func testDefaultSize_cards() throws { try AuditRunner.run(bundleID: bundle, screen: "cards", size: nil, in: self) }
    func testLargestAccessibilitySize_cards() throws { try AuditRunner.run(bundleID: bundle, screen: "cards", size: AuditRunner.largest, in: self) }
    func testDefaultSize_pairScan() throws { try AuditRunner.run(bundleID: bundle, screen: "pairScan", size: nil, in: self) }
    func testLargestAccessibilitySize_pairScan() throws { try AuditRunner.run(bundleID: bundle, screen: "pairScan", size: AuditRunner.largest, in: self) }
    func testDefaultSize_pairWords() throws { try AuditRunner.run(bundleID: bundle, screen: "pairWords", size: nil, in: self) }
    func testLargestAccessibilitySize_pairWords() throws { try AuditRunner.run(bundleID: bundle, screen: "pairWords", size: AuditRunner.largest, in: self) }
    func testDefaultSize_settings() throws { try AuditRunner.run(bundleID: bundle, screen: "settings", size: nil, in: self) }
    func testLargestAccessibilitySize_settings() throws { try AuditRunner.run(bundleID: bundle, screen: "settings", size: AuditRunner.largest, in: self) }
    func testDefaultSize_settingsPhone() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsPhone", size: nil, in: self) }
    func testLargestAccessibilitySize_settingsPhone() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsPhone", size: AuditRunner.largest, in: self) }
    func testDefaultSize_settingsDevices() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsDevices", size: nil, in: self) }
    func testLargestAccessibilitySize_settingsDevices() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsDevices", size: AuditRunner.largest, in: self) }
    func testDefaultSize_unreachable() throws { try AuditRunner.run(bundleID: bundle, screen: "unreachable", size: nil, in: self) }
    func testLargestAccessibilitySize_unreachable() throws { try AuditRunner.run(bundleID: bundle, screen: "unreachable", size: AuditRunner.largest, in: self) }
    func testDefaultSize_empty() throws { try AuditRunner.run(bundleID: bundle, screen: "empty", size: nil, in: self) }
    func testLargestAccessibilitySize_empty() throws { try AuditRunner.run(bundleID: bundle, screen: "empty", size: AuditRunner.largest, in: self) }
    func testDefaultSize_cardStates() throws { try AuditRunner.run(bundleID: bundle, screen: "cardStates", size: nil, in: self) }
    func testLargestAccessibilitySize_cardStates() throws { try AuditRunner.run(bundleID: bundle, screen: "cardStates", size: AuditRunner.largest, in: self) }
    func testDefaultSize_providerConsent() throws { try AuditRunner.run(bundleID: bundle, screen: "providerConsent", size: nil, in: self) }
    func testLargestAccessibilitySize_providerConsent() throws { try AuditRunner.run(bundleID: bundle, screen: "providerConsent", size: AuditRunner.largest, in: self) }
    func testDefaultSize_startAgent() throws { try AuditRunner.run(bundleID: bundle, screen: "startAgent", size: nil, in: self) }
    func testLargestAccessibilitySize_startAgent() throws { try AuditRunner.run(bundleID: bundle, screen: "startAgent", size: AuditRunner.largest, in: self) }
    func testDefaultSize_inventedCard() throws { try AuditRunner.run(bundleID: bundle, screen: "inventedCard", size: nil, in: self) }
    func testLargestAccessibilitySize_inventedCard() throws { try AuditRunner.run(bundleID: bundle, screen: "inventedCard", size: AuditRunner.largest, in: self) }
    func testDefaultSize_appAccess() throws { try AuditRunner.run(bundleID: bundle, screen: "appAccess", size: nil, in: self) }
    func testLargestAccessibilitySize_appAccess() throws { try AuditRunner.run(bundleID: bundle, screen: "appAccess", size: AuditRunner.largest, in: self) }
    func testDefaultSize_warnings() throws { try AuditRunner.run(bundleID: bundle, screen: "warnings", size: nil, in: self) }
    func testLargestAccessibilitySize_warnings() throws { try AuditRunner.run(bundleID: bundle, screen: "warnings", size: AuditRunner.largest, in: self) }
    func testDefaultSize_warningsDark() throws { try AuditRunner.run(bundleID: bundle, screen: "warningsDark", size: nil, in: self) }
    func testLargestAccessibilitySize_warningsDark() throws { try AuditRunner.run(bundleID: bundle, screen: "warningsDark", size: AuditRunner.largest, in: self) }
    func testDefaultSize_settingsApps() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsApps", size: nil, in: self) }
    func testLargestAccessibilitySize_settingsApps() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsApps", size: AuditRunner.largest, in: self) }
    func testDefaultSize_settingsAppsDark() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsAppsDark", size: nil, in: self) }
    func testLargestAccessibilitySize_settingsAppsDark() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsAppsDark", size: AuditRunner.largest, in: self) }
    func testDefaultSize_routines() throws { try AuditRunner.run(bundleID: bundle, screen: "routines", size: nil, in: self) }
    func testLargestAccessibilitySize_routines() throws { try AuditRunner.run(bundleID: bundle, screen: "routines", size: AuditRunner.largest, in: self) }
    func testDefaultSize_routineEdit() throws { try AuditRunner.run(bundleID: bundle, screen: "routineEdit", size: nil, in: self) }
    func testLargestAccessibilitySize_routineEdit() throws { try AuditRunner.run(bundleID: bundle, screen: "routineEdit", size: AuditRunner.largest, in: self) }
    func testDefaultSize_manyPaths() throws { try AuditRunner.run(bundleID: bundle, screen: "manyPaths", size: nil, in: self) }
    func testLargestAccessibilitySize_manyPaths() throws { try AuditRunner.run(bundleID: bundle, screen: "manyPaths", size: AuditRunner.largest, in: self) }
    func testDefaultSize_sendFails() throws { try AuditRunner.run(bundleID: bundle, screen: "sendFails", size: nil, in: self) }
    func testLargestAccessibilitySize_sendFails() throws { try AuditRunner.run(bundleID: bundle, screen: "sendFails", size: AuditRunner.largest, in: self) }
    func testDefaultSize_visualReply() throws { try AuditRunner.run(bundleID: bundle, screen: "visualReply", size: nil, in: self) }
    func testLargestAccessibilitySize_visualReply() throws { try AuditRunner.run(bundleID: bundle, screen: "visualReply", size: AuditRunner.largest, in: self) }
    func testDefaultSize_choices() throws { try AuditRunner.run(bundleID: bundle, screen: "choices", size: nil, in: self) }
    func testLargestAccessibilitySize_choices() throws { try AuditRunner.run(bundleID: bundle, screen: "choices", size: AuditRunner.largest, in: self) }
}
