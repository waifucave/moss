import XCTest
@testable import MossPhoneKit

/// MOSS Code's start box after a session was made that the list doesn't hold.
@MainActor
final class CodeStartHuntTests: XCTestCase {
    func testARefusedLevelSaysWhyAndKeepsTheFirstMessage() {
        let model = NewSessionModel(client: FakeEngineClient(), computer: "Studio")
        model.firstMessage = "Read the notes"
        model.pendingID = "c101"
        model.levelFailed(EnvironmentRefused(words: "That level is unavailable."))
        XCTAssertTrue(model.errorText?.contains("That level is unavailable.") == true)
        XCTAssertTrue(model.errorText?.contains("wasn’t sent") == true)
        XCTAssertEqual(model.pendingID, "c101")
        XCTAssertEqual(model.firstMessage, "Read the notes")
    }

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

    func testUnsavedInstructionsStandWhenTheFileChangedElsewhere() {
        let place = "test\nshop\nchanged"
        defer { UnsavedInstructions.forget(place) }
        UnsavedInstructions.wrote(place, file: "Old.", draft: "Mine.")
        var opened = UnsavedInstructions.open(place, file: "Old.")
        XCTAssertEqual(opened.draft, "Mine.")
        XCTAssertFalse(opened.changed)
        opened = UnsavedInstructions.open(place, file: "Theirs.")
        XCTAssertEqual(opened.draft, "Mine.")
        XCTAssertTrue(opened.changed)
        // Written on and left again, it is still said.
        UnsavedInstructions.wrote(place, file: "Theirs.", draft: "Mine, longer.")
        XCTAssertTrue(UnsavedInstructions.open(place, file: "Theirs.").changed)
        // The file itself, taken back: nothing waits.
        UnsavedInstructions.wrote(place, file: "Theirs.", draft: "Theirs.")
        XCTAssertEqual(UnsavedInstructions.open(place, file: "Theirs.").draft, "Theirs.")
        XCTAssertFalse(UnsavedInstructions.open(place, file: "Theirs.").changed)
    }

    func testTheListJustReadSaysWhereTheCreatedSessionIs() async {
        let client = FakeEngineClient(), sessions = SessionsListModel(client: client)
        await sessions.load()
        let m = NewSessionModel(client: client, computer: "Studio")
        m.pendingID = "nowhere"
        XCTAssertNil(m.listed("nowhere", in: sessions, asked: true))
        XCTAssertEqual(m.errorText, "That session isn't there any more.")
        XCTAssertNil(m.pendingID)
        let there = sessions.sessions[0]
        XCTAssertEqual(m.listed(there.id, in: sessions, asked: false)?.id, there.id)
        XCTAssertNil(m.errorText)
    }
}
