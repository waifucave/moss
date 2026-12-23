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
}
