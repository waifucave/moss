import XCTest
@testable import MossPhoneKit

/// A chat reads as a chat: never as a session in the folder it keeps for itself.
final class ChatRowsTests: XCTestCase {
    @MainActor func testAChatHasNoFolderAndAWordOfItsOwn() {
        let named = SampleData.chats[0], fresh = SampleData.chats[1], c = FakeEngineClient(scenario: .chats)
        XCTAssertEqual(named.project, "")
        XCTAssertEqual(named.place, "Chat")
        let chat = ConversationModel(source: .session(fresh), client: c)
        XCTAssertEqual(chat.title, "New chat")
        XCTAssertEqual(chat.placeholder, "Reply")
        XCTAssertTrue(chat.isChat)
        let session = SampleData.sessions[0]
        XCTAssertEqual(session.place, session.project)
        XCTAssertFalse(ConversationModel(source: .session(session), client: c).isChat)
    }

    @MainActor func testANewOneBeginsWhereThePersonWasLast() async throws {
        let c = FakeEngineClient(scenario: .chats), places = MemoryBarStore(chatLast: true)
        let m = NewSessionModel(client: c, computer: "Studio", places: places)
        await m.load()
        XCTAssertTrue(m.chat)
        XCTAssertEqual(m.backend, "moss-code")
        XCTAssertTrue(m.canStart, "a chat needs no folder")
        let began = await m.start()
        let id = try XCTUnwrap(began)
        let started = await c.started
        XCTAssertEqual(started, [StartRequest(backend: "moss-code", computer: "Studio", root: "", model: m.model, effort: m.effort, chat: true)])
        let rows = try await c.sessions()
        XCTAssertEqual(rows.first { $0.id == id }?.chat, true)

        m.opened(SampleData.sessions[0])
        XCTAssertFalse(m.chat)
        XCTAssertFalse(places.chatLast)
        XCTAssertNotEqual(m.folder, "")
        m.opened(SampleData.chats[0])
        XCTAssertTrue(m.chat)
        XCTAssertTrue(places.chatLast)
        // Words already written stay for what they were for.
        m.firstMessage = "Trains to the coast"
        m.opened(SampleData.sessions[0])
        XCTAssertTrue(m.chat)
        XCTAssertFalse(places.chatLast)
    }

    @MainActor func testASessionAgainHasTheAgentChosenBefore() async {
        let m = NewSessionModel(client: FakeEngineClient(scenario: .chats), computer: "Studio")
        await m.load()
        let was = m.backend
        XCTAssertNotEqual(was, "moss-code")
        m.begin(chat: true)
        XCTAssertEqual(m.backend, "moss-code")
        m.begin(chat: false)
        XCTAssertEqual(m.backend, was)
    }

    @MainActor func testAChatHasItsOwnWordsForTheLevels() {
        XCTAssertEqual(PermissionLevel.choices(chat: true, current: nil), [.readOnly, .ask, .askRisky, .automatic])
        XCTAssertEqual(PermissionLevel.choices(chat: true, current: .acceptEdits), [.readOnly, .ask, .acceptEdits, .automatic])
        XCTAssertEqual(PermissionLevel.choices(chat: false, current: .ask), Array(PermissionLevel.allCases.dropFirst()))
        XCTAssertEqual(PermissionLevel.choices(chat: false, current: .ask, plans: true), PermissionLevel.allCases, "Plan stands first where the agent has that mode")
        XCTAssertFalse(PermissionLevel.choices(chat: true, current: nil, plans: true).contains(.plan))
        XCTAssertEqual(PermissionLevel.allCases.map { $0.title(chat: true) }, ["Plan", "Read only", "Ask before every tool", "Ask when needed", "Ask when needed", "Fully automatic"])
        XCTAssertEqual(PermissionLevel.ask.title(chat: false), PermissionLevel.ask.title)
    }

    func testTheGreetingFollowsTheHour() {
        XCTAssertEqual([2, 9, 14, 20, 23].map { CodeHome.greeting($0) }, ["Still awake?", "Good morning", "Good afternoon", "Good evening", "Still awake?"])
    }

    func testARowSaysNothingOfChatsUnlessItIsOne() throws {
        let session = try JSONEncoder().encode(SampleData.sessions[0]), chat = try JSONEncoder().encode(SampleData.chats[0])
        XCTAssertFalse(String(decoding: session, as: UTF8.self).contains("chatMark"))
        XCTAssertFalse(try JSONDecoder().decode(SessionRow.self, from: session).chat)
        XCTAssertTrue(try JSONDecoder().decode(SessionRow.self, from: chat).chat)
    }
}
