import XCTest
@testable import MossPhoneKit

@MainActor
final class SideChatTests: XCTestCase {
    func testASideChatIsItsSessionsAndNeverOneOfTheList() async {
        let sessions = SessionsListModel(client: FakeEngineClient(scenario: .sideChats))
        await sessions.load()
        XCTAssertFalse(sessions.sessions.contains { $0.sideOf != nil })
        XCTAssertEqual(sessions.beside.of("c1").map(\.id), ["side1", "side2"])
        XCTAssertEqual(sessions.beside.of("c2").count, 0)
        XCTAssertEqual(sessions.beside.session(of: "side2"), "c1")
    }

    func testASessionSaysThatItsSideChatNeedsThePerson() async throws {
        let sessions = SessionsListModel(client: FakeEngineClient(scenario: .sideChats))
        await sessions.load()
        let badge = { sessions.sessions.first { $0.id == "c1" }?.badge }
        XCTAssertEqual(badge(), .needsYou)
        XCTAssertEqual(sessions.needsYouCount, 1)
        // Answered: the session goes back to its own state. A new one that asks is heard as it comes.
        var chat = try XCTUnwrap(sessions.beside.of("c1").first)
        chat.needsYou = NeedsYou(cards: 0, questions: 0)
        sessions.apply(.sessionChanged(chat))
        XCTAssertEqual(badge(), .running)
        sessions.apply(.sessionChanged(SessionRow(id: "side3", computer: "Studio", status: .idle, startedAt: 1, updatedAt: 2, needsYou: NeedsYou(cards: 1, questions: 0), sideOf: "c1")))
        XCTAssertEqual(badge(), .needsYou)
        XCTAssertEqual(sessions.beside.waiting("c1").map(\.sideTitle), ["Side chat"])
        sessions.apply(.sessionRemoved(id: "side3"))
        XCTAssertEqual(sessions.beside.of("c1").map(\.id).sorted(), ["side1", "side2"])
        XCTAssertEqual(badge(), .running)
    }

    func testASideChatIsReadAndAnsweredWithNoLevelToChoose() async throws {
        let client = FakeEngineClient(scenario: .sideChats)
        let sessions = SessionsListModel(client: client)
        await sessions.load()
        let model = sessions.conversation(with: try XCTUnwrap(sessions.beside.of("c1").last))
        await model.load()
        XCTAssertEqual(model.messages.map(\.role), [.user, .agent])
        XCTAssertTrue(model.isSideChat)
        model.draft = "And how long?"
        await model.send()
        let read = try await client.history(session: "side2", before: nil, limit: 20)
        XCTAssertTrue(read.messages.contains { $0.text == "And how long?" })
        XCTAssertFalse(ConversationModel(source: .session(try XCTUnwrap(sessions.sessions.first)), client: client).isSideChat)
    }
}
