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

    /// The list of sessions, and again from each place further down that brings a text into plain sight which wasn't before: what lies under the top bar
    /// or the message field is only reported by the audit, so each text of the list must stand clear of both in one of the audited places.
    private func auditList(_ screen: String, size: String?) throws {
        // Several launches and audits in one row; each still has its own waits.
        executionTimeAllowance = 600
        let args = try XCTUnwrap(AuditRunner.screensByApp[bundle]?.first { $0.0 == screen }?.1)
        try AuditRunner.run(bundleID: bundle, screen: screen, size: size, in: self)
        var (all, clear) = try look(args, size)
        // The sample's sessions, as the list has them.
        for row in ["c1", "c2", "c3", "c4", "c5", "c6", "c7"] {
            let there = args + ["-scrollTo", row], seen = try look(there, size), new = seen.clear.subtracting(clear)
            all.formUnion(seen.all)
            guard !new.isEmpty else { continue }
            print("IW LIST \(screen) \(size ?? "default"): from \(row), \(new.count) more in plain sight: \(new.sorted().joined(separator: " | "))")
            try AuditRunner.run(bundleID: bundle, scene: ("\(screen)-from-\(row)", there), size: size, in: self)
            clear.formUnion(new)
        }
        print("IW LIST \(screen) \(size ?? "default"): \(all.count) texts, \(all.intersection(clear).count) audited in plain sight")
        XCTAssertGreaterThan(all.count, 7)
        XCTAssertEqual(all.subtracting(clear).sorted(), [], "never in plain sight in an audited place")
    }

    /// The texts and buttons the list shows from there, and those of them wholly between the top bar and the fade over the message field.
    private func look(_ args: [String], _ size: String?) throws -> (all: Set<String>, clear: Set<String>) {
        let app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = args + ["-stillMotion"] + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 60))
        defer { app.terminate() }
        // As the audit waits: it must have the list where it stays.
        AuditRunner.settle(app, name: "list", size: size)
        let first = try inSight(app)
        Thread.sleep(forTimeInterval: 3)
        let then = try inSight(app)
        XCTAssertEqual(first.clear, then.clear, "the list still moved: \(args)")
        return then
    }
    private func inSight(_ app: XCUIApplication) throws -> (all: Set<String>, clear: Set<String>) {
        let root = try app.snapshot(), nodes = AuditRunner.descendants(root)
        let bar = try XCTUnwrap(nodes.first { $0.elementType == .navigationBar }, "the top bar").frame
        let field = try XCTUnwrap(nodes.first { $0.identifier == "chrome-composer" }, "the message field").frame
        var all = Set<String>(), clear = Set<String>(), stack: [XCUIElementSnapshot] = [root]
        while let node = stack.popLast() {
            if node.elementType == .navigationBar || ["chrome-composer", "phone-tabs"].contains(node.identifier) { continue }
            stack.append(contentsOf: node.children)
            // (The page behind the open list stands past the screen's edge.)
            guard [.staticText, .button].contains(node.elementType), !node.label.isEmpty, !node.frame.isEmpty, node.frame.minX < root.frame.maxX - 1 else { continue }
            all.insert(node.label)
            if node.frame.minY >= bar.maxY, node.frame.maxY <= field.minY - AuditRunner.composerFadeHeight { clear.insert(node.label) }
        }
        return (all, clear)
    }

    func testDefaultSize_sessions() throws { try auditList("sessions", size: nil) }
    func testLargestAccessibilitySize_sessions() throws { try auditList("sessions", size: AuditRunner.largest) }
    func testDefaultSize_composer() throws { try AuditRunner.run(bundleID: bundle, screen: "composer", size: nil, in: self) }
    func testLargestAccessibilitySize_composer() throws { try AuditRunner.run(bundleID: bundle, screen: "composer", size: AuditRunner.largest, in: self) }
    func testDefaultSize_session() throws { try AuditRunner.run(bundleID: bundle, screen: "session", size: nil, in: self) }
    func testLargestAccessibilitySize_session() throws { try AuditRunner.run(bundleID: bundle, screen: "session", size: AuditRunner.largest, in: self) }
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
    func testDefaultSize_newSession() throws { try AuditRunner.run(bundleID: bundle, screen: "newSession", size: nil, in: self) }
    func testLargestAccessibilitySize_newSession() throws { try AuditRunner.run(bundleID: bundle, screen: "newSession", size: AuditRunner.largest, in: self) }
    func testDefaultSize_longQuestion() throws { try AuditRunner.run(bundleID: bundle, screen: "longQuestion", size: nil, in: self) }
    func testLargestAccessibilitySize_longQuestion() throws { try AuditRunner.run(bundleID: bundle, screen: "longQuestion", size: AuditRunner.largest, in: self) }
    func testDefaultSize_unreachable() throws { try auditList("unreachable", size: nil) }
    func testLargestAccessibilitySize_unreachable() throws { try auditList("unreachable", size: AuditRunner.largest) }
    func testDefaultSize_empty() throws { try AuditRunner.run(bundleID: bundle, screen: "empty", size: nil, in: self) }
    func testLargestAccessibilitySize_empty() throws { try AuditRunner.run(bundleID: bundle, screen: "empty", size: AuditRunner.largest, in: self) }
    func testDefaultSize_visualReply() throws { try AuditRunner.run(bundleID: bundle, screen: "visualReply", size: nil, in: self) }
    func testLargestAccessibilitySize_visualReply() throws { try AuditRunner.run(bundleID: bundle, screen: "visualReply", size: AuditRunner.largest, in: self) }
}
