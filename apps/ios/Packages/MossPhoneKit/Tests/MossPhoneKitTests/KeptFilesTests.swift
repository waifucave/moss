import XCTest
@testable import MossPhoneKit

/// The files the library keeps: a card says when one can't be opened now, and opens again once it can.
@MainActor
final class KeptFilesTests: XCTestCase {
    private let files = SampleData.keptConversation[1].files
    private var ids: [String] { files.compactMap(\.file) }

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
        let bots = try await client.bots()
        let model = ConversationModel(source: .bot(try XCTUnwrap(bots.first { $0.id == "alpha" })), client: client)
        await model.load()
        let message = try XCTUnwrap(model.messages.last)
        let first = await model.fetchReplyFile(message.files[0], in: message)
        XCTAssertNotNil(first)
        XCTAssertNil(model.keptFiles.word(message.files[0]))
        await client.setKept(KeptFile(id: ids[0], state: .deleted))
        await client.setFail(.init("off"))
        let again = await model.fetchReplyFile(message.files[0], in: message)
        XCTAssertNil(again)
        XCTAssertEqual(model.keptFiles.word(message.files[0]), "Deleted from the library")
        XCTAssertTrue(model.keptFiles.getting.isEmpty)
    }
}
