import Observation
import UIKit
import XCTest
@testable import MossPhoneKit

/// The files the library keeps: a card says when one can't be opened now, and opens again once it can.
@MainActor
final class KeptFilesTests: XCTestCase {
    private let files = SampleData.keptConversation[1].files
    private var ids: [String] { files.compactMap(\.file) }
    override func setUp() async throws { Fetches.shared.stopAll(); FetchedFiles.folder = FileManager.default.temporaryDirectory.appendingPathComponent("files-" + UUID().uuidString) }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: FetchedFiles.folder) }
    private func alpha(_ client: FakeEngineClient) async throws -> ConversationModel {
        let bots = try await client.bots()
        let model = ConversationModel(source: .bot(try XCTUnwrap(bots.first { $0.id == "alpha" })), client: client)
        await model.load()
        return model
    }

    /// The page's open menu goes back to its first entry with everything the page is told: reading the same list again tells it nothing.
    func testTheSameLibraryReadAgainChangesNothingOnThePage() async {
        let model = LibraryModel(client: FakeEngineClient(scenario: .keptFiles))
        await model.load()
        XCTAssertFalse(model.items.isEmpty)
        XCTAssertFalse(model.computers.isEmpty)
        let told = Told()
        withObservationTracking { _ = (model.items, model.computers, model.loaded, model.failed, model.hasMore, model.space) } onChange: { told.count += 1 }
        await model.load()
        XCTAssertEqual(told.count, 0)
    }
    private final class Told: @unchecked Sendable { var count = 0 }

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

    /// A picture the person sent has its place before its small picture is here; that comes once and stays on this phone.
    func testASentPictureHasItsPlaceAndItsSmallPictureComesOnce() async throws {
        let client = FakeEngineClient(scenario: .keptFiles), sent = SampleData.keptConversation[0].files, picture = sent[0], id = try XCTUnwrap(sent[0].file)
        let kept = KeptFiles(client: client, fetches: Fetches())
        XCTAssertEqual(sent.map(kept.pictured), [true, false])
        XCTAssertNil(kept.small[id])
        await kept.look(picture); await kept.look(picture)
        XCTAssertNotNil(kept.small[id])
        let another = KeptFiles(client: client, fetches: Fetches())
        await another.look(picture)
        XCTAssertNotNil(another.small[id], "from this phone")
        let asked = await client.previewsAsked
        XCTAssertEqual(asked, ["k." + id])
        // Deleted for every device: it goes here too, and the card says so.
        await client.setKept(KeptFile(id: id, state: .deleted))
        await another.ask([id])
        XCTAssertNil(another.small[id])
        XCTAssertNil(FetchedFiles.small(id))
        XCTAssertFalse(another.pictured(picture))
    }

    func testAnEntireLibraryPageIsCheckedInBatches() async {
        let client = FakeEngineClient(scenario: .keptFiles)
        let kept = KeptFiles(client: client, fetches: Fetches())
        let page = (0..<60).map { "picture-\($0)" }
        await client.setKept(KeptFile(id: "picture-59", state: .away, on: "Laptop"))
        await kept.ask(page)
        let asked = await client.keptAsked
        XCTAssertEqual(asked.map(\.count), [40, 20])
        XCTAssertEqual(asked.flatMap { $0 }, page)
        XCTAssertEqual(kept.states["picture-59"]?.state, .away)
    }

    func testADeletedPictureDoesNotReturnFromThePreviousChatsThumbnail() async throws {
        let client = FakeEngineClient(scenario: .keptFiles)
        let picture = SampleData.keptConversation[0].files[0], id = try XCTUnwrap(picture.file)
        await KeptFiles(client: client, fetches: Fetches()).look(picture)
        XCTAssertNotNil(FetchedFiles.small(id))
        await client.setKept(KeptFile(id: id, state: .deleted))
        let next = KeptFiles(client: client, fetches: Fetches())
        await next.ask([id])
        await next.look(picture)
        XCTAssertNil(FetchedFiles.small(id))
        XCTAssertNil(next.small[id])
        XCTAssertFalse(next.pictured(picture))
    }

    func testASentPictureWithoutASmallOneKeepsTheSignOfAFile() async throws {
        for fails in [false, true] {
            let client = FakeEngineClient(scenario: .keptFiles), picture = SampleData.keptConversation[0].files[0], id = try XCTUnwrap(picture.file)
            await client.setSmall(id, nil, fails: fails)
            let kept = KeptFiles(client: client, fetches: Fetches())
            await kept.look(picture)
            XCTAssertFalse(kept.pictured(picture))
        }
    }

    func testAPictureStandsAsLargeAsFitsInItsOwnShape() {
        XCTAssertEqual(MessagePicture.fits(CGSize(width: 1600, height: 1200)), CGSize(width: 280, height: 210))
        XCTAssertEqual(MessagePicture.fits(CGSize(width: 600, height: 1200)), CGSize(width: 160, height: 320))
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
        XCTAssertTrue(model.keptFiles.coming.isEmpty)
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
        let job = Task { await kept.fetch(id, kept: true, name: "film.mov", at: at) }
        while kept.coming[id] == nil { await Task.yield() }
        kept.stop(id)
        let stopped = await job.value
        XCTAssertNil(stopped)
        XCTAssertNil(kept.refused[id], "it isn't an error")
        let before = FetchedFiles.begun(id)
        XCTAssertGreaterThanOrEqual(before, 300)
        let url = await kept.fetch(id, kept: true, name: "film.mov", at: at)
        XCTAssertEqual(try url.map { try Data(contentsOf: $0) }, long)
        let offsets = await client.pieces.map(\.offset)
        XCTAssertFalse(offsets.contains { $0 < 300 }, "nothing is got twice: \(offsets)")
        XCTAssertEqual(kept.line(id, kept: true, size: 1_000), "On this phone · 1 KB")
    }

    /// The link goes and comes back: the card says it waits, and the file goes on.
    func testAFileWaitsForTheLinkAndGoesOn() async throws {
        let (client, kept, at) = await fetching()
        await client.setLink(.unreachable(since: nil))
        await client.setFail(.init("no link"))
        let job = Task { await kept.fetch(ids[0], kept: true, name: "film.mov", at: at) }
        while kept.coming[ids[0]]?.waits != true { await Task.yield() }
        XCTAssertEqual(kept.line(ids[0], kept: true, size: nil), "Waiting for \(kept.states[ids[0]]?.on ?? "your environment")")
        XCTAssertEqual([KeptFiles.words(61_000_000, of: 96_000_000), KeptFiles.words(900_000, of: 96_000_000)], ["61 of 96 MB", "900 KB of 96 MB"])
        await client.setLink(.connected)
        let url = await job.value
        XCTAssertEqual(try url.map { try Data(contentsOf: $0) }, long)
    }

    func testNoRoomIsSaidAndAVeryLargeOneIsAskedAboutOnMobileData() async throws {
        let (client, kept, at) = await fetching(), room = FetchedFiles.room
        defer { FetchedFiles.room = room }
        FetchedFiles.room = { FetchedFiles.leaves + 10 }
        let none = await kept.fetch(ids[0], kept: true, name: "film.mov", at: at)
        XCTAssertNil(none)
        XCTAssertEqual(kept.refused[ids[0]], "No room on this phone. It takes 1 KB more.")
        FetchedFiles.room = { .max }
        await client.setSizes(Fetches.large + 1)
        kept.metered = { true }
        let asking = Task { await kept.fetch(ids[0], kept: true, name: "film.mov", at: at) }
        while kept.asks == nil { await Task.yield() }
        XCTAssertEqual(kept.asks?.name, "film.mov")
        kept.decide(false)
        let refused = await asking.value
        XCTAssertNil(refused)
        XCTAssertNil(kept.refused[ids[0]])
    }

    /// Pressed in one conversation and again in another one, or in the library's page: one file comes, once, and either place can stop it.
    func testOneFileIsFetchedOnceWhoeverAsks() async throws {
        let (client, kept, at) = await fetching(), other = KeptFiles(client: client), id = ids[0]
        let first = Task { await kept.fetch(id, kept: true, name: "film.mov", at: at) }
        while kept.coming[id] == nil { await Task.yield() }
        XCTAssertNotNil(other.coming[id], "its card there shows it too")
        let second = Task { await other.fetch(id, kept: true, name: "film.mov", at: .attached(session: "s", seq: 1, file: id)) }
        let urls = await [first.value, second.value]
        XCTAssertEqual(urls[0], urls[1])
        XCTAssertEqual(try urls[0].map { try Data(contentsOf: $0) }, long)
        let offsets = await client.pieces.map(\.offset)
        XCTAssertEqual(offsets, (0..<10).map { Int64($0 * 100) }, "no piece came twice")
        XCTAssertEqual(other.line(id, kept: true, size: 1_000), "On this phone · 1 KB")

        FetchedFiles.drop(id)
        let again = Task { await kept.fetch(id, kept: true, name: "film.mov", at: at) }
        while kept.coming[id] == nil { await Task.yield() }
        other.stop(id)
        let stopped = await again.value
        XCTAssertNil(stopped)
        // Pressed again at once, it goes on by itself.
        let url = await other.fetch(id, kept: true, name: "film.mov", at: at)
        XCTAssertEqual(try url.map { try Data(contentsOf: $0) }, long)
    }

    /// Two files the library doesn't keep, each the first of its message, at the same time: each is itself, and the one that is open stays.
    func testTwoFilesNeverShareAPlace() async throws {
        let (client, kept, _) = await fetching(), other = Data(long.reversed())
        await client.setLibraryBytes("other", other)
        let one = Task { await kept.fetch("s#41/1", kept: false, name: "a.txt", at: .library(id: "k.film")) }
        let two = Task { await kept.fetch("s#57/1", kept: false, name: "a.txt", at: .library(id: "other")) }
        let first = try await XCTUnwrapAsync(one.value), second = try await XCTUnwrapAsync(two.value)
        XCTAssertNotEqual(first, second)
        XCTAssertEqual([try Data(contentsOf: first), try Data(contentsOf: second)], [long, other])
        let third = await kept.fetch("s#41/1", kept: false, name: "a.txt", at: .library(id: "k.film"))
        XCTAssertNotEqual(third, first, "got anew, beside what is open")
        XCTAssertTrue(FileManager.default.fileExists(atPath: first.path))
    }
    private func XCTUnwrapAsync(_ url: URL?) throws -> URL { try XCTUnwrap(url) }

    /// Only a file with every byte is whole; a piece never goes past the end of what is there.
    func testAFileIsWholeOnlyWithEveryByte() throws {
        try FetchedFiles.add(Data(count: 100), to: "f", at: 0)
        XCTAssertThrowsError(try FetchedFiles.add(Data(count: 100), to: "f", at: 200))
        XCTAssertEqual(FetchedFiles.begun("f"), 100)
        XCTAssertThrowsError(try FetchedFiles.whole("f", name: "f", size: 300))
        XCTAssertNil(FetchedFiles.at("f"))
        XCTAssertThrowsError(try FetchedFiles.add(Data(count: 100), to: "none", at: 100))
    }

    /// A name from another computer is kept whole where the phone's file system takes it, is cut at the end of its stem where it doesn't,
    /// and is never empty.
    func testAVeryLongNameIsStillKept() throws {
        // 251 letters of three bytes each and ".pdf": 255 UTF-16 units, the most a name takes.
        let longest = String(repeating: "あ", count: 251) + ".pdf"
        XCTAssertEqual(FetchedFiles.safe(longest), longest)
        try FetchedFiles.add(Data(count: 3), to: "long", at: 0)
        XCTAssertEqual(try FetchedFiles.whole("long", name: "あ" + longest, size: 3).lastPathComponent.utf16.count, 255)
        // Letters the disk takes apart count as their parts: each of these names is moved onto the disk.
        for (n, letter) in ["が", "한", "é"].enumerated() {
            try FetchedFiles.add(Data(count: 3), to: "apart-\(n)", at: 0)
            XCTAssertNoThrow(try FetchedFiles.whole("apart-\(n)", name: String(repeating: letter, count: 251) + ".pdf", size: 3), letter)
        }
        let faces = FetchedFiles.safe(String(repeating: "😀", count: 200) + ".pdf")
        XCTAssertEqual(faces, String(repeating: "😀", count: 125) + ".pdf")
        let marked = "a" + String(repeating: "\u{301}", count: 300)
        XCTAssertEqual([FetchedFiles.safe(marked), FetchedFiles.safe(".." + marked)], ["file", "file"])
        XCTAssertEqual(FetchedFiles.safe("見積書 2.pdf"), "見積書 2.pdf")
    }

    /// The file just fetched stays, however large; one nobody opened for a day goes first.
    func testAFileJustFetchedNeverGivesWay() throws {
        let old = try { () -> URL in try FetchedFiles.add(Data(count: 10), to: "old", at: 0); return try FetchedFiles.whole("old", name: "old", size: 10) }()
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -3 * 86_400)], ofItemAtPath: old.path)
        try FetchedFiles.add(Data(), to: "new", at: 0)
        let part = FetchedFiles.folder.appendingPathComponent("new/part")
        let h = try FileHandle(forWritingTo: part); try h.truncate(atOffset: UInt64(FetchedFiles.most + 1)); try h.close()
        _ = try FetchedFiles.whole("new", name: "film.mov", size: FetchedFiles.most + 1)
        XCTAssertNil(FetchedFiles.at("old"))
        XCTAssertNotNil(FetchedFiles.at("new"))
    }

    /// Just started, the environment still looks: the page waits and asks again, and never says there is nothing.
    func testTheLibraryAsksAgainWhileItIsStillLookedFor() async {
        let client = FakeEngineClient(scenario: .keptFiles), model = LibraryModel(client: client)
        await client.setLibraryLooks(2)
        model.again = (.milliseconds(5), .seconds(60))
        let asking = await model.load()
        XCTAssertTrue(asking)
        XCTAssertFalse(model.loaded)
        let open = Task { await model.follow() }
        while !model.loaded { await Task.yield() }
        XCTAssertEqual(model.items.count, 6)
        open.cancel()
        await model.delete(model.items[0])
        await client.setLibrary(SampleData.libraryItems)
        await model.load()
        XCTAssertEqual(model.items.map(\.name).first, "Harbour.jpg", "one deleted here doesn't come back from a list made before")
    }

    func testRefusedRemovalKeepsTheFileAndShowsWhy() async throws {
        let client = FakeEngineClient(scenario: .keptFiles), model = LibraryModel(client: client)
        await model.load()
        let item = try XCTUnwrap(model.items.first)
        await client.refuseNextEdit("This file is in use.")
        await model.delete(item)
        XCTAssertEqual(model.items.first?.id, item.id)
        XCTAssertEqual(model.errorText, "This file is in use.")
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

    private static let many = (0..<130).map { LibraryItem(id: "f\($0)", name: $0 % 2 == 0 ? "Plan \($0).pdf" : "Note \($0).md", kind: "document", at: Int64(1000 - $0), on: "Studio", of: "Alpha") }

    /// A page still on its way for the list before holds up none of the list after a search.
    func testAnotherListsNextPageDoesntWaitForTheOldOnes() async {
        let client = FakeEngineClient(scenario: .keptFiles), model = LibraryModel(client: client)
        await client.setLibrary(Self.many)
        await model.load()
        XCTAssertEqual(model.items.count, 60)
        let (asked, isAsked) = AsyncStream.makeStream(of: Void.self), (go, goes) = AsyncStream.makeStream(of: Void.self)
        await client.holdNextLibraryPage { isAsked.finish(); for await _ in go {} }
        let old = Task { await model.more() }
        for await _ in asked {}
        model.query = "note"
        await model.load()
        await model.more()
        XCTAssertEqual(model.items.count, 65)
        XCTAssertFalse(model.hasMore)
        goes.finish()
        await old.value
        XCTAssertEqual(model.items.count, 65)
    }

    /// A page that didn't come is asked for again when the list is next read; what was deleted elsewhere goes.
    func testAPageThatDidntComeIsAskedForAgainAndDeletedFilesGo() async {
        let client = FakeEngineClient(scenario: .keptFiles), model = LibraryModel(client: client)
        await client.setLibrary(Self.many)
        await model.load()
        await client.setFail(.init("off"))
        await model.more()
        XCTAssertEqual(model.items.count, 60)
        await model.load()
        XCTAssertEqual(model.items.count, 120)
        let left = Self.many.filter { $0.id != "f75" }
        await client.setLibrary(left)
        await model.load()
        XCTAssertEqual(model.items, Array(left.prefix(120)))
        await model.more()
        XCTAssertEqual(model.items, left)
        await client.setLibrary(Array(Self.many.prefix(50)))
        await model.load()
        XCTAssertEqual(model.items.count, 50)
        XCTAssertFalse(model.hasMore)
    }

    /// A kind, whose, one bot's and the order are asked of the environment; each file knows where it leads.
    func testTheLibraryIsNarrowedAndOrdered() async {
        let client = FakeEngineClient(scenario: .keptFiles), model = LibraryModel(client: client)
        func names(_ ask: LibraryAsk) async -> [String] { model.ask = ask; await model.load(); return model.items.map(\.name) }
        let bots = await names(LibraryAsk(by: .bots)), sessions = await names(LibraryAsk(by: .sessions)), person = await names(LibraryAsk(by: .person))
        XCTAssertEqual(bots, ["Trip plan.pdf", "Photos.zip"])
        XCTAssertEqual(sessions, ["Budget 2027.xlsx", "Walkthrough.mp4", "Notes from the call.md"])
        XCTAssertEqual(person, ["Harbour.jpg"])
        let sheets = await names(LibraryAsk(kinds: ["sheet"])), one = await names(LibraryAsk(bot: "alpha", sort: .name))
        XCTAssertEqual(sheets, ["Budget 2027.xlsx"])
        XCTAssertEqual(one, ["Harbour.jpg", "Photos.zip", "Trip plan.pdf"])
        XCTAssertEqual(model.items.map(\.bot), ["alpha", "alpha", "alpha"])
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

    /// Its environment makes the small picture, whatever the picture's own size; a file that is no picture and one that lies on an environment that is
    /// off are not asked for.
    func testTheLibraryAsksForASmallPictureOfALargeOne() async {
        let client = FakeEngineClient(scenario: .keptFiles), size = CGSize(width: 40, height: 30)
        let drawn = UIGraphicsImageRenderer(size: size).pngData { c in UIColor.red.setFill(); c.fill(CGRect(origin: .zero, size: size)) }
        let large = LibraryItem(id: "k.large", name: "Harbour.jpg", kind: "picture", at: 1, size: 48_000_000, on: "Studio", of: "Alpha")
        await client.setLibraryBytes("k.large", drawn)
        let small = await LibraryPreviews.of(large, client: client)
        XCTAssertNotNil(small)
        _ = await LibraryPreviews.of(LibraryItem(id: "k.off", name: "Away.jpg", kind: "picture", at: 1, size: 100, on: "Laptop", off: true, of: "Alpha"), client: client)
        _ = await LibraryPreviews.of(LibraryItem(id: "k.pdf", name: "Trip plan.pdf", kind: "document", at: 1, size: 100, on: "Studio", of: "Alpha"), client: client)
        let asked = await client.previewsAsked
        XCTAssertEqual(asked, ["k.large"])
    }

    func testANameNeverMakesAPath() {
        XCTAssertEqual(["../../x.txt", "a\\b.txt", "..", ""].map(FetchedFiles.safe), ["x.txt", "b.txt", "file", "file"])
    }
}
