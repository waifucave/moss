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
    /// Where the session's menu can stand: from its button down to the message box. A row scrolled out of it is still in the tree, and a press there, beside
    /// the menu, closes it.
    private var menuRoom: CGRect?
    /// The same for the menus of the list of sessions, the system's own: they end over its message box, and their entries go on below it unseen.
    private var listRoom: CGRect?
    private func press(_ element: XCUIElement, for time: TimeInterval = 0, line: UInt = #line) {
        XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 40), "\(element)", line: line)
        let box = item("chrome-composer")
        if element.identifier == "session-more", box.exists {
            let top = element.frame.maxY
            menuRoom = CGRect(x: screen.minX, y: top, width: screen.width, height: box.frame.minY - top)
            print("IW ROOM of the session's menu \(menuRoom!)")
        }
        if element.identifier == "sessions-more", box.exists {
            listRoom = CGRect(x: screen.minX, y: screen.minY, width: screen.width, height: box.frame.minY - screen.minY)
            print("IW ROOM of the list's menus \(listRoom!)")
        }
        if time > 0 { element.press(forDuration: time) } else { element.tap() }
    }

    private struct Entry { let label: String, frame: CGRect, room: CGRect?, overKeys: Bool }
    /// The entries of the menu that holds most of `some`: the system's is a list narrower than the screen, ours has a name. (An entry that was scrolled out of
    /// the system's menu is no longer in it, so one alone wouldn't do.)
    private func entries(with some: [String]) throws -> [Entry] {
        let kinds: [XCUIElement.ElementType] = [.button, .switch, .toggle, .menuItem]
        func held(_ box: XCUIElementSnapshot) -> [Entry] {
            // What our own rows scroll in, or the screen where they stand whole. The system's menu says nothing of its own: its frame is as tall as the screen.
            let own = AuditRunner.descendants(box).first { $0.elementType == .scrollView }?.frame ?? screen
            let room = box.elementType == .collectionView ? listRoom : box.identifier == "session-menu" ? menuRoom.map { $0.intersection(own) } ?? own : own
            return AuditRunner.descendants(box).filter { kinds.contains($0.elementType) && !$0.label.isEmpty && !$0.frame.isEmpty }
                .map { Entry(label: $0.label, frame: $0.frame, room: room, overKeys: box.identifier == "attachment-card") }.sorted { $0.frame.minY < $1.frame.minY }
        }
        let menus = AuditRunner.descendants(try app.snapshot()).filter {
            ["session-menu", "attachment-card"].contains($0.identifier) || ($0.elementType == .collectionView && $0.frame.width < screen.width - 1)
        }
        let known = Set(some)
        let best = menus.map(held).map { (rows: $0, held: $0.filter { known.contains($0.label) }.count) }.max { $0.held < $1.held }
        return best.flatMap { $0.held > 0 ? $0.rows : nil } ?? []
    }
    private func takesAPress(_ entry: Entry) -> Bool {
        guard entry.frame.minY >= screen.minY, entry.frame.maxY <= screen.maxY, entry.frame.minX >= screen.minX, entry.frame.maxX <= screen.maxX else { return false }
        if let room = entry.room, entry.frame.minY < room.minY - 1 || entry.frame.maxY > room.maxY + 1 { return false }
        // The plus's card lies in a window over the keyboard, where the test tool calls nothing hittable: there it is the room its rows have that counts.
        if entry.overKeys { return true }
        return app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", entry.label)).allElementsBoundByIndex
            .contains { abs($0.frame.midY - entry.frame.midY) < 2 && abs($0.frame.midX - entry.frame.midX) < 2 && $0.isHittable }
    }

    /// Pulls the menu a part of its way on (`up`: what is further down comes), from the entry in the middle of those in sight: beside the menu it would close.
    /// `other`: from the one beside it, where the last pull moved nothing.
    private func pull(_ now: [Entry], up: Bool, other: Int = 0) -> Bool {
        let near = now.filter(takesAPress)
        guard !near.isEmpty, case let from = near[(near.count / 2 + other) % near.count], let top = now.map(\.frame.minY).min(), let foot = now.map(\.frame.maxY).max() else { return false }
        let room = up ? from.frame.midY - max(top, screen.minY) - 24 : min(foot, screen.maxY) - from.frame.midY - 24
        // A shorter way would be a press.
        let way = max(60, min(160, room))
        let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: from.frame.midX, dy: from.frame.midY))
        start.press(forDuration: 0.01, thenDragTo: start.withOffset(CGVector(dx: 0, dy: up ? -way : way)), withVelocity: .default, thenHoldForDuration: 0.1)
        Thread.sleep(forTimeInterval: 0.4)
        return true
    }

    /// Goes through the open menu to both its ends (one that opens over its button begins at its lower end). `holds`: an entry in sight as it opens. `ends`:
    /// what stands at its first and its last place, so that a menu cut short isn't taken for a whole one. `then`: the entry to press once all were reached.
    private func reach(_ name: String, holds: String, ends: [String], then: String? = nil, line: UInt = #line) throws {
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", holds)).firstMatch.waitForExistence(timeout: 20), "\(name): it didn't open", line: line)
        Thread.sleep(forTimeInterval: 0.8)
        AuditRunner.printScreen("smallest-\(code ? "code" : "moss")-\(name)", header: nil)
        var seen: [String] = [], reached = Set<String>()
        // An entry that opens a choice says the choice after its name.
        func missing() -> [String] { ends.filter { end in !reached.contains { $0 == end || $0.hasPrefix(end + ",") } } }
        func whole() -> Bool { reached.isSuperset(of: seen) && missing().isEmpty }
        for up in [true, false] where !whole() {
            var before: [CGRect] = [], still = 0
            for _ in 0..<25 {
                let now = try entries(with: seen + [holds])
                print("IW AT \(name) \(up ? "down" : "up"): \(now.map { "\($0.label.prefix(14))@\(Int($0.frame.minY))" }.joined(separator: " "))")
                XCTAssertFalse(now.isEmpty, "\(name): the menu is gone after \(seen)", line: line)
                for entry in now {
                    if !seen.contains(entry.label) { seen.append(entry.label) }
                    if !reached.contains(entry.label), takesAPress(entry) { reached.insert(entry.label) }
                }
                if whole() { break }
                // Three times no further: that is its end.
                still = now.map(\.frame) == before ? still + 1 : 0
                before = now.map(\.frame)
                guard still < 3, pull(now, up: up, other: still) else { break }
            }
        }
        print("IW MENU \(code ? "code" : "moss") \(name) on \(Int(screen.width))x\(Int(screen.height)): \(seen.joined(separator: " | "))")
        XCTAssertEqual(seen.filter { !reached.contains($0) }, [], "\(name): these can't be reached", line: line)
        XCTAssertEqual(missing(), [], "\(name): its end never came: \(seen)", line: line)
        AuditRunner.printScreen("smallest-\(code ? "code" : "moss")-\(name)-end", header: nil)
        if let then { try bring(then, known: seen, line: line) }
    }

    /// Presses an entry, scrolled into sight if need be.
    private func bring(_ name: String, known: [String], line: UInt = #line) throws {
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", known)).firstMatch.waitForExistence(timeout: 20), "\(known)", line: line)
        var known = known
        for up in [false, true] {
            var before: [CGRect] = []
            for _ in 0..<25 {
                let now = try entries(with: known)
                print("IW TO \(name) \(up ? "down" : "up"): \(now.map { "\($0.label.prefix(14))@\(Int($0.frame.minY))" }.joined(separator: " "))")
                if let entry = now.first(where: { $0.label == name }), takesAPress(entry) {
                    // Pressed once it stands still: a menu that still runs on takes a press as its stop.
                    Thread.sleep(forTimeInterval: 0.4)
                    guard try entries(with: known).contains(where: { $0.label == name && $0.frame == entry.frame }) else { continue }
                    app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: entry.frame.midX, dy: entry.frame.midY)).tap()
                    Thread.sleep(forTimeInterval: 0.8)
                    return
                }
                guard now.map(\.frame) != before, pull(now, up: up) else { break }
                before = now.map(\.frame)
                known += now.map(\.label)
            }
        }
        XCTFail("\(name) can't be reached", line: line)
    }

    // MARK: MOSS Code

    /// A session of the list, scrolled to: with one seen before it the menus hold Back as well.
    private func see(_ session: String) {
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'list-row' AND label BEGINSWITH %@", session)).firstMatch
        XCTAssertTrue(app.buttons["sessions-more"].firstMatch.waitForExistence(timeout: 40))
        // A row below the screen may not be made yet.
        for _ in 0..<12 where !row.waitForExistence(timeout: 2) || !row.isHittable { app.swipeUp(velocity: .slow) }
        press(row)
    }
    private func list() {
        open(["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace"])
        see("Fix the flaky pairing test")
        press(app.buttons["sidebar-open"].firstMatch)
        press(app.buttons["sessions-more"].firstMatch)
    }
    func testTheListsMenu() throws {
        try XCTSkipUnless(code, "a menu of MOSS Code")
        list()
        try reach("list", holds: "New session", ends: ["New session", "Back", "Search", "Settings"], then: "More")
        try reach("list-more", holds: "Library", ends: ["Library", "Account"])
    }
    func testTheListsAccount() throws {
        try XCTSkipUnless(code, "a menu of MOSS Code")
        list()
        try bring("More", known: ["New session"])
        try bring("Account", known: ["Library"])
        try reach("list-account", holds: "Usage", ends: ["Usage", "Phone apps"])
    }
    func testTheListsView() throws {
        try XCTSkipUnless(code, "a menu of MOSS Code")
        list()
        try bring("View", known: ["New session"])
        try reach("list-view", holds: "Priority", ends: ["Priority", "Session tabs"])
    }

    /// With every entry there is, the ways back and forward too, and what its rows open.
    func testTheSessionsMenu() throws {
        try XCTSkipUnless(code, "a menu of MOSS Code")
        open(["-screen", "session", "-scenario", "branches", "-open", "c1", "-everyPlace"])
        press(app.buttons["sidebar-open"].firstMatch)
        see("Move the settings page")
        press(app.buttons["session-more"].firstMatch)
        XCTAssertTrue(app.buttons["Files"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["Files"].firstMatch.tap()
        press(app.buttons["Done"].firstMatch)
        press(app.buttons["session-more"].firstMatch)
        try reach("session", holds: "New session", ends: ["New session", "Back", "Forward", "More"], then: "More")
        try reach("session-more", holds: "Side chats", ends: ["Side chats", "Session controls"], then: "More")
        try bring("Organize", known: ["New session"])
        try reach("session-organize", holds: "Move", ends: ["Move", "Export session"])
    }

    func testAHeldAnswer() throws {
        try XCTSkipUnless(code, "a menu of MOSS Code")
        open(["-screen", "session", "-scenario", "branches", "-open", "c2", "-everyPlace"])
        let answer = labelled("Starting with profile")
        XCTAssertTrue(answer.waitForExistence(timeout: 40))
        for _ in 0..<8 where !answer.isHittable { app.swipeDown(velocity: .slow) }
        answer.press(forDuration: 1)
        try reach("answer", holds: "Copy", ends: ["Copy", "Go on from here in a new session"])
    }

    func testANewSessionsChoices() throws {
        try XCTSkipUnless(code, "a menu of MOSS Code")
        open(["-screen", "home", "-scenario", "chats"])
        press(app.buttons["Permission mode"].firstMatch)
        try reach("permission", holds: "Use environment settings", ends: ["Use environment settings", "Fully automatic"])
    }

    /// The function keys, at the end of the row over the keyboard: twelve, whatever the person has.
    func testTheTerminalsFunctionKeys() throws {
        try XCTSkipUnless(code, "a menu of MOSS Code")
        open(["-screen", "session", "-open", "c3", "-scenario", "work"])
        press(app.buttons["session-more"].firstMatch)
        try bring("More", known: ["Files"])
        try bring("Terminal", known: ["Terminal", "Browser"])
        press(app.buttons["New terminal"].firstMatch)
        XCTAssertTrue(app.staticTexts["terminal-screen"].firstMatch.waitForExistence(timeout: 10))
        let first = app.buttons["Esc"].firstMatch, all = app.buttons["F1–F12"].firstMatch
        XCTAssertTrue(first.wait(for: \.isHittable, toEqual: true, timeout: 10))
        // Along the row of keys itself: a finger drawn over the keyboard writes a word.
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: screen.width - 40, dy: first.frame.midY))
        for _ in 0..<25 where !(all.exists && all.isHittable && screen.contains(all.frame)) {
            from.press(forDuration: 0.01, thenDragTo: from.withOffset(CGVector(dx: 100 - screen.width, dy: 0)), withVelocity: .default, thenHoldForDuration: 0.1)
        }
        press(all)
        try reach("function-keys", holds: "F1", ends: ["F1", "F12"])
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
        try reach(typing ? "plus-keys" : "plus", holds: "Photos", ends: ["Photos", code ? "Plan" : "Plugins"])
    }

    /// The open message box, with the keys up and with the photos in their place: all it holds stands on the screen over them and takes a press.
    func testTheOpenBoxOverTheKeysAndThePhotos() throws {
        open((code ? ["-screen", "session", "-open", "c2"] : ["-screen", "conversation", "-open", "ember"]) + ["-scenario", "quiet", "-draft", "A short note"])
        let bar = item("chrome-composer")
        XCTAssertTrue(bar.waitForExistence(timeout: 40))
        // By its name: Apple's picker under it has a search field that isn't shown.
        let own = NSPredicate(format: "label == %@", code ? "Work on Studio" : "Message Ember")
        let field = bar.textViews.matching(own).firstMatch.exists ? bar.textViews.matching(own).firstMatch : bar.textFields.matching(own).firstMatch
        func stands(_ on: XCUIElement, _ what: String) {
            Thread.sleep(forTimeInterval: 1.5)
            AuditRunner.printScreen("smallest-\(code ? "code" : "moss")-box-\(what)", header: nil)
            // (The keyboard has a key named Send too.)
            for (name, one) in [("the field", field), ("the plus", app.buttons["Add to message"].firstMatch), ("Send", bar.buttons["Send"].firstMatch)] + (code ? [("the model", app.buttons["composer-model"].firstMatch)] : []) {
                print("IW BOX \(what) \(name) \(one.frame) over \(on.frame)")
                XCTAssertTrue(one.exists && one.isHittable, "\(name) takes a press over the \(what)")
                XCTAssertGreaterThanOrEqual(one.frame.minY, screen.minY, "\(name) over the \(what)"); XCTAssertLessThanOrEqual(one.frame.maxY, on.frame.minY + 1, "\(name) over the \(what)")
            }
        }
        field.tap()
        let keys = app.keyboards.firstMatch
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        stands(keys, "keys")
        app.terminate()
        open((code ? ["-screen", "session", "-open", "c2"] : ["-screen", "conversation", "-open", "ember"]) + ["-scenario", "quiet", "-draft", "A short note", "-attachPhotos", "-controls", "photos"])
        let photos = item("photo-panel")
        XCTAssertTrue(photos.waitForExistence(timeout: 40))
        stands(photos, "photos")
        XCTAssertGreaterThan(photos.frame.height, photos.frame.width / 3, "a whole row of photos at least")
        XCTAssertLessThanOrEqual(photos.frame.maxY, screen.maxY + 8, "the photos end where the screen does")
        XCTAssertTrue(app.buttons["Close photos"].isHittable && app.buttons["Search photos"].isHittable)
        // Pulled up as well, and while a photo is looked for.
        press(app.buttons["Show more photos"].firstMatch)
        XCTAssertTrue(app.buttons["Show fewer photos"].waitForExistence(timeout: 10))
        stands(photos, "photos-up")
        press(app.buttons["Search photos"].firstMatch)
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1.5)
        AuditRunner.printScreen("smallest-\(code ? "code" : "moss")-box-search", header: nil)
        let words = photos.textFields["Search photos"].firstMatch
        print("IW BOX search the field \(field.frame) words \(words.frame) photos \(photos.frame) keys \(keys.frame)")
        XCTAssertLessThanOrEqual(words.frame.maxY, keys.frame.minY + 1, "what is looked for stands over the keys")
        XCTAssertLessThanOrEqual(field.frame.maxY, photos.frame.minY + 1, "the message box stands over the photos")
        XCTAssertTrue(app.buttons["End search"].isHittable)
    }

    func testTheLibrarysFilter() throws {
        open(code ? ["-screen", "sessions", "-scenario", "keptFiles", "-everyPlace"] : ["-screen", "conversation", "-open", "alpha", "-scenario", "keptFiles"])
        press(code ? app.buttons["open-library"].firstMatch : app.buttons["Library"].firstMatch)
        press(app.buttons["library-filter"].firstMatch)
        try reach("library", holds: "All files", ends: ["All files", code ? "View" : "By name"])
    }

    func testTheWatchedScreensMore() throws {
        open(["-screen", code ? "environments" : "home", "-scenario", "screenShare", "-environmentScreen", "Studio"])
        press(app.buttons["screen-more"].firstMatch)
        try reach("screen", holds: "Turn the picture", ends: ["Turn the picture", "Direct touch"])
    }

    func testTheWatchedScreensSound() throws {
        open(["-screen", code ? "environments" : "home", "-scenario", "screenShare", "-environmentScreen", "Studio"])
        press(app.buttons["screen-sound"].firstMatch)
        try reach("screen-sound", holds: "All sound", ends: ["All sound", "No sound"])
    }

    // MARK: MOSS

    /// A held message: the reactions over it and what can be done with it stand on the screen whole. It doesn't scroll.
    func testAHeldMessage() throws {
        try XCTSkipIf(code, "a menu of MOSS")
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
        try XCTSkipIf(code, "a menu of MOSS")
        open(["-screen", "conversation", "-open", "alpha"])
        press(app.buttons["More"].firstMatch)
        press(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'place-'")).firstMatch, for: 1)
        try reach("place", holds: "Reorder", ends: ["Reorder", "Pin to tab bar"])
    }
}
