import XCTest
@testable import MossPhoneKit

/// MOSS Code's start box after a session was made that the list doesn't hold.
@MainActor
final class CodeStartHuntTests: XCTestCase {
    func testACreatedSessionThatCannotBeListedSaysSoAndTheBoxIsFreedOnAsking() {
        let m = NewSessionModel(client: FakeEngineClient(), computer: "Studio")
        m.pendingID = "c101"
        m.missing(listRead: false, asked: false)
        XCTAssertEqual(m.errorText, "Can't reach your environment.")
        XCTAssertEqual(m.pendingID, "c101", "it is opened once the list can be read")
        m.missing(listRead: false, asked: true)
        XCTAssertEqual(m.pendingID, "c101")
        m.found()
        XCTAssertNil(m.errorText)
        m.missing(listRead: true, asked: false)
        XCTAssertEqual(m.pendingID, "c101", "a list that is a moment behind lets nothing go")
        m.missing(listRead: true, asked: true)
        XCTAssertNil(m.pendingID, "the box can send again")
        XCTAssertEqual(m.errorText, "That session isn't there any more.")
    }

    func testAnotherEnvironmentIsNotOfferedThisOnesFolders() async {
        let client = FakeEngineClient(), m = NewSessionModel(client: client, computer: "Studio")
        await m.load()
        XCTAssertFalse(m.folders.isEmpty)
        await client.setFail(FakeEngineClient.Failure("lost"))
        await m.move(to: "Notebook")
        XCTAssertEqual(m.folders, [])
        XCTAssertEqual(m.folder, "")
    }
}

