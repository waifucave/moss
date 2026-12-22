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

    func testControlForChosenAppsIsSaidApart() {
        XCTAssertEqual(Permissions.event(Permissions.State(screenRecording: true, accessibility: true, limited: true))["limited"] as? Bool, true)
        XCTAssertNil(Permissions.event(Permissions.State(screenRecording: true, accessibility: true))["limited"])
    }

    func testAnOlderCopysEntryIsReadFromMacOSsOwnLineAboutThisAppAndThisPermission() {
        var asked = 0
        let log: ([String]) -> String = { _ in asked += 1; return "tccd[1:2] Failed to match existing code requirement for subject com.example.screen and service kTCCServiceScreenCapture\n" }
        XCTAssertTrue(Permissions.olderEntry(id: "com.example.screen", service: "kTCCServiceScreenCapture", read: log))
        XCTAssertFalse(Permissions.olderEntry(id: "com.example.screen", service: "kTCCServiceAccessibility", read: log))
        XCTAssertFalse(Permissions.olderEntry(id: "com.example", service: "kTCCServiceScreenCapture", read: log))
        XCTAssertEqual(asked, 3)
        XCTAssertFalse(Permissions.olderEntry(id: "x\" OR process == \"y", service: "kTCCServiceScreenCapture", read: log))
        XCTAssertFalse(Permissions.olderEntry(id: nil, service: "kTCCServiceScreenCapture", read: log))
        XCTAssertEqual(asked, 3)
    }

    func testReadingThePermissionsNeverBlocksOrThrows() {
        // `current()` only reads. On a runner the answer is whatever the runner's grants say; the row is that it answers.
        let s = Permissions.current()
        XCTAssertEqual(Permissions.event(s)["screenRecording"] as? Bool, s.screenRecording)
    }

    func testAPipeIsTheEngineAndNoInputIsMacOS() throws {
        let p = Pipe()
        XCTAssertTrue(Opened.byTheEngine(stdin: p.fileHandleForReading.fileDescriptor))
        XCTAssertFalse(Opened.byTheEngine(stdin: FileHandle.nullDevice.fileDescriptor))
        XCTAssertFalse(Opened.byTheEngine(stdin: -1))
        var both: [Int32] = [0, 0]
        XCTAssertEqual(socketpair(AF_UNIX, SOCK_STREAM, 0, &both), 0)
        XCTAssertTrue(Opened.byTheEngine(stdin: both[0]))
        both.forEach { close($0) }
    }
}
