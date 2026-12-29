import XCTest
@testable import MossPhoneKit

/// A text file changed on the phone: saved as it was written, never over another version unseen, and its unsaved words kept.
@MainActor
final class FileEditTests: XCTestCase {
    private let path = "Sources/Retry.swift"
    private func opened(_ client: FakeEngineClient) async throws -> FileEdit {
        let (data, stamp) = try await client.wholeFile(session: "c3", path: path, most: FileEdit.most)
        return try XCTUnwrap(FileEdit(client, session: "c3", path: path, data: data, stamp: stamp))
    }
    private func there(_ client: FakeEngineClient) async throws -> String {
        String(decoding: try await client.wholeFile(session: "c3", path: path, most: FileEdit.most).0, as: UTF8.self)
    }

    func testAFileIsChangedAndSaved() async throws {
        let client = FakeEngineClient(scenario: .work)
        let edit = try await opened(client)
        XCTAssertFalse(edit.dirty || edit.maySave)
        edit.text = "let delay = 6"
        XCTAssertTrue(edit.maySave)
        let saved = await edit.save()
        XCTAssertTrue(saved)
        XCTAssertFalse(edit.dirty)
        let now = try await there(client)
        XCTAssertEqual(now, "let delay = 6")
        // The same file again: what was saved is what it is held against.
        edit.text = "let delay = 7"
        let again = await edit.save()
        XCTAssertTrue(again)
        edit.text = "let delay = 7"
        XCTAssertFalse(edit.dirty)
    }

    func testAFileThatChangedUnderneathIsAskedAbout() async throws {
        let client = FakeEngineClient(scenario: .work)
        let edit = try await opened(client)
        edit.text = "mine"
        await client.changeSample("theirs")
        let saved = await edit.save()
        XCTAssertFalse(saved)
        XCTAssertEqual(edit.clash, .changed)
        var now = try await there(client)
        XCTAssertEqual(now, "theirs", "nothing is written over it")
        XCTAssertEqual(edit.text, "mine")
        // Kept: over it, by the person's choice.
        let replaced = await edit.save(replace: true)
        XCTAssertTrue(replaced)
        now = try await there(client)
        XCTAssertEqual(now, "mine")
        // Or theirs, in place of the person's.
        edit.text = "mine again"
        await client.changeSample("theirs again")
        _ = await edit.save()
        await edit.reload()
        XCTAssertEqual(edit.text, "theirs again")
        XCTAssertFalse(edit.dirty)
        XCTAssertNil(edit.clash)
        await client.changeSample(nil)
        edit.text = "x"
        _ = await edit.save()
        XCTAssertEqual(edit.clash, .gone)
        let back = await edit.save(replace: true)
        XCTAssertTrue(back)
    }

    func testARefusalIsSaidInTheEnvironmentsOwnWordsAndTheChangeStays() async throws {
        let why = "Laptop doesn't let another environment do this at its level"
        let client = FakeEngineClient(scenario: .work)
        let edit = try await opened(client)
        edit.text = "mine"
        await client.refuseSaves(why)
        let refused = await edit.save()
        XCTAssertFalse(refused)
        XCTAssertEqual(edit.refused, why)
        XCTAssertFalse(edit.failed)
        XCTAssertTrue(edit.dirty && edit.maySave)
        XCTAssertEqual(edit.text, "mine")
        let before = try await there(client)
        XCTAssertEqual(before, "let delay = 4")
        await client.refuseSaves(nil)
        let saved = await edit.save()
        XCTAssertTrue(saved)
        XCTAssertNil(edit.refused)
    }

    /// A save into another environment's folder may wait for a card; the card is known by the file it asks about.
    func testASaveThatWaitsKnowsItsCard() async throws {
        let client = FakeEngineClient(scenario: .work)
        let edit = try await opened(client)
        edit.text = "mine"
        await client.answerNoSaves(true)
        let saved = await edit.save()
        XCTAssertFalse(saved)
        XCTAssertTrue(edit.unanswered && edit.dirty)
        XCTAssertFalse(edit.failed)
        await client.answerNoSaves(false)
        let again = await edit.save()
        XCTAssertTrue(again)
        XCTAssertFalse(edit.unanswered)
        func card(_ kind: String, _ session: String, _ paths: SealedValue) -> Card {
            Card(id: "card_a", kind: kind, session: session, issuedAt: 1, expiresAt: 2, hash: "h", fields: ["paths": paths], options: [])
        }
        XCTAssertTrue(card("tool", "c3", .list(["home/Laptop/shop/Sources/Retry.swift"])).asksToWrite(path, in: "c3"))
        XCTAssertTrue(card("tool", "c3", .code("home/Laptop/shop/Sources/Retry.swift", language: nil)).asksToWrite(path, in: "c3"))
        XCTAssertFalse(card("tool", "c1", .list(["home/Laptop/shop/Sources/Retry.swift"])).asksToWrite(path, in: "c3"))
        XCTAssertFalse(card("tool", "c3", .list(["home/Laptop/shop/Other.swift"])).asksToWrite(path, in: "c3"))
        XCTAssertFalse(card("tool", "c3", .list(["home/Laptop/shop/Sources/Retry.swift", "home/Laptop/shop/b"])).asksToWrite(path, in: "c3"))
    }

    func testAnUntouchedFileFollowsItsEnvironmentAndAChangedOneIsLeftAlone() async throws {
        let client = FakeEngineClient(scenario: .work)
        let edit = try await opened(client)
        let version = edit.version
        await edit.look()
        XCTAssertEqual(edit.version, version)
        await client.changeSample("new words")
        await edit.look()
        XCTAssertEqual(edit.text, "new words")
        XCTAssertGreaterThan(edit.version, version)
        XCTAssertFalse(edit.hidden)
        await client.changeSample("one\u{200b}two")
        await edit.look()
        XCTAssertTrue(edit.hidden, "characters that are not seen are said")
        XCTAssertEqual(edit.text, "one\u{200b}two", "and stay as they are")
        edit.text = "mine"
        await client.changeSample("newer words")
        await edit.look()
        XCTAssertEqual(edit.text, "mine")
        XCTAssertTrue(edit.dirty)
    }

    func testLineEndsAndTheMarkAtTheStartStay() throws {
        let mark = Data([0xef, 0xbb, 0xbf])
        let windows = try XCTUnwrap(FileEdit.Words(mark + Data("one\r\ntwo\r\n".utf8)))
        XCTAssertEqual(windows.text, "one\ntwo\n")
        XCTAssertEqual(windows.data("one\nthree\n"), mark + Data("one\r\nthree\r\n".utf8))
        let mixed = Data("one\r\ntwo\nthree".utf8)
        let as_ = try XCTUnwrap(FileEdit.Words(mixed))
        XCTAssertEqual(as_.data(as_.text), mixed)
        let hidden = Data("a\u{200b}b".utf8)
        let kept = try XCTUnwrap(FileEdit.Words(hidden))
        XCTAssertEqual(kept.data(kept.text), hidden)
        XCTAssertNil(FileEdit.Words(Data([0, 1, 2])))
        XCTAssertNil(FileEdit.Words(Data([0xff, 0xfe, 0x41])))
        XCTAssertNil(FileEdit.Words(Data(repeating: 65, count: FileEdit.most + 1)))
    }

    func testUnsavedWordsAreThereWhenTheFileIsOpenedAgain() async throws {
        let client = FakeEngineClient(scenario: .work)
        let sessions = SessionsListModel(client: client)
        let (data, stamp) = try await client.wholeFile(session: "c3", path: path, most: FileEdit.most)
        let started = await sessions.beginEdit(path, in: "c3", data: data, stamp: stamp)
        let edit = try XCTUnwrap(started)
        sessions.keep(edit)
        edit.text = "not saved yet"
        XCTAssertEqual(sessions.edit(path, in: "c3")?.text, "not saved yet")
        XCTAssertNil(sessions.edit(path, in: "c1"))
        edit.drop()
        XCTAssertEqual(edit.text, "let delay = 4")
        sessions.endEdit(edit)
        XCTAssertNil(sessions.edit(path, in: "c3"))
        // An environment whose MOSS is older offers no Edit.
        let older = SessionsListModel(client: FakeEngineClient(scenario: .quiet))
        let none = await older.beginEdit(path, in: "c3", data: data, stamp: stamp)
        XCTAssertNil(none)
    }
}
