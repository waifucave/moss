import XCTest

/// What a person presses where the stand-in environment says no the first time and does it the second (`-refusesOnce`).
@MainActor
struct Presses {
    let app: XCUIApplication

    init(_ bundle: String, _ arguments: [String]) {
        app = XCUIApplication(bundleIdentifier: bundle)
        app.launchArguments = ["-stillMotion", "-moss.phone.language", "en"] + arguments
        app.launch()
    }

    /// The button of that name or identifier, once a finger can reach it: further down it is scrolled to. Of several the last one: a question stands over what asked it. `holding`: the words are only part of its name.
    func press(_ name: String, besides: String = "-", holding: Bool = false, within seconds: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) {
        let found = app.buttons.matching(holding ? NSPredicate(format: "label CONTAINS %@", name)
                                                 : NSPredicate(format: "(identifier == %@ OR label == %@) AND identifier != %@", name, name, besides))
        let end = Date().addingTimeInterval(seconds)
        var swipes = 0, looks = 0, looked = Date(), stood: CGRect?
        // A search field lies over the list's foot: a row under it would give the press to it.
        let search = app.searchFields.firstMatch
        func under(_ row: CGRect) -> Bool { search.exists && search.frame.minY > 200 && row.maxY > search.frame.minY - 8 && row.minY < search.frame.maxY }
        // (One look can take a busy machine longer than the whole time: it has a few all the same.)
        while Date() < end || looks < 6 {
            looks += 1
            if let there = found.allElementsBoundByIndex.last(where: { $0.exists && $0.isHittable && $0.isEnabled }), swipes >= 6 || !under(there.frame) {
                // Once it stands still: what comes in over it moves it.
                if there.frame == stood { there.tap(); return }
                stood = there.frame
            } else if swipes < 6, Date().timeIntervalSince(looked) > 2 { app.swipeUp(); swipes += 1; looked = Date() }
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTFail("no \(name) to press, on screen: \(app.staticTexts.allElementsBoundByIndex.prefix(30).map(\.label).joined(separator: " | "))", file: file, line: line)
    }

    func text(_ words: String) -> XCUIElement { app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
    func says(_ words: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(text(words).waitForExistence(timeout: 15), "it says \(words), on screen: \(app.staticTexts.allElementsBoundByIndex.prefix(30).map(\.label).joined(separator: " | "))", file: file, line: line)
    }
    func goes(_ words: String, file: StaticString = #filePath, line: UInt = #line) { XCTAssertTrue(text(words).waitForNonExistence(timeout: 15), words, file: file, line: line) }
    /// Said over the page, and put away.
    func alertSays(_ words: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(app.alerts.staticTexts[words].waitForExistence(timeout: 15), "the alert says \(words): \(app.alerts.firstMatch.exists ? app.alerts.firstMatch.debugDescription : "there is none")", file: file, line: line)
        app.alerts.buttons["OK"].firstMatch.tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForNonExistence(timeout: 10), file: file, line: line)
    }
    func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    func back() { app.navigationBars.firstMatch.buttons.firstMatch.tap() }

    /// The environment's card for the press stands over Settings; its yes.
    func allow(_ title: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(app.navigationBars["Needs you"].waitForExistence(timeout: 15), "its card is there", file: file, line: line)
        says(title, file: file, line: line)
        press("Allow", file: file, line: line)
        XCTAssertTrue(app.navigationBars["Needs you"].waitForNonExistence(timeout: 15), "and goes", file: file, line: line)
    }
}
