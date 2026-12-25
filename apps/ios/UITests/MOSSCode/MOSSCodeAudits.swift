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

    /// The list of sessions, audited where it opens and again a page further down, by the finger, until each of its texts stood in plain sight in an
    /// audited place: what lies under the top bar or the message field is only reported by the audit.
    private func auditList(_ screen: String, size: String?) throws {
        let args = try XCTUnwrap(AuditRunner.screensByApp[bundle]?.first { $0.0 == screen }?.1)
        var all = Set<String>(), clear = Set<String>(), places = 0
        try AuditRunner.run(bundleID: bundle, scene: (screen, args), size: size, in: self) { app, pale in
            places += 1
            let here = try self.inSight(app), new = here.clear.filter { !pale.contains(AuditRunner.firstLine($0)) }.subtracting(clear)
            all.formUnion(here.all)
            clear.formUnion(new)
            print("IW LIST \(screen) \(size ?? "default") place \(places): \(new.count) more in plain sight: \(new.sorted().joined(separator: " | "))")
            guard places < 10 else { return false }
            // The card over the list is put away as a person does.
            if here.card { app.descendants(matching: .any)["start-card"].buttons["Close"].firstMatch.tap(); return true }
            guard !all.subtracting(clear).isEmpty else { return false }
            let corner = app.coordinate(withNormalizedOffset: .zero), x = app.frame.midX
            corner.withOffset(CGVector(dx: x, dy: here.open.upperBound - 8))
                .press(forDuration: 0.05, thenDragTo: corner.withOffset(CGVector(dx: x, dy: here.open.lowerBound + 40)), withVelocity: .slow, thenHoldForDuration: 0.3)
            AuditRunner.settle(app, name: "list", size: size)
            return try self.inSight(app).places != here.places
        }
        print("IW LIST \(screen) \(size ?? "default"): \(all.count) texts, \(all.intersection(clear).count) audited in plain sight, \(places) places")
        XCTAssertGreaterThan(all.count, 7)
        XCTAssertEqual(all.subtracting(clear).sorted(), [], "never in plain sight in an audited place")
    }

    private struct Sight { var all = Set<String>(), clear = Set<String>(), places = Set<String>(), card = false, open: ClosedRange<CGFloat> }
    /// The texts and buttons of the list, those of them wholly between the top bar and the message field, and where each stands; of the card over it while
    /// there is one.
    private func inSight(_ app: XCUIApplication) throws -> Sight {
        let root = try app.snapshot(), nodes = AuditRunner.descendants(root)
        let bar = try XCTUnwrap(nodes.first { $0.elementType == .navigationBar }, "the top bar").frame
        let field = try XCTUnwrap(nodes.first { $0.identifier == "chrome-composer" }, "the message field").frame
        let card = nodes.first { $0.identifier == "start-card" }
        let open = card.map { max(0, $0.frame.minY)...min(root.frame.maxY, $0.frame.maxY) } ?? bar.maxY...field.minY
        var sight = Sight(card: card != nil, open: open), stack: [XCUIElementSnapshot] = [card ?? root]
        while let node = stack.popLast() {
            if node.elementType == .navigationBar || ["chrome-composer", "phone-tabs"].contains(node.identifier) { continue }
            stack.append(contentsOf: node.children)
            // (The page behind the open list stands past the screen's edge.)
            guard [.staticText, .button].contains(node.elementType), !node.label.isEmpty, !node.frame.isEmpty, node.frame.minX < root.frame.maxX - 1 else { continue }
            sight.all.insert(node.label)
            sight.places.insert("\(node.label) \(Int(node.frame.minY))")
            if node.frame.minY >= open.lowerBound - 0.5, node.frame.maxY <= open.upperBound + 0.5 { sight.clear.insert(node.label) }
        }
        return sight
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
