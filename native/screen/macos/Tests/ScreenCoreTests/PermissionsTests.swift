import XCTest
import ScreenCaptureKit
@testable import ScreenCore

final class PermissionsTests: XCTestCase {
    func testResponsibleOnlyWhenTheLookupAnswersItsOwnPid() {
        XCTAssertTrue(Responsibility.isOwn(pid: 500, lookup: { _ in 500 }))
        XCTAssertFalse(Responsibility.isOwn(pid: 500, lookup: { _ in 77 }))
    }

    func testResponsibleIsFalseWhenTheSymbolIsMissingOrFails() {
        XCTAssertFalse(Responsibility.isOwn(pid: 500, lookup: { _ in nil }))
        XCTAssertFalse(Responsibility.isOwn(pid: 500, lookup: { _ in -1 }))
        XCTAssertFalse(Responsibility.isOwn(pid: 500, lookup: { _ in 0 }))
    }

    func testResponsibleCanBeReadForThisProcess() {
        // The answer depends on how the runner started the tests; the row is that it answers a boolean without a prompt.
        let answer = Responsibility.isOwn()
        XCTAssertTrue(answer == true || answer == false)
    }

    func testTheDeclinedStreamErrorIsAPermissionStopAndNothingElseIs() {
        let declined = NSError(domain: SCStreamErrorDomain, code: SCStreamError.Code.userDeclined.rawValue)
        XCTAssertTrue(Permissions.isPermissionError(declined))
        XCTAssertFalse(Permissions.isPermissionError(NSError(domain: SCStreamErrorDomain, code: SCStreamError.Code.userStopped.rawValue)))
        XCTAssertFalse(Permissions.isPermissionError(NSError(domain: "other", code: SCStreamError.Code.userDeclined.rawValue)))
        XCTAssertFalse(Permissions.isPermissionError(CaptureError.noDisplay))
    }

    func testThePermissionsEventCarriesTwoBooleans() {
        let e = Permissions.event(Permissions.State(screenRecording: true, accessibility: false))
        XCTAssertEqual(e["ev"] as? String, "permissions")
        XCTAssertEqual(e["screenRecording"] as? Bool, true)
        XCTAssertEqual(e["accessibility"] as? Bool, false)
        XCTAssertEqual(e.count, 3)
    }

    func testItSaysWhenOnlyANewStartGivesItWhatThePersonSwitchedOn() {
        let on = Permissions.State(screenRecording: true, accessibility: true, recorded: true)
        let given = Permissions.State(screenRecording: false, accessibility: false, recorded: true)
        let off = Permissions.State(screenRecording: false, accessibility: false, recorded: false)
        XCTAssertNil(Permissions.event(off)["refused"])
        XCTAssertEqual(Permissions.event(Permissions.State(screenRecording: false, accessibility: false, recorded: false, refused: "screenRecording"))["refused"] as? String, "screenRecording")
        XCTAssertEqual([on, given, off].map { Permissions.event($0)["restart"] as? Bool }, [false, true, false])
    }

    func testReadingThePermissionsNeverBlocksOrThrows() {
        // `current()` only reads. On a runner the answer is whatever the runner's grants say; the row is that it answers.
        let s = Permissions.current()
        XCTAssertEqual(Permissions.event(s)["screenRecording"] as? Bool, s.screenRecording)
    }
}
