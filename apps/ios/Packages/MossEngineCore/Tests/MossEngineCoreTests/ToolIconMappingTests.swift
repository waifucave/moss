import MossEngineClient
import MossPhoneCore
import MossPhoneKit
import XCTest
@testable import MossEngineCore

final class ToolIconMappingTests: XCTestCase {
    func testActionStartsAndRetiresOnlyItsOwnDrawing() {
        func item(_ name: String?, _ failed: Bool?, page: Bool = false) -> LinkItem {
            let action = MossPhoneCore.ToolAction(callId: "one", parentCallId: nil, name: name, failed: failed, page: page)
            let kind = MossPhoneCore.ItemKind.other(kind: name == nil ? "tool_result" : "tool_call")
            return Records.item(MossPhoneCore.SessionItem(id: "s1#5", session: "s1", seq: 5, at: 1, late: false,
                                                         kind: kind, action: action))
        }
        func check(_ name: String?, _ failed: Bool?, _ icon: MossIcon?) {
            var row = ChatMessage(id: "s1#5", role: .note, text: "", at: 1)
            row.step = WorkStep(call: "one", name: name, failed: failed)
            XCTAssertEqual(item(name, failed), .toolActivity(callId: "one", icon: icon, row: row))
        }
        check("mcp__moss__Browser", nil, .computerUse)
        check("Read", nil, .terminal)
        check(nil, true, nil)
        check(nil, false, nil)
        // A result that drew a page: the page, by its call.
        guard case .drew(let m) = item(nil, false, page: true) else { return XCTFail("no page") }
        XCTAssertEqual(m.page, SentPage(call: "one", from: ""))
        XCTAssertEqual(m.step?.failed, false)
    }
}
