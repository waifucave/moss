import XCTest

/// Every menu on the smallest iPhone the apps run on, with the largest letters. No menu fits there, so an entry counts as reached when it takes a press after
/// the menu was scrolled the way a finger scrolls it, whole and inside the screen. What a menu holds is read from the menu: a new entry is checked by itself.
/// CI runs these on that phone, in a job of their own (ios.yml, `smallest`); `Scripts/test_menus.py` fails on a menu that no row here opens and nobody explained.
@MainActor
final class SmallestPhoneUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private lazy var app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
    private var screen: CGRect { app.windows.firstMatch.frame }

    override func setUp() { continueAfterFailure = false }
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        AuditRunner.printScreen("smallest-\(code ? "code" : "moss")-failure-\(name.filter(\.isLetter))", header: nil)
        super.record(issue)
    }

    private func item(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private func labelled(_ words: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
    private func open(_ arguments: [String]) {
        app.launchArguments = arguments + ["-stillMotion", "-UIPreferredContentSizeCategoryName", AuditRunner.largest]
        app.launch()
    }
    private func press(_ element: XCUIElement, for time: TimeInterval = 0, line: UInt = #line) {
        XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 40), "\(element)", line: line)
        if time > 0 { element.press(forDuration: time) } else { element.tap() }
    }

    private struct Entry { let label: String, frame: CGRect; var card: CGRect? = nil }
    /// The entries of the menu that holds `one`: the system's is a list narrower than the screen, ours has a name.
    private func entries(with one: String) throws -> [Entry] {
        let kinds: [XCUIElement.ElementType] = [.button, .switch, .toggle, .menuItem]
        func held(_ box: XCUIElementSnapshot) -> [Entry] {
            AuditRunner.descendants(box).filter { kinds.contains($0.elementType) && !$0.label.isEmpty && !$0.frame.isEmpty }
                .map { Entry(label: $0.label, frame: $0.frame, card: box.identifier == "attachment-card" ? box.frame : nil) }.sorted { $0.frame.minY < $1.frame.minY }
        }
        let menus = AuditRunner.descendants(try app.snapshot()).filter {
            ["session-menu", "attachment-card"].contains($0.identifier) || ($0.elementType == .collectionView && $0.frame.width < screen.width - 1)
        }
        return menus.map(held).first { $0.contains { $0.label == one } } ?? []
    }
    private func takesAPress(_ entry: Entry) -> Bool {
        guard entry.frame.minY >= screen.minY, entry.frame.maxY <= screen.maxY, entry.frame.minX >= screen.minX, entry.frame.maxX <= screen.maxX else { return false }
        // The plus's card lies in a window over the keyboard, where the test tool calls nothing hittable: there it is the card's own room that counts.
        if let card = entry.card { return entry.frame.minY >= card.minY - 1 && entry.frame.maxY <= card.maxY + 1 }
        return app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", entry.label)).allElementsBoundByIndex
            .contains { abs($0.frame.midY - entry.frame.midY) < 2 && abs($0.frame.midX - entry.frame.midX) < 2 && $0.isHittable }
    }

    /// Goes through the open menu from its first entry, `first`, to its end. `last`: what stands there, so that a menu cut short isn't taken for a whole one.
    /// `then`: the entry to press once all were reached.
    private func reach(_ name: String, first: String, last: String, then: String? = nil, line: UInt = #line) throws {
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", first)).firstMatch.waitForExistence(timeout: 20), "\(name): it didn't open", line: line)
        Thread.sleep(forTimeInterval: 0.8)
        AuditRunner.printScreen("smallest-\(code ? "code" : "moss")-\(name)", header: nil)
        var seen: [String] = [], reached = Set<String>(), known = first, before: [CGRect] = [], still = 0
        for _ in 0..<40 {
            let now = try entries(with: known)
            XCTAssertFalse(now.isEmpty, "\(name): the menu that holds \(known) is gone", line: line)
            for entry in now where !seen.contains(entry.label) { seen.append(entry.label) }
            for entry in now where !reached.contains(entry.label) && takesAPress(entry) { reached.insert(entry.label) }
            // Twice no further: a single pull can be taken for a press that thinks better of it.
            still = now.map(\.frame) == before ? still + 1 : 0
            before = now.map(\.frame)
            if still == 2 || (reached.isSuperset(of: seen) && reached.contains(last)) { break }
            // From the lowest entry a finger can lie on, a part of the way up.
            guard let from = now.last(where: takesAPress) else { break }
            known = from.label
            let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: from.frame.midX, dy: from.frame.midY))
            start.press(forDuration: 0.01, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -min(160, from.frame.midY - screen.minY - 60))), withVelocity: .slow, thenHoldForDuration: 0.1)
            Thread.sleep(forTimeInterval: 0.4)
        }
        print("IW MENU \(code ? "code" : "moss") \(name) on \(Int(screen.width))x\(Int(screen.height)): \(seen.joined(separator: " | "))")
        XCTAssertEqual(seen.filter { !reached.contains($0) }, [], "\(name): these can't be reached", line: line)
        XCTAssertTrue(reached.contains(last), "\(name): its end, \(last), never came: \(seen)", line: line)
        AuditRunner.printScreen("smallest-\(code ? "code" : "moss")-\(name)-end", header: nil)
        guard let then else { return }
        for _ in 0..<20 {
            guard let entry = try entries(with: known).first(where: { $0.label == then }), takesAPress(entry) else {
                let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: before.first?.midX ?? screen.midX, dy: screen.midY))
                start.press(forDuration: 0.01, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 160)), withVelocity: .slow, thenHoldForDuration: 0.1)
                known = try entries(with: known).isEmpty ? then : known
                continue
            }
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: entry.frame.midX, dy: entry.frame.midY)).tap()
            return
        }
        XCTFail("\(name): \(then) didn't come back into sight", line: line)
    }

    // MARK: MOSS Code

    private func list(_ path: [String]) {
        open(["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace"])
        press(app.buttons["sessions-more"].firstMatch)
        // An entry further down is scrolled to by the test tool.
        for step in path {
            XCTAssertTrue(app.buttons[step].firstMatch.waitForExistence(timeout: 20), step)
            app.buttons[step].firstMatch.tap()
        }
    }
    func testTheListsMenu() throws {
        guard code else { return }
        list([])
        try reach("list", first: "New session", last: "Settings")
    }
    func testTheListsView() throws {
        guard code else { return }
        list(["View"])
        try reach("list-view", first: "Priority", last: "Session tabs")
    }
    func testTheListsMore() throws {
        guard code else { return }
        list(["More"])
        try reach("list-more", first: "Library", last: "Account")
    }
    func testTheListsAccount() throws {
        guard code else { return }
        list(["More", "Account"])
        try reach("list-account", first: "Usage", last: "Phone apps")
    }

    /// With every entry there is, the way forward too, and what its rows open.
    func testTheSessionsMenu() throws {
        guard code else { return }
        open(["-screen", "session", "-scenario", "branches", "-open", "c1", "-everyPlace"])
        press(app.buttons["session-more"].firstMatch)
        XCTAssertTrue(app.buttons["Files"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["Files"].firstMatch.tap()
        press(app.buttons["Done"].firstMatch)
        press(app.buttons["session-more"].firstMatch)
        try reach("session", first: "New session", last: "More", then: "More")
        try reach("session-more", first: "Session tabs", last: "Session controls", then: "More")
        XCTAssertTrue(app.buttons["Organize"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["Organize"].firstMatch.tap()
        try reach("session-organize", first: "Move", last: "Export session")
    }

    func testAHeldAnswer() throws {
        guard code else { return }
        open(["-screen", "session", "-scenario", "branches", "-open", "c2", "-everyPlace"])
        press(labelled("Starting with profile"), for: 1)
        try reach("answer", first: "Copy", last: "Go on from here in a new session")
    }

    func testANewSessionsChoices() throws {
        guard code else { return }
        open(["-screen", "home", "-scenario", "chats"])
        press(app.buttons["Permission mode"].firstMatch)
        try reach("permission", first: "Use environment settings", last: "Fully automatic")
    }

    // MARK: Both

    /// The message box's plus, with no keyboard up and with one.
    func testThePlus() throws { try plus(typing: false) }
    func testThePlusOverTheKeys() throws { try plus(typing: true) }
    private func plus(typing: Bool) throws {
        open(code ? ["-screen", "session", "-open", "c2", "-scenario", "composerControls", "-everyPlace"] : ["-screen", "conversation", "-open", "ember"])
        let bar = item("chrome-composer")
        XCTAssertTrue(bar.waitForExistence(timeout: 40))
        if typing {
            (bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch).tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        }
        press(app.buttons["Add to message"].firstMatch)
        try reach(typing ? "plus-keys" : "plus", first: "Photos", last: code ? "Plan" : "Plugins")
    }

    func testTheLibrarysFilter() throws {
        open(code ? ["-screen", "sessions", "-scenario", "keptFiles", "-everyPlace"] : ["-screen", "conversation", "-open", "alpha", "-scenario", "keptFiles"])
        press(code ? app.buttons["open-library"].firstMatch : app.buttons["Library"].firstMatch)
        press(app.buttons["library-filter"].firstMatch)
        try reach("library", first: "All files", last: code ? "View" : "By name")
    }

    func testTheWatchedScreensMore() throws {
        open(["-screen", code ? "environments" : "home", "-scenario", "screenShare", "-environmentScreen", "Studio"])
        press(app.buttons["screen-more"].firstMatch)
        try reach("screen", first: "Turn the picture", last: "Direct touch")
    }

    // MARK: MOSS

    /// A held message: the reactions over it and what can be done with it stand on the screen whole. It doesn't scroll.
    func testAHeldMessage() throws {
        guard !code else { return }
        open(["-screen", "conversation", "-open", "ember"])
        press(labelled("platform 3, not 5"), for: 1)
        XCTAssertTrue(app.buttons["Another reaction"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 0.8)
        AuditRunner.printScreen("smallest-moss-held", header: nil)
        for name in ["❤️", "👍", "👎", "😂", "‼️", "✅", "Another reaction", "Reply", "Copy"] {
            let entry = app.buttons[name].firstMatch
            XCTAssertTrue(entry.exists && entry.isHittable && screen.contains(entry.frame), "\(name) \(entry.frame)")
        }
    }

    func testAHeldPlace() throws {
        guard !code else { return }
        open(["-screen", "conversation", "-open", "alpha"])
        press(app.buttons["More"].firstMatch)
        press(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'place-'")).firstMatch, for: 1)
        try reach("place", first: "Reorder", last: "Pin to tab bar")
    }
}
