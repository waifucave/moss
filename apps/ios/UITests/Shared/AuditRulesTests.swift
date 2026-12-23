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

    func testATextCutOffByWhatDoesNotScrollHasNoBox() throws {
        let text = option(768), found = try XCTUnwrap(AuditRunner.find(text, in: question(text, in: .other)))
        XCTAssertNil(AuditRunner.boxCutting(found.element, within: found.within))
    }

    func testATextLargerThanItsBoxCannotBeBroughtIntoView() throws {
        let text = option(768, 500), found = try XCTUnwrap(AuditRunner.find(text, in: question(text)))
        XCTAssertNil(AuditRunner.pull(text.frame, into: try XCTUnwrap(AuditRunner.boxCutting(found.element, within: found.within))))
    }
}
