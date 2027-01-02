import XCTest

/// What the audit leaves to a header, on made-up trees (no app is started): text of the conversation under the header or its soft
/// edge is said and not failed; the header's own text and text clear of the edge fail.
@MainActor
final class AuditRulesTests: XCTestCase {
    private final class Node: NSObject, XCUIElementSnapshot {
        let identifier: String, frame: CGRect, label: String, elementType: XCUIElement.ElementType
        let value: Any?
        let children: [any XCUIElementSnapshot]
        let title = "", placeholderValue: String? = nil
        let isEnabled = true, isSelected = false, hasFocus = false
        let horizontalSizeClass = XCUIElement.SizeClass.unspecified, verticalSizeClass = XCUIElement.SizeClass.unspecified
        let dictionaryRepresentation: [XCUIElement.AttributeName: Any] = [:]
        init(_ type: XCUIElement.ElementType, _ label: String = "", id: String = "", value: Any? = nil, _ frame: CGRect, _ children: [Node] = []) {
            elementType = type; self.label = label; identifier = id; self.value = value; self.frame = frame; self.children = children
        }
    }

    /// A header's frame ends at 122; `words` is its own text, as the audit names it.
    private func screen(_ header: String, saying title: Node) -> [any XCUIElementSnapshot] {
        AuditRunner.descendants(Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [
            Node(.other, id: header, CGRect(x: 0, y: 62, width: 402, height: 60), [title]),
            Node(.other, id: "chrome-composer", CGRect(x: 0, y: 740, width: 402, height: 54)),
        ]))
    }

    private let headers: [(String, CGFloat)] = AuditRunner.headerSoftEdge.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
    private var title: Node { Node(.staticText, "Fix the settings page", id: "session-title", value: "Studio, moss", CGRect(x: 76, y: 66, width: 250, height: 44)) }

    func testTheLargestSizeIsOneIOSKnows() {
        XCTAssertEqual(AuditRunner.largest, UIContentSizeCategory.accessibilityExtraExtraExtraLarge.rawValue)
    }

    func testOnlyTheTwoAllowedTextsAreMeasuredInThePicture() {
        let place = CGRect(x: 318, y: 70, width: 64, height: 36), row = CGRect(x: 24, y: 700, width: 354, height: 44)
        let done = Node(.button, "Done", place), cancel = Node(.button, "Cancel", CGRect(x: 16, y: 70, width: 80, height: 36)), save = Node(.button, "Save", CGRect(x: 110, y: 70, width: 64, height: 36))
        let loose = Node(.button, "Done", CGRect(x: 300, y: 400, width: 64, height: 36))
        let folder = Node(.textField, "Working folder", id: "code-routine-folder", value: "home/Studio/moss", row)
        let name = Node(.textField, "Name", id: "code-routine-name", value: "home/Studio/moss", row)
        let other = Node(.textField, "Working folder", id: "code-routine-folder", value: "home/Studio/notes", row)
        let nodes = AuditRunner.descendants(Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [
            Node(.navigationBar, "", CGRect(x: 0, y: 62, width: 402, height: 60), [done, cancel, save]), loose, folder, name, other,
        ]))
        @MainActor func measured(_ element: Node, _ screen: String, size: String? = nil, app: String = "com.waifucave.moss.code.ios") -> AuditRunner.Measured? {
            AuditRunner.measured(app: app, screen: screen, size: size, element: element, in: nodes)
        }
        XCTAssertEqual(measured(done, "terminal"), .barWord("Done"))
        XCTAssertEqual(measured(folder, "codeRoutine-dark"), .field("home/Studio/moss"))
        for screen in ["terminal-dark", "fileEditor", "pagePointing", "pageSize", "codeRoutine", "codeRoutine-dark"] { XCTAssertNil(measured(done, screen), screen) }
        for button in [cancel, save, loose] { XCTAssertNil(measured(button, "terminal"), button.label) }
        for screen in ["codeRoutine", "terminal", "terminal-dark", "newSession-dark"] { XCTAssertNil(measured(folder, screen), screen) }
        for field in [name, other] { XCTAssertNil(measured(field, "codeRoutine-dark"), field.identifier) }
        for (element, screen) in [(done, "terminal"), (folder, "codeRoutine-dark")] {
            XCTAssertNil(measured(element, screen, size: AuditRunner.largest), screen)
            XCTAssertNil(measured(element, screen, app: "com.waifucave.moss.ios"), screen)
        }
    }

    func testOnlyTheMeasuredSheetLabelsCanPassAClippingFinding() {
        let frame = CGRect(x: 28, y: 644, width: 347, height: 61)
        let button = Node(.button, "Try again", frame)
        @MainActor func reason(_ element: Node?, _ check: XCUIAccessibilityAuditType = .textClipped,
                    app: String = "com.waifucave.moss.ios", page: String = "unreachable") -> String? {
            AuditRunner.knownTextReason(app: app, screen: page, size: AuditRunner.largest, check: check, element: element)
        }
        XCTAssertNotNil(reason(button))
        XCTAssertNil(reason(nil))
        XCTAssertNil(reason(button, .dynamicType))
        XCTAssertNil(reason(button, app: "com.waifucave.moss.code.ios"))
        XCTAssertNil(reason(button, page: "home"))
        XCTAssertNil(reason(Node(.staticText, "Try again", frame)))
        XCTAssertNil(reason(Node(.button, "Try again\nMore", frame)))
        XCTAssertNil(reason(Node(.button, "Try again", id: "another", frame)))
        XCTAssertNil(reason(Node(.button, "Try again", frame.insetBy(dx: 0, dy: 2))))
    }

    func testOnlyTheFullSizeEffortRowMatchesTheNewSessionPictures() {
        let frame = CGRect(x: 22, y: 619, width: 184, height: 125.67)
        @MainActor func reason(_ element: Node, _ check: XCUIAccessibilityAuditType, size: String? = AuditRunner.largest) -> String? {
            AuditRunner.knownTextReason(app: "com.waifucave.moss.code.ios", screen: "newSession", size: size, check: check, element: element)
        }
        let row = Node(.staticText, "Effort", frame)
        for check in [XCUIAccessibilityAuditType.textClipped, .dynamicType] {
            XCTAssertNotNil(reason(row, check))
            XCTAssertNil(reason(row, check, size: nil))
            XCTAssertNil(reason(Node(.staticText, "Effort", frame.insetBy(dx: 1, dy: 0)), check))
            XCTAssertNil(reason(Node(.staticText, "Effort", frame.insetBy(dx: 0, dy: 1)), check))
            XCTAssertNil(reason(Node(.staticText, "Speed", frame), check))
            XCTAssertNil(reason(Node(.button, "Effort", frame), check))
        }
        XCTAssertNil(reason(row, .contrast))
    }

    func testBothHeadersAreKnown() {
        XCTAssertEqual(headers.map(\.0), ["bot-top", "session-top"])
    }

    func testTextUnderTheSoftEdgeIsReportedNotFailed() {
        for (header, edge) in headers {
            let text = Node(.staticText, "May 3", CGRect(x: 48, y: 122 + edge - 1, width: 42, height: 18))
            XCTAssertEqual(AuditRunner.underChrome(text, in: screen(header, saying: title)), "header", header)
        }
    }

    func testTextJustBelowTheSoftEdgeFails() {
        for (header, edge) in headers {
            let text = Node(.staticText, "May 3", CGRect(x: 48, y: 122 + edge, width: 42, height: 18))
            XCTAssertNil(AuditRunner.underChrome(text, in: screen(header, saying: title)), header)
        }
    }

    func testTheHeadersOwnTextFails() {
        for (header, _) in headers {
            // Named by the audit though the tree holds only the title that reads it.
            let computer = Node(.staticText, "Studio \u{2022} moss", CGRect(x: 76, y: 90, width: 79, height: 14))
            XCTAssertNil(AuditRunner.underChrome(computer, in: screen(header, saying: title)), header)
            XCTAssertNil(AuditRunner.underChrome(title, in: screen(header, saying: title)), header)
            // The conversation's words passing behind the title are not the title's.
            let passing = Node(.staticText, "the tests pass", CGRect(x: 80, y: 90, width: 100, height: 14))
            XCTAssertEqual(AuditRunner.underChrome(passing, in: screen(header, saying: title)), "header", header)
        }
    }

    // MARK: A sliver of a text

    /// A chat of which one text ends just above the screen's top, or begins just below its end: only a sliver of the room around it is in sight, and the
    /// system's check never ends. A text of which a line of pixels is in sight itself is no such one, nor one further out.
    func testASliverIsFoundAtEitherEdge() throws {
        func chat(_ y: CGFloat) -> Node {
            Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [Node(.scrollView, "", CGRect(x: 0, y: 0, width: 402, height: 874), [
                Node(.staticText, "Plain", CGRect(x: 24, y: 300, width: 200, height: 60)), Node(.staticText, "Cut", CGRect(x: 24, y: y, width: 181, height: 60)),
            ])])
        }
        for (y, start) in [(-61.33, true), (875.33, false)] {
            let found = try XCTUnwrap(AuditRunner.sliver(in: chat(y)), "\(y)")
            XCTAssertEqual(found.element.label, "Cut")
            XCTAssertEqual(found.atStart, start)
        }
        for y in [-63.0, -59.33, -20, 400, 873, 877] { XCTAssertNil(AuditRunner.sliver(in: chat(y)), "\(y)") }
        // The finger that moves it comes down near the page's middle, and not in a box inside it.
        let page = CGRect(x: 0, y: 0, width: 402, height: 700), code = CGRect(x: 0, y: 300, width: 402, height: 100)
        let free = try XCTUnwrap(AuditRunner.middle(of: .init(frame: page, inner: []))), beside = try XCTUnwrap(AuditRunner.middle(of: .init(frame: page, inner: [code])))
        XCTAssertEqual(free.y, 350, accuracy: 8)
        XCTAssertFalse(code.contains(beside))
        XCTAssertEqual(beside.y, 350, accuracy: 62)
    }

    // MARK: A text its scrolling box cuts off

    /// A question's box at the largest size, 300 to 783, with its question scrolling in a box of its own; the option ends below the edge.
    private func question(_ option: Node, in kind: XCUIElement.ElementType = .scrollView) -> Node {
        Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [
            Node(kind, "", CGRect(x: 28, y: 300, width: 346, height: 483), [
                Node(.scrollView, "", CGRect(x: 28, y: 340, width: 346, height: 180), [Node(.staticText, "Which folder?", CGRect(x: 28, y: 340, width: 346, height: 170))]),
                Node(.button, "", CGRect(x: 28, y: 540, width: 346, height: 700), [option]),
            ]),
        ])
    }
    private func option(_ y: CGFloat, _ height: CGFloat = 83) -> Node { Node(.staticText, "A new folder", CGRect(x: 28, y: y, width: 346, height: height)) }

    func testATextItsBoxCutsOffIsFoundWithItsBox() throws {
        let text = option(768), found = try XCTUnwrap(AuditRunner.find(text, in: question(text)))
        let box = try XCTUnwrap(AuditRunner.boxCutting(found.element, within: found.within))
        XCTAssertEqual(box.frame.maxY, 783)
        XCTAssertEqual(box.inner.count, 1)
        // The finger goes up by what is hidden, and starts outside the box inside.
        let way = try XCTUnwrap(AuditRunner.pull(text.frame, into: box))
        XCTAssertEqual(way.by.dx, 0)
        XCTAssertLessThanOrEqual(way.by.dy, 783 - 851)
        XCTAssertTrue(box.frame.contains(way.from))
        XCTAssertFalse(box.inner[0].contains(way.from))
        // Above the box's start it goes the other way.
        XCTAssertGreaterThan(try XCTUnwrap(AuditRunner.pull(option(260).frame, into: box)).by.dy, 0)
    }

    func testATextWhollyInViewStaysWhereItIs() throws {
        let text = option(700), found = try XCTUnwrap(AuditRunner.find(text, in: question(text)))
        XCTAssertNil(AuditRunner.boxCutting(found.element, within: found.within))
    }

    func testScrollToDetailsStartsInsideTheRoundedCard() throws {
        let frame = CGRect(x: 24, y: 414, width: 354, height: 378)
        let details = CGRect(x: 33, y: 823, width: 221, height: 73)
        let drag = try XCTUnwrap(AuditRunner.pull(details, into: .init(frame: frame, inner: [])))
        XCTAssertEqual(drag.from.x, frame.midX, accuracy: 12)
        XCTAssertTrue(frame.contains(drag.from))
        XCTAssertTrue(frame.contains(details.offsetBy(dx: drag.by.dx, dy: drag.by.dy)))
    }

    func testATextCutOffByWhatDoesNotScrollHasNoBox() throws {
        let text = option(768), found = try XCTUnwrap(AuditRunner.find(text, in: question(text, in: .other)))
        XCTAssertNil(AuditRunner.boxCutting(found.element, within: found.within))
    }

    func testATextLargerThanItsBoxCannotBeBroughtIntoView() throws {
        let text = option(768, 500), found = try XCTUnwrap(AuditRunner.find(text, in: question(text)))
        XCTAssertNil(AuditRunner.pull(text.frame, into: try XCTUnwrap(AuditRunner.boxCutting(found.element, within: found.within))))
    }

    /// A list with a message field and the tabs over its end: the finger comes down above both, and the row is brought above both.
    func testARowBehindTheTabsIsBroughtClearOfTheBars() throws {
        let row = Node(.staticText, "tools", CGRect(x: 60, y: 829, width: 113, height: 63))
        let root = Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [
            Node(.scrollView, "", CGRect(x: 0, y: 0, width: 402, height: 874), [row]),
            Node(.navigationBar, "", CGRect(x: 0, y: 62, width: 402, height: 54)),
            Node(.other, "", id: "chrome-composer", CGRect(x: 24, y: 747, width: 354, height: 46)),
            Node(.other, "", id: "phone-tabs", CGRect(x: 84, y: 805, width: 234, height: 44)),
        ])
        let found = try XCTUnwrap(AuditRunner.find(row, in: root)), box = try XCTUnwrap(AuditRunner.boxCutting(found.element, within: found.within))
        let open = AuditRunner.openPart(of: box.frame, under: AuditRunner.bars(root))
        XCTAssertEqual(open, CGRect(x: 0, y: 146, width: 402, height: 747 - 38 - 146))
        let way = try XCTUnwrap(AuditRunner.pull(row.frame, into: .init(frame: open, inner: box.inner)))
        XCTAssertTrue(open.contains(way.from))
        XCTAssertLessThanOrEqual(row.frame.maxY + way.by.dy, open.maxY)
    }

    /// A page without a message field: a text that ends behind the tabs is to be scrolled clear of them; one above them stays, and so do the tabs' own.
    func testATextBehindTheTabsIsToBeScrolled() throws {
        let time = Node(.staticText, "Fri at 4:00 PM", CGRect(x: 22, y: 739, width: 190, height: 125)), name = Node(.staticText, "Weekly review", CGRect(x: 22, y: 540, width: 300, height: 125))
        let own = Node(.button, "Chat", CGRect(x: 90, y: 805, width: 60, height: 44)), tabs = Node(.other, "", id: "phone-tabs", CGRect(x: 84, y: 805, width: 234, height: 44), [own])
        let root = Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [Node(.scrollView, "", CGRect(x: 0, y: 0, width: 402, height: 874), [name, time]), tabs])
        func hidden(_ n: Node) throws -> AuditRunner.ScrollingBox? {
            let f = try XCTUnwrap(AuditRunner.find(n, in: root))
            return AuditRunner.hiding(f.element, within: f.within, under: AuditRunner.bars(root))
        }
        let box = try XCTUnwrap(hidden(time)), open = AuditRunner.openPart(of: box.frame, under: AuditRunner.bars(root))
        let way = try XCTUnwrap(AuditRunner.pull(time.frame, into: .init(frame: open, inner: box.inner)))
        XCTAssertLessThanOrEqual(time.frame.maxY + way.by.dy, tabs.frame.minY)
        XCTAssertLessThan(way.from.y, tabs.frame.minY)
        XCTAssertNil(try hidden(name))
        XCTAssertNil(try hidden(own))
    }

    /// Settings, with the system's search field over the list's end: a row behind it, and one below it, is scrolled clear and measured there. One above
    /// it stays, and so do the field's own words; a search field that stands in the list is no bar.
    func testARowBehindTheSearchAtTheFootIsToBeScrolled() throws {
        let behind = Node(.staticText, "Private files", CGRect(x: 79, y: 793, width: 88, height: 20)), below = Node(.staticText, "Approval level", CGRect(x: 79, y: 847, width: 106, height: 20))
        let clear = Node(.staticText, "OpenSky", CGRect(x: 79, y: 700, width: 88, height: 20)), own = Node(.staticText, "Find a setting", CGRect(x: 60, y: 810, width: 120, height: 20))
        let field = Node(.searchField, "Find a setting", CGRect(x: 28, y: 808, width: 326, height: 28), [own])
        let root = Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [Node(.scrollView, "", CGRect(x: 0, y: 0, width: 402, height: 874), [clear, behind, below]), Node(.toolbar, "", CGRect(x: 0, y: 790, width: 402, height: 84), [field])])
        let bars = AuditRunner.bars(root)
        XCTAssertEqual(bars.count, 1)
        for row in [behind, below] {
            let f = try XCTUnwrap(AuditRunner.find(row, in: root)), box = try XCTUnwrap(AuditRunner.hiding(f.element, within: f.within, under: bars)), open = AuditRunner.openPart(of: box.frame, under: bars)
            let way = try XCTUnwrap(AuditRunner.pull(row.frame, into: .init(frame: open, inner: box.inner)))
            XCTAssertLessThanOrEqual(row.frame.maxY + way.by.dy, field.frame.minY - 12 - AuditRunner.composerFadeHeight)
            XCTAssertLessThan(way.from.y, field.frame.minY)
        }
        for node in [clear, own] {
            let f = try XCTUnwrap(AuditRunner.find(node, in: root))
            XCTAssertNil(AuditRunner.hiding(f.element, within: f.within, under: bars), node.label)
        }
        let list = Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [Node(.scrollView, "", CGRect(x: 0, y: 0, width: 402, height: 874), [field, below])])
        XCTAssertTrue(AuditRunner.bars(list).isEmpty)
    }

    /// The same under the top bar: a row there is scrolled down, clear of it.
    func testATextUnderTheTopBarIsToBeScrolled() throws {
        let row = Node(.staticText, "Alpha", CGRect(x: 22, y: 90, width: 100, height: 30)), title = Node(.staticText, "Routines", CGRect(x: 150, y: 70, width: 100, height: 30))
        let bar = Node(.navigationBar, "Routines", CGRect(x: 0, y: 62, width: 402, height: 54), [title])
        let root = Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [Node(.scrollView, "", CGRect(x: 0, y: 0, width: 402, height: 874), [row]), bar])
        let found = try XCTUnwrap(AuditRunner.find(row, in: root)), bars = AuditRunner.bars(root)
        let box = try XCTUnwrap(AuditRunner.hiding(found.element, within: found.within, under: bars)), open = AuditRunner.openPart(of: box.frame, under: bars)
        let way = try XCTUnwrap(AuditRunner.pull(row.frame, into: .init(frame: open, inner: box.inner)))
        XCTAssertGreaterThanOrEqual(row.frame.minY + way.by.dy, bar.frame.maxY + AuditRunner.topBarSoftEdge)
        // In the bar's soft edge too; a row below that stays.
        let near = Node(.staticText, "Library", CGRect(x: 24, y: 117, width: 354, height: 44)), clear = Node(.staticText, "Folders", CGRect(x: 24, y: 175, width: 354, height: 20))
        let list = Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [Node(.scrollView, "", CGRect(x: 0, y: 0, width: 402, height: 874), [near, clear]), bar])
        for (node, hidden) in [(near, true), (clear, false)] {
            let f = try XCTUnwrap(AuditRunner.find(node, in: list))
            XCTAssertEqual(AuditRunner.hiding(f.element, within: f.within, under: AuditRunner.bars(list)) != nil, hidden, node.label)
        }
        let own = try XCTUnwrap(AuditRunner.find(title, in: root))
        XCTAssertNil(AuditRunner.hiding(own.element, within: own.within, under: bars))
    }

    /// The options of a question scroll in the box that stands where the message field does: that bar takes nothing of it.
    func testABoxInsideTheBarIsOpenWhole() {
        let box = CGRect(x: 28, y: 300, width: 346, height: 483)
        XCTAssertEqual(AuditRunner.openPart(of: box, under: [Node(.other, "", id: "chrome-composer", CGRect(x: 12, y: 284, width: 378, height: 515))]), box)
    }

    /// What a card over the page says is nothing that lies behind the page's message field.
    func testACardOverTheMessageFieldIsNotUnderIt() {
        let words = Node(.staticText, "Switch environment", CGRect(x: 27, y: 747, width: 347, height: 46))
        func screen(_ id: String) -> [any XCUIElementSnapshot] {
            AuditRunner.descendants(Node(.other, "", CGRect(x: 0, y: 0, width: 402, height: 874), [
                Node(.other, "", id: "chrome-composer", CGRect(x: 24, y: 747, width: 354, height: 46)), Node(.other, "", id: id, CGRect(x: 8, y: 620, width: 386, height: 246), [words]),
            ]))
        }
        XCTAssertNil(AuditRunner.underChrome(words, in: screen("start-card")))
        XCTAssertEqual(AuditRunner.underChrome(words, in: screen("list")), "composer")
    }
}
