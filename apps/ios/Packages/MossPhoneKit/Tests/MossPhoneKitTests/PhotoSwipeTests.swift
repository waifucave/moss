import XCTest
@testable import MossPhoneKit

/// What is got, asked and played as a person swipes from one open picture to the next.
@MainActor
final class PhotoSwipeTests: XCTestCase {
    private func fileID(_ letter: String) -> String { "file_" + String(repeating: letter, count: 32) }
    private var kept: KeptFiles!
    private var client: FakeEngineClient!
    override func setUp() async throws {
        client = FakeEngineClient(scenario: .keptFiles)
        kept = KeptFiles(client: client, fetches: Fetches())
        kept.metered = { true }
        await client.setSizes(Fetches.large + 1)
        for letter in ["8", "9"] { FetchedFiles.drop(fileID(letter)) }
    }
    private func page(_ letter: String, _ name: String) -> ZoomedPage {
        let id = fileID(letter), kept = kept!
        return ZoomedPage(ZoomedFile(id: id, name: name, film: ZoomedFile.kind(name) == .film, preview: { nil }, kept: kept, key: id) { await kept.fetch(id, kept: true, name: name, at: .library(id: "k." + id)) })
    }
    private func until(_ what: () -> Bool) async { for _ in 0..<400 where !what() { try? await Task.sleep(for: .milliseconds(5)) } }

    func testAFilmSwipedToWaitsForAPress() async {
        let film = page("8", "Boat.mov")
        film.stand(pressed: false) {}
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertFalse(film.comes)
        XCTAssertNil(kept.asks)
        film.press()
        await until { kept.asks != nil }
        XCTAssertEqual(kept.asks?.name, "Boat.mov")
        film.leave()
        XCTAssertNil(kept.asks, "swiped away it isn't asked about any more")
        XCTAssertFalse(film.comes)
    }

    /// Who swipes past a large one is asked nothing; who stays is asked, and after a no it can still be got.
    func testALargePictureIsAskedAboutWhereThePersonStays() async {
        let first = page("8", "One.jpg"), second = page("9", "Two.jpg")
        var gone = false
        first.stand(pressed: false) { gone = true }
        first.leave()
        second.stand(pressed: false) { gone = true }
        await until { kept.asks != nil }
        XCTAssertEqual(kept.asks?.name, "Two.jpg", "one question, about the one that is shown")
        second.refuse(); kept.decide(false)
        await until { second.left }
        XCTAssertTrue(second.left); XCTAssertFalse(second.lost); XCTAssertFalse(gone, "the others stay open")
        second.press()
        await until { kept.asks != nil }
        XCTAssertNotNil(kept.asks)
        second.leave()
        // The one that was pressed closes with a no, as there is nothing to show.
        let pressed = page("8", "One.jpg")
        pressed.stand(pressed: true) { gone = true }
        await until { kept.asks != nil }
        pressed.refuse(); kept.decide(false)
        await until { gone }
        XCTAssertTrue(gone)
    }

    /// Each picture and film once, in the order of the messages; one that can't be had now only when it was pressed.
    func testTheConversationsPicturesStandInTheirOrder() async throws {
        let client = FakeEngineClient(scenario: .everything), bots = try await client.bots(), bot = try XCTUnwrap(bots.first { $0.id == "tansy" })
        let model = ConversationModel(source: .bot(bot), client: client)
        await model.load()
        let ids = model.zoomed(from: "").map(\.id)
        XCTAssertGreaterThan(ids.count, 1)
        XCTAssertEqual(ids.count, Set(ids).count)
        let rows = model.messages.map(\.rowID), at = ids.compactMap { id in ZoomedFile.row(of: id).flatMap(rows.firstIndex) }
        XCTAssertEqual(at.count, ids.count)
        XCTAssertEqual(at, at.sorted())
        XCTAssertTrue(model.zoomed(from: "").contains { $0.film })
    }
}
