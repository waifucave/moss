import MossEngineClient
import MossPhoneCore
import MossPhoneKit
import XCTest
@testable import MossEngineCore

/// The core's `note` record as the conversation's model: a command that waited for the person keeps its outcome, exit
/// code, who stopped it and its command line; a note without one is the plain note it was.
final class ApprovalMappingTests: XCTestCase {
    private func item(_ approval: MossPhoneCore.CommandApproval?) -> LinkItem {
        Records.item(MossPhoneCore.SessionItem(id: "s_alpha#7", session: "s_alpha", seq: 7, at: 1_000, late: false,
            kind: .note(label: "Command approval", text: "Approved: run it now.", approval: approval, told: nil)))
    }
    private func core(_ outcome: MossPhoneCore.ApprovalOutcome, exit: Int64? = nil, by: String? = nil) -> MossPhoneCore.CommandApproval {
        MossPhoneCore.CommandApproval(callId: "call_1", tool: "Bash", command: "npm test\nrm x", outcome: outcome, exitCode: exit, stoppedBy: by, reason: nil)
    }
    private func message(_ i: LinkItem) -> ChatMessage? { if case .message(let m) = i { return m }; return nil }

    func testTheOutcomeTheExitCodeWhoStoppedItAndTheCommandReachTheModel() {
        let finished = message(item(core(.finished, exit: 2)))
        XCTAssertEqual(finished?.role, .note)
        XCTAssertEqual(finished?.approval?.outcome, .finished)
        XCTAssertEqual(finished?.approval?.exitCode, 2)
        XCTAssertEqual(finished?.approval?.sentence(who: "Alpha"), "The command you allowed finished with exit 2.")
        XCTAssertEqual(finished?.approval?.commandLine, "npm test")
        let stopped = message(item(core(.stopped, by: "pause")))
        XCTAssertEqual(stopped?.approval?.stoppedBy, "pause")
        XCTAssertEqual(stopped?.approval?.sentence(who: nil), "The command you allowed was stopped when the bots were paused.")
        XCTAssertEqual(message(item(core(.timedOut)))?.approval?.outcome, .timedOut)
        XCTAssertEqual(message(item(core(.cutOff)))?.approval?.outcome, .cutOff)
        XCTAssertEqual(message(item(core(.notRun)))?.approval?.outcome, .notRun)
        XCTAssertEqual(message(item(core(.lapsed)))?.approval?.outcome, .lapsed)
        XCTAssertEqual(message(item(core(.other(value: "exploded"))))?.approval?.outcome, .other("exploded"))
    }

    func testANoteWithoutApprovalMapsToNone() {
        let m = message(item(nil))
        XCTAssertEqual(m?.role, .note)
        XCTAssertNil(m?.approval)
        XCTAssertEqual(m?.text, "Approved: run it now.")
    }
}
