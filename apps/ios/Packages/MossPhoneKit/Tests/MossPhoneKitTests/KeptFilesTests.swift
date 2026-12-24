import XCTest
@testable import MossPhoneKit

/// The files the library keeps: a card says when one can't be opened now, and opens again once it can.
@MainActor
final class KeptFilesTests: XCTestCase {
    private let files = SampleData.keptConversation[1].files
    private var ids: [String] { files.compactMap(\.file) }
    override func setUp() async throws { FetchedFiles.folder = FileManager.default.temporaryDirectory.appendingPathComponent("files-" + UUID().uuidString) }
    override func tearDown() async throws { FetchedFiles.clear() }
    private func alpha(_ client: FakeEngineClient) async throws -> ConversationModel {
        let bots = try await client.bots()
        let model = ConversationModel(source: .bot(try XCTUnwrap(bots.first { $0.id == "alpha" })), client: client)
        await model.load()
        return model
    }

    func testACardSaysWhereAFileIsAndChangesWhenThatEnvironmentIsBack() async {
        let client = FakeEngineClient(scenario: .keptFiles)
        let kept = KeptFiles(client: client)
        kept.again = .milliseconds(20)
        let following = Task { await kept.follow(ids) }
        for _ in 0..<200 where kept.states.isEmpty { try? await Task.sleep(for: .milliseconds(5)) }
        XCTAssertEqual(files.map(kept.word), [nil, "On Laptop, which is off", "Deleted from the library"])
        await client.setKept(KeptFile(id: ids[1], state: .ready, on: "Laptop"))
        // Nothing is off any more: it isn't asked again.
        await following.value
        XCTAssertNil(kept.word(files[1]))
    }

    func testAFileThatCouldNotBeFetchedSaysWhy() async throws {
        let client = FakeEngineClient(scenario: .keptFiles)
        let model = try await alpha(client)
        let message = try XCTUnwrap(model.messages.last)
        XCTAssertNil(model.keptFiles.word(message.files[0]))
        await client.setKept(KeptFile(id: ids[0], state: .deleted))
        await client.setFail(.init("off"))
        let again = await model.fetchReplyFile(message.files[0], in: message)
        XCTAssertNil(again)
        XCTAssertEqual(model.keptFiles.word(message.files[0]), "Deleted from the library")
        XCTAssertTrue(model.keptFiles.getting.isEmpty)
    }

    /// Got once: the second press opens at once, with everything off too, until the file is deleted for every device.
    func testAFileIsGotOnceAndOpensAgainWithItsEnvironmentOff() async throws {
        let client = FakeEngineClient(scenario: .keptFiles)
        let model = try await alpha(client)
        let message = try XCTUnwrap(model.messages.last), file = message.files[0], kept = model.keptFiles
        await kept.ask(ids)
        XCTAssertEqual(kept.line(file, in: message), "On Studio · 1.2 MB")
        let got = await model.fetchReplyFile(file, in: message)
        XCTAssertEqual(got?.lastPathComponent, "Trip plan.pdf")
        XCTAssertEqual(kept.line(file, in: message), "On this phone · 1.2 MB")
        await client.setKept(KeptFile(id: ids[0], state: .away, on: "Studio"))
        await client.setFail(.init("off"))
        let again = await model.fetchReplyFile(file, in: message)
        XCTAssertEqual(again, got)
        let asked = await client.replyFileRequests.count
        XCTAssertEqual(asked, 1)
        await client.setFail(nil)
        await kept.ask(ids)
        XCTAssertNil(kept.word(file), "off, and yet it opens")
        await client.setKept(KeptFile(id: ids[0], state: .deleted))
        await kept.ask(ids)
        XCTAssertEqual(kept.line(file, in: message), "Deleted from the library")
        XCTAssertNil(FetchedFiles.at(ids[0]))
    }

    /// What the person attached is fetched by its id; their words stand without its place in them.
    func testWhatThePersonAttachedHasACardAndOpens() async throws {
        let client = FakeEngineClient(scenario: .keptFiles)
        let model = try await alpha(client)
        let message = try XCTUnwrap(model.messages.first), file = message.files[1]
        XCTAssertEqual(message.wordsAlone, "Send me the plan, the photos and last month's list. These are the ones from before.")
        let got = await model.fetchReplyFile(file, in: message)
        XCTAssertEqual(got.flatMap { try? Data(contentsOf: $0) }, Data("attached".utf8))
        let asked = await client.attachedRequests.map(\.file)
        XCTAssertEqual(asked, [file.file])
        XCTAssertTrue(model.keptFiles.shut(ChatReplyFile(n: 3, name: "old.txt", picture: false, state: "attached")), "sent before the library kept any")
        XCTAssertTrue(model.keptFiles.shut(ChatReplyFile(n: 4, name: "film.mov", picture: false, state: "ok", size: 65 * 1024 * 1024)))
    }

    /// The library couldn't take it when it was sent: its card says so, and no press waits for it. A reply's opens from its place.
    func testAFileTheLibraryHasNotSaysItWasNotKept() async {
        let kept = KeptFiles(client: FakeEngineClient(scenario: .keptFiles)), id = "file_" + String(repeating: "9", count: 32)
        await kept.ask([id])
        var sent = ChatReplyFile(n: 1, name: "huge.bin", picture: false, state: "attached", file: id)
        XCTAssertEqual(kept.word(sent), "This file wasn't kept")
        XCTAssertTrue(kept.shut(sent))
        sent.state = "ok"
        XCTAssertNil(kept.word(sent))
        XCTAssertFalse(kept.shut(sent))
    }

    func testANameNeverMakesAPath() {
        XCTAssertEqual(["../../x.txt", "a\\b.txt", "..", ""].map(FetchedFiles.safe), ["x.txt", "b.txt", "file", "file"])
    }
}
