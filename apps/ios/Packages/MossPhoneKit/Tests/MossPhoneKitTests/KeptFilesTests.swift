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
        XCTAssertTrue(model.keptFiles.shut(ChatReplyFile(n: 4, name: "film.mov", picture: false, state: "too_large", size: 65 * 1024 * 1024)))
        XCTAssertFalse(model.keptFiles.shut(ChatReplyFile(n: 4, name: "film.mov", picture: false, state: "too_large", size: 65 * 1024 * 1024, file: ids[0])), "the library keeps it: it comes whatever its size")
    }

    private let long = Data((0..<1_000).map { UInt8($0 % 251) })
    private func fetching(_ id: String = "k.film") async -> (FakeEngineClient, KeptFiles, FileAt) {
        let client = FakeEngineClient(scenario: .keptFiles), kept = KeptFiles(client: client)
        kept.pause = .milliseconds(5)
        kept.metered = { false }
        await client.setLibraryBytes(id, long)
        await client.setPieces(100)
        return (client, kept, .library(id: id))
    }

    /// Stopped by the person: what came stays, and the next press goes on from there.
    func testAStoppedFileGoesOnWhereItWas() async throws {
        let (client, kept, at) = await fetching(), id = ids[0]
        try FetchedFiles.add(long.prefix(300), to: id, at: 0)
        let job = Task { await kept.fetch("k", id: id, name: "film.mov", at: at) }
        while kept.coming["k"] == nil { await Task.yield() }
        kept.stop("k")
        let stopped = await job.value
        XCTAssertNil(stopped)
        XCTAssertNil(kept.refused["k"], "it isn't an error")
        let before = FetchedFiles.begun(id)
        XCTAssertGreaterThanOrEqual(before, 300)
        let url = await kept.fetch("k", id: id, name: "film.mov", at: at)
        XCTAssertEqual(try url.map { try Data(contentsOf: $0) }, long)
        let offsets = await client.pieces.map(\.offset)
        XCTAssertFalse(offsets.contains { $0 < 300 }, "nothing is got twice: \(offsets)")
        XCTAssertEqual(kept.line("k", id: id, size: 1_000), "On this phone · 1 KB")
    }

    /// The link goes and comes back: the card says it waits, and the file goes on.
    func testAFileWaitsForTheLinkAndGoesOn() async throws {
        let (client, kept, at) = await fetching()
        await client.setLink(.unreachable(since: nil))
        await client.setFail(.init("no link"))
        let job = Task { await kept.fetch("k", id: ids[0], name: "film.mov", at: at) }
        while kept.coming["k"]?.waits != true { await Task.yield() }
        XCTAssertEqual(kept.line("k", id: ids[0], size: nil), "Waiting for the link")
        await client.setLink(.connected)
        let url = await job.value
        XCTAssertEqual(try url.map { try Data(contentsOf: $0) }, long)
    }

    func testNoRoomIsSaidAndAVeryLargeOneIsAskedAboutOnMobileData() async throws {
        let (client, kept, at) = await fetching(), room = FetchedFiles.room
        defer { FetchedFiles.room = room }
        FetchedFiles.room = { FetchedFiles.leaves + 10 }
        let none = await kept.fetch("k", id: ids[0], name: "film.mov", at: at)
        XCTAssertNil(none)
        XCTAssertEqual(kept.refused["k"], "No room on this phone. It takes 1 KB more.")
        FetchedFiles.room = { .max }
        await client.setSizes(KeptFiles.large + 1)
        kept.metered = { true }
        let asking = Task { await kept.fetch("k", id: ids[0], name: "film.mov", at: at) }
        while kept.asks == nil { await Task.yield() }
        XCTAssertEqual(kept.asks?.name, "film.mov")
        kept.decide(false)
        let refused = await asking.value
        XCTAssertNil(refused)
        XCTAssertNil(kept.refused["k"])
    }

    /// The file just fetched stays, however large; one nobody opened for a day goes first.
    func testAFileJustFetchedNeverGivesWay() throws {
        let old = try { () -> URL in try FetchedFiles.add(Data(count: 10), to: "old", at: 0); return try FetchedFiles.whole("old", name: "old") }()
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -3 * 86_400)], ofItemAtPath: old.path)
        try FetchedFiles.add(Data(), to: "new", at: 0)
        let part = FetchedFiles.folder.appendingPathComponent("new/part")
        let h = try FileHandle(forWritingTo: part); try h.truncate(atOffset: UInt64(FetchedFiles.most + 1)); try h.close()
        _ = try FetchedFiles.whole("new", name: "film.mov")
        XCTAssertNil(FetchedFiles.at("old"))
        XCTAssertNotNil(FetchedFiles.at("new"))
    }

    func testTheLibraryListsOpensAndDeletes() async throws {
        let client = FakeEngineClient(scenario: .keptFiles), model = LibraryModel(client: client)
        await model.load()
        XCTAssertEqual(model.items.count, 6)
        XCTAssertEqual(model.items.prefix(3).map(model.line), ["Alpha · 1.2 MB", "Sent by you · 2.3 MB", "Alpha · On Laptop, which is off · 48 MB"])
        XCTAssertEqual(model.items.last.map(model.line), "Call with the harbour office · On Laptop · 5 KB")
        XCTAssertEqual(model.items.map(model.away), [false, false, true, false, false, false])
        XCTAssertEqual(model.foot, "1.24 GB kept on Studio. 2 files are still being copied there.")
        let url = await model.open(model.items[0])
        XCTAssertEqual(url?.lastPathComponent, "Trip plan.pdf")
        XCTAssertEqual(model.line(model.items[0]), "Alpha · On this phone · 1.2 MB")
        await model.delete(model.items[0])
        let removed = await client.removed
        XCTAssertEqual(removed, [[ids[0]]])
        XCTAssertEqual(model.items.first?.name, "Harbour.jpg")
        XCTAssertNil(FetchedFiles.at(ids[0]))
        model.query = "budget"
        await model.load()
        XCTAssertEqual(model.items.map(\.name), ["Budget 2027.xlsx"])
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
