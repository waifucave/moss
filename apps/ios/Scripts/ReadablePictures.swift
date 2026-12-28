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
            open(["-screen", "sessions", "-scenario", "quiet", "-everyPlace"])
            try press("sessions-more")
            try press("More")
            try press("Routines")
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

    func testConversation() throws {
        if code {
            open(["-screen", "session", "-scenario", "quietLines", "-open", "c1"])
            try press("finished-tasks")
            XCTAssertTrue(button("finished-task-crates").waitForExistence(timeout: 10))
            try check("steps", button("session-more"))
            open(["-screen", "session", "-scenario", "work", "-open", "c3"])
            let live = button("view-live-output")
            XCTAssertTrue(live.waitForExistence(timeout: 30))
            if !live.isHittable { app.swipeDown() }
            try check("command", live)
            try press("view-live-output")
            XCTAssertTrue(SettingsTabsChecks.element(app, "task-output").waitForExistence(timeout: 15))
        } else {
            open(["-screen", "conversation", "-open", "alpha"])
            try check("waiting", button("Deny"))
            XCTAssertTrue(button("Allow").exists)
        }
    }
}
