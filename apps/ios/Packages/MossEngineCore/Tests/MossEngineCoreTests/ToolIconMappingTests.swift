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
        XCTAssertEqual(item("mcp__moss__Browser", nil), .toolActivity(callId: "one", icon: .computerUse))
        XCTAssertEqual(item("Read", nil), .toolActivity(callId: "one", icon: .terminal))
        XCTAssertEqual(item(nil, true), .toolActivity(callId: "one", icon: nil))
        XCTAssertEqual(item(nil, false), .toolActivity(callId: "one", icon: nil))
        // A result that drew a page: the page, by its call.
        guard case .drew(let m) = item(nil, false, page: true) else { return XCTFail("no page") }
        XCTAssertEqual(m.page, SentPage(call: "one", from: ""))
    }
}
