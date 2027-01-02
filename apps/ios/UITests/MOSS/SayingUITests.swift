import XCTest

/// What a person does at the message box and with a message, on an iPhone and on an iPad: an answer sent in a thread, a reaction given and taken off, words and
/// a picture pasted, and what was half written while a permission card has the box. Each with its pictures, light, dark and at the largest letters.
@MainActor
final class SayingUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
    private var look = "light"
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    private func item(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private func labelled(_ format: String, _ words: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: format, words)).firstMatch }
    private var bar: XCUIElement { item("chrome-composer") }
    private var field: XCUIElement { bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch }

    private func each(_ looks: [String], _ does: () throws -> Void) rethrows {
        for look in looks { self.look = look; try does() }
    }
    private static let looks = ["light", "dark"], largest = ["largest"]
    private func open(_ arguments: [String]) {
        app.launchArguments = arguments + ["-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            + (look == "largest" ? ["-UIPreferredContentSizeCategoryName", AuditRunner.largest] : [])
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        if pad { Thread.sleep(forTimeInterval: 2); XCUIDevice.shared.orientation = .landscapeLeft; Thread.sleep(forTimeInterval: 2) }
        XCTAssertTrue(bar.waitForExistence(timeout: 40))
    }
    /// For the picture job, and small in the log, which is all that a green run keeps.
    private func shot(_ name: String) throws {
        Thread.sleep(forTimeInterval: 1)
        let device = pad ? "wide" : "tall"
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("moss-\(device)-say-\(name)-\(look).png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: url, options: .atomic)
        AuditRunner.printScreen("say-\(device)-\(name)-\(look)", header: nil)
    }
    private func press(_ element: XCUIElement, line: UInt = #line) {
        XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 20), "\(element)", line: line)
        element.tap()
    }

    func testAnAnswerIsSentInItsThread() throws { try answerInAThread(Self.looks) }
    func testAnAnswerIsSentInItsThreadLargest() throws { try answerInAThread(Self.largest) }
    private func answerInAThread(_ looks: [String]) throws {
        try each(looks) {
            open(["-screen", "conversation", "-open", "ember"])
            press(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reply to: Both are now'")).firstMatch)
            let thread = item("reply-thread")
            XCTAssertTrue(thread.waitForExistence(timeout: 10))
            press(field)
            field.typeText("Then I will wait at platform 3")
            try shot("thread-writing")
            press(bar.buttons["Send"].firstMatch)
            let sent = thread.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'wait at platform 3'")).firstMatch
            XCTAssertTrue(sent.waitForExistence(timeout: 10), "it stands in the thread")
            XCTAssertLessThanOrEqual(sent.frame.maxY, bar.frame.minY + 1, "over the message box")
            XCTAssertTrue(((field.value as? String) ?? "").isEmpty || field.value as? String == "Reply", "the box is empty again: \(field.value ?? "")")
            try shot("thread-sent")
            // Beside the sent message, as a person leaves it: at the top a tap is the system's, which scrolls up.
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: sent.frame.minX - 40, dy: sent.frame.maxY - 8)).tap()
            XCTAssertTrue(thread.waitForNonExistence(timeout: 10))
            XCTAssertTrue(labelled("label CONTAINS %@", "wait at platform 3").waitForExistence(timeout: 10), "and in the chat")
            try shot("thread-after")
        }
    }

    func testAReactionIsGivenAndTakenOff() throws { try reaction(Self.looks) }
    func testAReactionIsGivenAndTakenOffLargest() throws { try reaction(Self.largest) }
    private func reaction(_ looks: [String]) throws {
        try each(looks) {
            open(["-screen", "conversation", "-open", "ember"])
            let said = labelled("label CONTAINS %@", "platform 3, not 5"), mine = labelled("label == %@", "Your reaction: ✅")
            @MainActor func hold() {
                XCTAssertTrue(said.wait(for: \.isHittable, toEqual: true, timeout: 40))
                said.press(forDuration: 1)
                XCTAssertTrue(app.buttons["Another reaction"].wait(for: \.isHittable, toEqual: true, timeout: 10))
            }
            hold()
            try shot("held")
            press(app.buttons["✅"].firstMatch)
            XCTAssertTrue(mine.waitForExistence(timeout: 10))
            try shot("reaction")
            // A press on it takes it off.
            press(mine)
            XCTAssertTrue(mine.waitForNonExistence(timeout: 10))
            try shot("reaction-off")
            // And so does the same one in the row over the held message.
            hold()
            press(app.buttons["✅"].firstMatch)
            XCTAssertTrue(mine.waitForExistence(timeout: 10))
            hold()
            XCTAssertTrue(app.buttons["✅"].firstMatch.isSelected)
            press(app.buttons["✅"].firstMatch)
            XCTAssertTrue(mine.waitForNonExistence(timeout: 10))
        }
    }

    /// By the system's own Paste, which asks nothing.
    private func paste() {
        field.press(forDuration: 1.2)
        let entry = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Paste' AND elementType IN %@", [XCUIElement.ElementType.menuItem.rawValue, XCUIElement.ElementType.button.rawValue])).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "the field offers Paste")
        entry.tap()
    }

    private static var picture: UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 400, height: 300)).image { page in
            UIColor.systemTeal.setFill(); page.fill(CGRect(x: 0, y: 0, width: 400, height: 300))
            UIColor.white.setFill(); page.cgContext.fillEllipse(in: CGRect(x: 125, y: 75, width: 150, height: 150))
        }
    }

    /// Out of another field (a form's in an answer) straight into the box: Paste is the box's from the first moment.
    func testAPictureIsPastedStraightOutOfAnotherField() throws {
        UIPasteboard.general.image = Self.picture
        open(["-screen", "conversation", "-scenario", "visualReply"])
        let name = item("visual-reply-v8").textFields["Name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 20))
        for _ in 0..<8 where !name.isHittable { app.swipeUp(velocity: .slow) }
        press(name)
        name.typeText("Ann")
        press(field)
        paste()
        XCTAssertTrue(app.buttons["Remove picture"].firstMatch.waitForExistence(timeout: 15), "the picture goes along")
        XCTAssertEqual(name.value as? String, "Ann", "the form keeps its words")
    }

    func testWordsAndAPictureArePasted() throws { try pasted(Self.looks) }
    func testWordsAndAPictureArePastedLargest() throws { try pasted(Self.largest) }
    private func pasted(_ looks: [String]) throws {
        try each(looks) {
            open(["-screen", "conversation", "-open", "ember"])
            press(field)
            UIPasteboard.general.string = "The train leaves at 9:40"
            paste()
            let has = NSPredicate { _, _ in ((self.field.value as? String) ?? "").contains("The train leaves at 9:40") }
            XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: has, evaluatedWith: nil)], timeout: 10), .completed)
            UIPasteboard.general.image = Self.picture
            paste()
            XCTAssertTrue(app.buttons["Remove picture"].firstMatch.waitForExistence(timeout: 15), "the picture goes along")
            XCTAssertTrue(((field.value as? String) ?? "").contains("The train leaves at 9:40"), "the words stay")
            try shot("pasted")
            press(bar.buttons["Send"].firstMatch)
            XCTAssertTrue(app.buttons["Remove picture"].firstMatch.waitForNonExistence(timeout: 10))
            XCTAssertTrue(labelled("label CONTAINS %@", "The train leaves at 9:40").waitForExistence(timeout: 10))
            try shot("pasted-sent")
        }
    }

    func testWhatWasHalfWrittenIsKeptWhileACardHasTheBox() throws { try kept(Self.looks) }
    func testWhatWasHalfWrittenIsKeptWhileACardHasTheBoxLargest() throws { try kept(Self.largest) }
    private func kept(_ looks: [String]) throws {
        try each(looks) {
            open(["-screen", "conversation", "-open", "alpha", "-draft", "Could you also write up what changed this week"])
            let deny = app.buttons["Deny"].firstMatch, kept = bar.staticTexts["kept-draft"].firstMatch
            XCTAssertTrue(kept.waitForExistence(timeout: 30))
            XCTAssertEqual(kept.label, "Your draft is kept until you answer")
            try shot("kept")
            for _ in 0..<8 where !deny.isHittable { bar.swipeUp(velocity: .slow) }
            press(deny)
            XCTAssertTrue(deny.waitForNonExistence(timeout: 10))
            XCTAssertTrue(field.waitForExistence(timeout: 10))
            XCTAssertTrue((field.value as? String ?? "").hasPrefix("Could you also write up"), "the draft is there: \(field.value ?? "")")
            try shot("kept-back")
        }
    }
}
