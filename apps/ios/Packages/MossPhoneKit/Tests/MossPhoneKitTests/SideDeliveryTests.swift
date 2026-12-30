import XCTest
@testable import MossPhoneKit

@MainActor
final class SideDeliveryTests: XCTestCase {
    func testLeavingDuringSendKeepsOnlyTheNextWords() async throws {
        let client = FakeEngineClient(scenario: .sideChats)
        let sessions = SessionsListModel(client: client)
        await sessions.load()
        let row = try XCTUnwrap(sessions.beside.of("c1").last)
        for suffix in ["", " Next"] {
            let model = sessions.conversation(with: row)
            model.draft = "First"
            await client.holdSend()
            let sending = Task { await model.send() }
            await client.sendIsOnItsWay()
            model.draft += suffix
            sessions.keepSideDraft(model)
            await client.letSendGo()
            let accepted = await sending.value
            XCTAssertTrue(accepted)
            XCTAssertEqual(sessions.conversation(with: row).draft, suffix)
        }
    }

    func testTheSameAttachmentAndIdentitySurviveDismissalAndAnUnansweredSend() async throws {
        let client = FakeEngineClient(scenario: .sideChats)
        let sessions = SessionsListModel(client: client)
        await sessions.load()
        let row = try XCTUnwrap(sessions.beside.of("c1").last)
        let model = sessions.conversation(with: row)
        let file = await model.stageFile(name: "report.txt", size: 3, data: Data("abc".utf8))
        let picture = await model.stage(Data([1]), thumbnail: Data([2]))
        XCTAssertNotNil(file)
        XCTAssertNotNil(picture)
        sessions.keepSideDraft(model)
        let draft = sessions.conversation(with: row)
        XCTAssertEqual(draft.staged.first?.path, picture)
        XCTAssertEqual(draft.stagedFiles.first?.path, file)
        draft.draft = "Review these"
        await client.loseNextSendAnswer()
        let accepted = await draft.send()
        XCTAssertFalse(accepted)
        sessions.keepSideDraft(draft)
        let again = sessions.conversation(with: row)
        let first = await client.sent
        XCTAssertEqual(again.failedSend?.id, first.first?.clientMessageId)
        await again.retry()
        let deliveries = await client.sent
        XCTAssertEqual(deliveries.count, 1)
        XCTAssertFalse(again.hasSideDraft)
        again.draft = "Another"
        sessions.keepSideDraft(again)
        sessions.apply(.sessionRemoved(id: row.id))
        XCTAssertEqual(sessions.conversation(with: row).draft, "")
    }

    func testTheFirstQuestionKeepsItsIDAfterTheChatWasCreated() async throws {
        let client = FakeEngineClient(scenario: .branches)
        let sessions = SessionsListModel(client: client)
        await client.loseNextSendAnswer()
        let begun = try await SideAsk.begin(beside: "c2", "/compact", client: client)
        let question = try XCTUnwrap(begun.unsent)
        sessions.keepQuestion(question, in: begun.chat)
        await sessions.load()
        let row = try XCTUnwrap(sessions.beside.of("c2").first { $0.id == begun.chat })
        let model = sessions.conversation(with: row)
        await model.loadComposer()
        await model.boxTask?.value
        XCTAssertEqual(model.failedSend?.id, question.id)
        await model.retry()
        let sent = await client.sent, acts = await client.acts
        XCTAssertEqual(sent.map(\.clientMessageId), [question.id])
        XCTAssertEqual(acts, [.sideChat])
        XCTAssertEqual(model.draft, "")
    }
}
