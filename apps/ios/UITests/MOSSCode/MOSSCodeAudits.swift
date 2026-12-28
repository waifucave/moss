import XCTest

/// A separate row per screen keeps both sizes visible in CI and retries only
/// the failing screen. Every scene in the shared manifest must have both rows.
@MainActor
final class MOSSCodeAudits: XCTestCase {
    private let bundle = "com.waifucave.moss.code.ios"
    func testDark_settings() throws { try AuditRunner.run(bundleID: bundle, screen: "settings", size: nil, dark: true, in: self) }
    func testDark_newSession() throws { try AuditRunner.run(bundleID: bundle, screen: "newSession", size: nil, dark: true, in: self) }
    func testDark_empty() throws { try AuditRunner.run(bundleID: bundle, screen: "empty", size: nil, dark: true, in: self) }
    func testDark_session() throws { try AuditRunner.run(bundleID: bundle, screen: "session", size: nil, dark: true, in: self) }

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
        var all = Set<String>(), clear = Set<String>(), tops = Set<String>(), ends = Set<String>(), places = 0
        var here: Sight?
        try AuditRunner.run(bundleID: bundle, scene: (screen, args), size: size, in: self) { app, found in
            // Where the texts stand is read before the audit, which may move the list.
            guard let found, let was = here else { here = try self.inSight(app); return true }
            places += 1
            @MainActor func fine(_ texts: Set<String>) -> Set<String> { texts.filter { !found.underBars.contains(AuditRunner.firstLine($0)) } }
            tops.formUnion(fine(was.tops))
            ends.formUnion(fine(was.ends))
            // A text taller than half the space has been read when its start and its end were in it.
            // One that the audit scrolled into view and found readable there has been seen too.
            let new = fine(was.clear).union(tops.intersection(ends)).union(was.all.filter { found.readable.contains(AuditRunner.firstLine($0)) }).subtracting(clear)
            all.formUnion(was.all)
            clear.formUnion(new)
            print("IW LIST \(screen) \(size ?? "default") place \(places): \(new.count) more in plain sight: \(new.sorted().joined(separator: " | "))")
            guard places < 16 else { return false }
            // The card over the list is put away as a person does.
            if was.card {
                app.descendants(matching: .any)["start-card"].buttons["Close"].firstMatch.tap()
                try AuditRunner.stand(app, name: "list", size: size)
                here = try self.inSight(app)
                return true
            }
            guard !all.subtracting(clear).isEmpty else { return false }
            let corner = app.coordinate(withNormalizedOffset: .zero), x = app.frame.midX
            var from = try self.inSight(app)
            // On by the finger, half the space at a time so that nothing is passed over, until something new stands in plain sight; at the list's end it
            // moves no more.
            for _ in 0..<10 {
                corner.withOffset(CGVector(dx: x, dy: from.open.upperBound - 8))
                    .press(forDuration: 0.05, thenDragTo: corner.withOffset(CGVector(dx: x, dy: (from.open.lowerBound + from.open.upperBound) / 2 - 8)), withVelocity: .slow, thenHoldForDuration: 0.3)
                try AuditRunner.stand(app, name: "list", size: size)
                let now = try self.inSight(app), moved = now.places != from.places
                all.formUnion(now.all)
                if !now.clear.subtracting(clear).isEmpty || !now.ends.subtracting(ends).isEmpty || !now.tops.subtracting(tops).isEmpty { here = now; return true }
                guard moved else { return false }
                from = now
            }
            return false
        }
        print("IW LIST \(screen) \(size ?? "default"): \(all.count) texts, \(all.intersection(clear).count) audited in plain sight, \(places) places")
        XCTAssertGreaterThan(all.count, 7)
        XCTAssertEqual(all.subtracting(clear).sorted(), [], "never in plain sight in an audited place")
    }

    private struct Sight { var all = Set<String>(), clear = Set<String>(), tops = Set<String>(), ends = Set<String>(), places = Set<String>(), card = false, open: ClosedRange<CGFloat> }
    /// The texts and buttons of the list, those of them wholly between the top bar and the message field, and where each stands (of one taller
    /// than half of that, whether its start or its end does); of the card over it while there is one.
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
            if node.frame.height > (open.upperBound - open.lowerBound) / 2 {
                if node.frame.minY >= open.lowerBound - 0.5, node.frame.minY < open.upperBound { sight.tops.insert(node.label) }
                if node.frame.maxY <= open.upperBound + 0.5, node.frame.maxY > open.lowerBound { sight.ends.insert(node.label) }
            }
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
