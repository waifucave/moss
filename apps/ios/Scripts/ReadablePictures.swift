import XCTest

/// Used by pictures.sh on both revisions. Check the actual accessibility tree,
/// including controls reached through the sidebar, at the system's largest size.
@MainActor
final class ReadablePictures: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private let app = XCUIApplication()

    private func open(_ arguments: [String]) {
        app.launchArguments = arguments + ["-stillMotion", "-UIPreferredContentSizeCategoryName", AuditRunner.largest]
        app.launch()
    }

    private func button(_ id: String) -> XCUIElement { app.buttons[id].firstMatch }

    private func press(_ id: String) throws {
        let control = button(id)
        guard control.waitForExistence(timeout: 30) else { return XCTFail("Missing \(id)") }
        XCTAssertFalse(control.label.isEmpty, id)
        // The system menu may scroll at this size. XCTest scrolls a row into
        // view when tapping it, just as a person can navigate to the next row.
        control.tap()
    }

    private func check(_ name: String, _ target: XCUIElement) throws {
        XCTAssertTrue(target.waitForExistence(timeout: 30), name)
        AuditRunner.settle(app, name: name, size: AuditRunner.largest)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("readable-\(name).png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: file, options: .atomic)
        let nodes = AuditRunner.descendants(try app.snapshot())
        let controls = nodes.filter { [.button, .searchField, .switch, .textField].contains($0.elementType) }
        XCTAssertFalse(controls.isEmpty, name)
        print("IW READ \(name): \(controls.count) controls, \(app.frame.size), \(controls.map { $0.label }.joined(separator: " | "))")
        XCTAssertFalse(target.label.isEmpty, name)
        XCTAssertTrue(target.isHittable, "\(name): \(target.label) is covered")
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .trait])
    }

    func testSettings() throws {
        open(["-screen", "settings"])
        try check("settings", SettingsTabsChecks.element(app, "settings-tab-phone"))
    }

    func testLibrary() throws {
        if code {
            open(["-screen", "sessions", "-scenario", "keptFiles"])
            try press("open-library")
        } else {
            open(["-screen", "conversation", "-scenario", "keptFiles", "-open", "alpha", "-settingsTab", "library"])
        }
        try check("library", button("library-filter"))
    }

    func testRoutines() throws {
        if code {
            open(["-screen", "sessions", "-scenario", "work", "-everyPlace"])
            try press("sessions-more")
            try press("More")
            try press("Routines")
            XCTAssertTrue(app.staticTexts["No coding routines"].firstMatch.waitForExistence(timeout: 10))
            try check("routines", button("New routine"))
        } else {
            open(["-screen", "conversation", "-open", "alpha", "-settingsTab", "routines"])
            try check("routines", SettingsTabsChecks.element(app, "routines-search"))
        }
    }

    func testNotifications() throws {
        if code {
            open(["-screen", "notices", "-scenario", "notices"])
            try check("notices", button("Dismiss all"))
        } else {
            open(["-screen", "cards", "-scenario", "warnings"])
            try check("notifications", button("Close"))
        }
    }

    // At the largest size the transcript extends behind the session bar.
    // XCTest can report a hittable button there even when a tap hits the bar.
    private func revealCommand(_ live: XCUIElement) throws {
        AuditRunner.settle(app, name: "command", size: AuditRunner.largest)
        let header = SettingsTabsChecks.element(app, "session-top")
        let composer = SettingsTabsChecks.element(app, "chrome-composer")
        XCTAssertTrue(header.waitForExistence(timeout: 10))
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        let window = app.windows.firstMatch
        let corner = window.coordinate(withNormalizedOffset: .zero)
        for _ in 0..<8 {
            let top = header.frame.maxY + (AuditRunner.headerSoftEdge["session-top"] ?? 0)
            let bottom = composer.frame.minY - AuditRunner.composerFadeHeight
            let frame = live.frame
            print("IW READ command button \(frame) between \(top) and \(bottom)")
            guard bottom - top >= frame.height else { return XCTFail("No room to read View live output") }
            if frame.minY >= top && frame.maxY <= bottom && live.isHittable { return }
            // Drag in the transcript only. Keep the end of the drag still
            // so the button doesn't coast under the opposite bar.
            let distance = min((bottom - top) * 0.6, abs((top + bottom) / 2 - frame.midY) + 10)
            let dy = frame.midY < (top + bottom) / 2 ? distance : -distance
            let start = corner.withOffset(CGVector(dx: window.frame.width / 2, dy: (top + bottom - dy) / 2 - window.frame.minY))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy)),
                        withVelocity: XCUIGestureVelocity(rawValue: 180), thenHoldForDuration: 0.3)
            AuditRunner.settle(app, name: "command", size: AuditRunner.largest)
        }
        XCTFail("View live output did not come clear of both bars")
    }

    func testConversation() throws {
        if code {
            open(["-screen", "session", "-scenario", "quietLines", "-open", "c1"])
            try press("finished-tasks")
            XCTAssertTrue(button("finished-task-crates").waitForExistence(timeout: 10))
            try check("steps", button("session-more"))
            open(["-screen", "session", "-scenario", "work", "-open", "c3"])
            let live = button("view-live-output")
            XCTAssertTrue(live.waitForExistence(timeout: 30))
            try revealCommand(live)
            try check("command", live)
            try revealCommand(live)
            live.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            XCTAssertTrue(app.navigationBars["Task"].firstMatch.waitForExistence(timeout: 15))
            // Output is fetched only while its list row is visible. The
            // command above it can itself be taller than a phone at this size.
            let output = SettingsTabsChecks.element(app, "task-output")
            let list = app.collectionViews.firstMatch
            guard list.waitForExistence(timeout: 15) else { return XCTFail("The task list did not open") }
            for _ in 0..<8 where !output.exists {
                list.swipeUp()
                AuditRunner.settle(app, name: "output", size: AuditRunner.largest)
            }
            XCTAssertTrue(output.waitForExistence(timeout: 15))
            XCTAssertTrue(output.label.contains("12 passed"))
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("readable-output.png")
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: file, options: .atomic)
        } else {
            open(["-screen", "conversation", "-open", "alpha"])
            // A tall card must open at its heading. Scroll inside the card,
            // just as CardGateUITests does, before checking its answers.
            let deny = button("Deny")
            XCTAssertTrue(deny.waitForExistence(timeout: 30))
            let window = app.windows.firstMatch
            let card = SettingsTabsChecks.element(app, "chrome-composer")
            XCTAssertTrue(card.waitForExistence(timeout: 10))
            for _ in 0..<8 {
                if deny.isHittable && card.frame.contains(deny.frame) { break }
                let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
                start.press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)))
                AuditRunner.settle(app, name: "waiting", size: AuditRunner.largest)
            }
            try check("waiting", deny)
            XCTAssertTrue(card.frame.contains(deny.frame), "Deny must be wholly visible inside the card")
            XCTAssertTrue(button("Allow").exists)
            deny.tap()
            XCTAssertTrue(deny.waitForNonExistence(timeout: 10))
        }
    }
}
