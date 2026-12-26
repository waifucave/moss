import XCTest
@testable import MossPhoneKit

/// A chat reads as a chat: never as a session in the folder it keeps for itself.
final class ChatRowsTests: XCTestCase {
    /// A conversation a little longer than the screen rests with its first line, the day, where the name stands: that line is gone there.
    func testADaysLineIsGoneBeforeItComesUnderTheName() {
        XCTAssertEqual(DayLine.seen(160, under: 141), 1)
        XCTAssertEqual(DayLine.seen(147, under: 141), 1)
        XCTAssertEqual(DayLine.seen(141, under: 141), 0)
        XCTAssertEqual(DayLine.seen(120, under: 141), 0)
        XCTAssertEqual(DayLine.seen(120, under: 0), 1, "where nothing stands over it, it is there")
    }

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

    @MainActor func testALevelThatMeansSomethingElseForTheAgentSaysSo() {
        let notes = ["ask-risky": "Codex has no mode for this: MOSS answers what it asks."]
        XCTAssertEqual(PermissionLevel.askRisky.detail(chat: false, notes: notes), notes["ask-risky"])
        XCTAssertEqual(PermissionLevel.ask.detail(chat: false, notes: notes), PermissionLevel.ask.detail(chat: false))
        XCTAssertTrue(ComposerControls.permissionMore().contains(ComposerControls.ownModeLine))
        XCTAssertFalse(ComposerControls.permissionMore(chat: true).contains(ComposerControls.ownModeLine))
    }

    /// A coding agent's card leads to its session; a bot's own card, or one of a session nobody lists, to none.
    @MainActor func testACodingAgentsCardOpensItsSession() async {
        let row = SampleData.sessions.first { $0.kind == "coding" }!
        var card = SampleData.cards[0]
        card.session = row.id; card.kind = "agent-permission"
        XCTAssertEqual(card.agentSession, row.id)
        card.kind = "tool"
        XCTAssertNil(card.agentSession)
        let fake = FakeEngineClient(scenario: .idle)
        let model = await ConversationModel.ofSession(row.id, client: fake, hostID: "default", draftStore: nil)
        XCTAssertEqual(model?.title, row.title)
        let none = await ConversationModel.ofSession("coding_nobody", client: fake, hostID: "default", draftStore: nil)
        XCTAssertNil(none)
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
