import XCTest

/// What a person does in MOSS Code, with the ordinary mishaps: words typed and the page changed under them, a sheet swiped away, a step back.
extension XCUIElement {
    /// What a field holds, as words.
    fileprivate var stringValue: String { value as? String ?? "" }
}

@MainActor
final class CodeHuntUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")

    /// What the screen held, kept with a failure.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "view hierarchy at failure"; tree.lifetime = .keepAlways
        issue.add(tree)
        super.record(issue)
    }
    private func launch(_ arguments: [String]) {
        app.launchArguments = arguments + ["-stillMotion"]
        app.launch()
    }
    /// The start page's one box, on one line or grown.
    private var words: XCUIElement { app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch }

    func testTheStartBoxStaysWithItsWordsWhileAnotherEnvironmentIsRead() {
        launch(["-screen", "home", "-scenario", "codeLayout", "-slowStart"])
        let here = app.buttons["Studio"].firstMatch
        XCTAssertTrue(app.staticTexts["What shall we work on?"].waitForExistence(timeout: 40))
        XCTAssertTrue(words.waitForExistence(timeout: 20))
        words.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        words.typeText("Read the log")
        XCTAssertTrue(here.waitForExistence(timeout: 10))
        here.tap()
        let other = app.buttons["Notebook"].firstMatch
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        // The other environment takes three seconds to answer (`-slowStart`): the box is there all along.
        XCTAssertFalse(words.waitForNonExistence(timeout: 2), "the box stays while the other environment is read")
        XCTAssertEqual(words.value as? String, "Read the log")
    }

    func testWordsInASideChatsBoxStandAfterGoingBackToTheList() {
        launch(["-screen", "session", "-open", "c1", "-scenario", "sideChats"])
        let waits = app.buttons["side-chat-waits"]
        XCTAssertTrue(waits.waitForExistence(timeout: 30))
        waits.tap()
        let back = app.buttons["side-chats-back"]
        XCTAssertTrue(back.waitForExistence(timeout: 15))
        back.tap()
        let other = app.buttons["side-chat-side2"]
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        XCTAssertTrue(app.descendants(matching: .any)["You: Why does the test wait at all?"].firstMatch.waitForExistence(timeout: 15))
        // The sheet's box is the last one that says "Message": the session's own is under it.
        func field() -> XCUIElement {
            let boxes = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d)", "Message",
                                                                            XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue))
            return boxes.element(boundBy: max(boxes.count - 1, 0))
        }
        XCTAssertTrue(field().waitForExistence(timeout: 10))
        field().tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        field().typeText("and the next one")
        back.tap()
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        other.tap()
        XCTAssertTrue(field().waitForExistence(timeout: 10))
        XCTAssertEqual(field().value as? String, "and the next one")
    }

    private func press(_ name: String) {
        let entry = app.buttons[name].firstMatch
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 20), name)
        entry.tap()
    }
    /// A place or an action by the list's search, where its row is on the screen at once.
    private func search(_ words: String) {
        press("sessions-more")
        let open = app.buttons.matching(identifier: "sessions-search").firstMatch
        XCTAssertTrue(open.wait(for: \.isHittable, toEqual: true, timeout: 60))
        open.tap()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.wait(for: \.isHittable, toEqual: true, timeout: 20))
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        field.typeText(words)
    }
    /// From the sheet's bar to the foot of the screen: a swipe within the bar is too short to move a sheet.
    private func swipeAway(_ bar: String) {
        app.navigationBars[bar].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
    }
    private func type(_ words: String, in field: XCUIElement) {
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        field.typeText(words)
    }

    func testASideQuestionWaitsAfterItsSheetIsClosed() {
        launch(["-screen", "session", "-open", "c2", "-scenario", "branches"])
        XCTAssertTrue(app.descendants(matching: .any)["session-title"].firstMatch.waitForExistence(timeout: 30))
        func openSideChats() {
            app.buttons["session-more"].tap()
            let menu = app.descendants(matching: .any)["session-menu"].firstMatch
            let more = menu.buttons["More"].firstMatch
            XCTAssertTrue(more.waitForExistence(timeout: 10))
            more.tap()
            let entry = menu.buttons["Side chats"].firstMatch
            XCTAssertTrue(entry.waitForExistence(timeout: 20))
            entry.tap()
        }
        let field = app.descendants(matching: .any)["side-ask-field"].firstMatch
        openSideChats()
        type("How long does it take? どのくらい", in: field)
        press("Done")
        XCTAssertTrue(field.waitForNonExistence(timeout: 10))
        openSideChats()
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        XCTAssertTrue(field.wait(for: \.stringValue, toEqual: "How long does it take? どのくらい", timeout: 10))
    }

    func testANewProjectWithANameStaysUnderASwipe() {
        launch(["-screen", "home", "-scenario", "projects"])
        press("new-project")
        let name = app.textFields["project-name"]
        type("Cart 買い物", in: name)
        swipeAway("New project")
        XCTAssertFalse(name.waitForNonExistence(timeout: 3), "the typed name is not thrown away by a swipe")
        XCTAssertEqual(name.value as? String, "Cart 買い物")
        press("Cancel")
        XCTAssertTrue(name.waitForNonExistence(timeout: 10))
    }

    /// The sample project's page, by the list's search. Two rows: one walk through both outlasts a row's time on a busy machine.
    private func openProject(_ extra: [String] = []) -> XCUIElement {
        launch(["-screen", "sessions", "-scenario", "work"] + extra)
        search("shop")
        press("search-project-c3")
        let bar = app.navigationBars["Shop"].firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 15))
        return bar
    }

    func testARefusedProjectChangeKeepsTheDraft() {
        _ = openProject(["-workspaceRefused"])
        app.segmentedControls.buttons["Context"].firstMatch.tap()
        press("Edit project")
        let name = app.textFields["Name"].firstMatch
        type(" 2", in: name)
        let draft = name.stringValue
        press("Save")
        for _ in 0..<4 where !app.staticTexts["The project is finished."].exists { app.swipeUp() }
        XCTAssertTrue(app.staticTexts["The project is finished."].waitForExistence(timeout: 10))
        for _ in 0..<4 where !name.isHittable { app.swipeDown() }
        XCTAssertEqual(name.stringValue, draft)
    }

    func testARefusedProjectMessageKeepsTheDraft() {
        let bar = openProject(["-workspaceRefused"])
        let field = app.descendants(matching: .any)["project-message"].firstMatch
        let send = app.descendants(matching: .any)["project-send"].firstMatch
        // Scroll the list inside the panel, above the keyboard. A swipe across the whole window can land on the keys.
        func reveal(_ row: XCUIElement) {
            let from = bar.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 1)).withOffset(CGVector(dx: 0, dy: 210))
            for _ in 0..<4 where !row.isHittable {
                from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -170)), withVelocity: .fast, thenHoldForDuration: 0.1)
            }
        }
        reveal(send)
        XCTAssertTrue(send.waitForExistence(timeout: 10))
        type("Review the draft", in: field)
        reveal(send)
        XCTAssertTrue(send.wait(for: \.isHittable, toEqual: true, timeout: 20))
        XCTAssertTrue(send.isEnabled)
        send.tap()
        let refusal = app.staticTexts["The project is finished."]
        reveal(refusal)
        XCTAssertTrue(refusal.waitForExistence(timeout: 10))
        XCTAssertEqual(field.stringValue, "Review the draft")
    }

    func testRefusedInstructionsKeepTheWords() {
        launch(["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace", "-workspaceRefused"])
        search("Instructions")
        press("Instructions and memory")
        press("Personal instructions")
        let field = app.textViews.firstMatch
        type("Check the draft", in: field)
        press("Save")
        XCTAssertTrue(app.staticTexts["The folder is read only."].waitForExistence(timeout: 10))
        XCTAssertEqual(field.stringValue, "Check the draft")
    }

    func testARefusedPauseKeepsTheSchedule() {
        launch(CodePanels.list + ["-workspaceRefused"])
        CodePanels(app: app).newRoutine()
        type("Morning review", in: app.textFields["code-routine-name"].firstMatch)
        type("Look at the draft", in: app.descendants(matching: .any)["code-routine-instructions"].firstMatch)
        press("code-routine-save")
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Morning review'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        row.tap()
        press("Pause schedule")
        XCTAssertTrue(app.staticTexts["The routine is busy."].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Pause schedule"].firstMatch.exists)
    }

    func testAProjectsChangesStayUnderASwipe() {
        _ = openProject()
        app.segmentedControls.buttons["Context"].firstMatch.tap()
        press("Edit project")
        let name = app.textFields["Name"].firstMatch
        type(" 2", in: name)
        let typed = name.value as? String
        swipeAway("Edit project")
        XCTAssertFalse(name.waitForNonExistence(timeout: 3), "the change is not thrown away by a swipe")
        XCTAssertEqual(name.value as? String, typed)
        press("Cancel")
        XCTAssertTrue(name.waitForNonExistence(timeout: 10))
    }

    func testAMessageToAllSessionsStaysOverAStepBack() {
        let bar = openProject()
        // By its own name: the start box, off to the side, says "Message" too.
        let message = app.descendants(matching: .any)["project-message"].firstMatch
        for _ in 0..<4 where !message.isHittable { app.swipeUp() }
        type("Stop after the tests.", in: message)
        bar.buttons.firstMatch.tap()
        // The search stands as it was left.
        press("search-project-c3")
        XCTAssertTrue(bar.waitForExistence(timeout: 15))
        for _ in 0..<4 where !message.isHittable { app.swipeUp() }
        XCTAssertTrue(message.wait(for: \.stringValue, toEqual: "Stop after the tests.", timeout: 10))
    }

    func testWrittenInstructionsNotSavedAreThereAfterAStepBack() {
        launch(["-screen", "sessions", "-scenario", "threeHosts", "-everyPlace"])
        search("Instructions")
        press("Instructions and memory")
        press("Personal instructions")
        let words = app.textViews.firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 15))
        words.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        words.typeText("Run the tests first.")
        app.navigationBars["Personal instructions"].buttons.firstMatch.tap()
        press("Personal instructions")
        XCTAssertTrue(words.waitForExistence(timeout: 15))
        XCTAssertTrue(words.wait(for: \.stringValue, toEqual: "Run the tests first.", timeout: 10))
    }

    func testARefusedFileNameStaysForCorrection() {
        launch(["-screen", "sessions", "-scenario", "work", "-workspaceRefused"])
        press("open-library")
        press("library-new-file")
        let name = app.textFields["library-new-name"]
        type("Notes", in: name)
        press("Create")
        let why = app.staticTexts["That name is unavailable."]
        for _ in 0..<4 where !why.exists { app.swipeUp() }
        XCTAssertTrue(why.waitForExistence(timeout: 10))
        for _ in 0..<4 where !name.isHittable { app.swipeDown() }
        XCTAssertEqual(name.stringValue, "Notes")
    }

    func testASheetWithWordsInItStaysUnderASwipeAndCancelClosesIt() {
        launch(["-screen", "sessions", "-scenario", "work"])
        press("open-library")
        press("library-new-file")
        let name = app.textFields["library-new-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap(); name.typeText("Plan 予定")
        // From the bar to the foot of the screen: a swipe within the bar is too short to move a sheet.
        app.navigationBars["New file"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        XCTAssertFalse(name.waitForNonExistence(timeout: 3), "the typed name is not thrown away by a swipe")
        XCTAssertEqual(name.value as? String, "Plan 予定")
        press("Cancel")
        XCTAssertTrue(name.waitForNonExistence(timeout: 10))
    }
}
