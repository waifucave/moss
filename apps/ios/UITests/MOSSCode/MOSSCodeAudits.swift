import XCTest

/// A separate row per screen keeps both sizes visible in CI and retries only
/// the failing screen. Every scene in the shared manifest must have both rows.
@MainActor
final class MOSSCodeAudits: XCTestCase {
    private let bundle = "com.waifucave.moss.code.ios"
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

    func testDefaultSize_sessions() throws { try AuditRunner.run(bundleID: bundle, screen: "sessions", size: nil, in: self) }
    func testLargestAccessibilitySize_sessions() throws { try AuditRunner.run(bundleID: bundle, screen: "sessions", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_composer() throws { try AuditRunner.run(bundleID: bundle, screen: "composer", size: nil, in: self) }
    func testLargestAccessibilitySize_composer() throws { try AuditRunner.run(bundleID: bundle, screen: "composer", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_session() throws { try AuditRunner.run(bundleID: bundle, screen: "session", size: nil, in: self) }
    func testLargestAccessibilitySize_session() throws { try AuditRunner.run(bundleID: bundle, screen: "session", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_cards() throws { try AuditRunner.run(bundleID: bundle, screen: "cards", size: nil, in: self) }
    func testLargestAccessibilitySize_cards() throws { try AuditRunner.run(bundleID: bundle, screen: "cards", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_pairScan() throws { try AuditRunner.run(bundleID: bundle, screen: "pairScan", size: nil, in: self) }
    func testLargestAccessibilitySize_pairScan() throws { try AuditRunner.run(bundleID: bundle, screen: "pairScan", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_pairWords() throws { try AuditRunner.run(bundleID: bundle, screen: "pairWords", size: nil, in: self) }
    func testLargestAccessibilitySize_pairWords() throws { try AuditRunner.run(bundleID: bundle, screen: "pairWords", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_settings() throws { try AuditRunner.run(bundleID: bundle, screen: "settings", size: nil, in: self) }
    func testLargestAccessibilitySize_settings() throws { try AuditRunner.run(bundleID: bundle, screen: "settings", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_settingsPhone() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsPhone", size: nil, in: self) }
    func testLargestAccessibilitySize_settingsPhone() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsPhone", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_settingsDevices() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsDevices", size: nil, in: self) }
    func testLargestAccessibilitySize_settingsDevices() throws { try AuditRunner.run(bundleID: bundle, screen: "settingsDevices", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_newSession() throws { try AuditRunner.run(bundleID: bundle, screen: "newSession", size: nil, in: self) }
    func testLargestAccessibilitySize_newSession() throws { try AuditRunner.run(bundleID: bundle, screen: "newSession", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_longQuestion() throws { try AuditRunner.run(bundleID: bundle, screen: "longQuestion", size: nil, in: self) }
    func testLargestAccessibilitySize_longQuestion() throws { try AuditRunner.run(bundleID: bundle, screen: "longQuestion", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_unreachable() throws { try AuditRunner.run(bundleID: bundle, screen: "unreachable", size: nil, in: self) }
    func testLargestAccessibilitySize_unreachable() throws { try AuditRunner.run(bundleID: bundle, screen: "unreachable", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_empty() throws { try AuditRunner.run(bundleID: bundle, screen: "empty", size: nil, in: self) }
    func testLargestAccessibilitySize_empty() throws { try AuditRunner.run(bundleID: bundle, screen: "empty", size: "UICTContentSizeCategoryAXXXL", in: self) }
    func testDefaultSize_visualReply() throws { try AuditRunner.run(bundleID: bundle, screen: "visualReply", size: nil, in: self) }
    func testLargestAccessibilitySize_visualReply() throws { try AuditRunner.run(bundleID: bundle, screen: "visualReply", size: "UICTContentSizeCategoryAXXXL", in: self) }
}
