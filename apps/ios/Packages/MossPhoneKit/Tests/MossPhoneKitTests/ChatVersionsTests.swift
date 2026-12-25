import XCTest
@testable import MossPhoneKit

/// All versions of a chat are one chat: one row, and a way from one to the next where they part (the desktop's `chat-versions.test.ts`).
final class ChatVersionsTests: XCTestCase {
    private func s(_ id: String, _ at: Int64, _ version: (from: String, at: Int64)? = nil, files: Bool = false, title: String? = nil) -> SessionRow {
        SessionRow(id: id, computer: "Studio", title: title, status: .idle, startedAt: at, updatedAt: at, chat: true,
                   version: version.map { ChatVersion(root: "a", from: $0.from, at: $0.at, files: files) })
    }
    /// a: the first. b and c: its message at 5 written anew, twice. d: b's own message at 9. e: a's first message. x: a chat of its own.
    private var all: [SessionRow] {
        [s("a", 1, title: "Words"), s("b", 2, ("a", 5), files: true), s("c", 3, ("a", 5)), s("d", 4, ("b", 9)), s("e", 5, ("a", 0)), s("x", 6, title: "Other")]
    }
    private func rows(_ l: [SessionRow], _ shown: String? = nil) -> [String] { ChatVersions.oneOfEach(l, shown: shown).map { $0.id + " " + ($0.title ?? "-") } }

    func testTheyAreOneRow() {
        XCTAssertEqual(rows(all), ["e Words", "x Other"])
        XCTAssertEqual(rows(all, "c"), ["c Words", "x Other"])
        XCTAssertEqual(rows(all.map { r in var r = r; if r.id == "d" { r.needsYou = NeedsYou(cards: 1, questions: 0) }; return r }), ["d Words", "x Other"])
    }

    func testEachMessageWithVersionsSaysWhichIsShown() {
        typealias P = ChatVersions.Place
        XCTAssertEqual(ChatVersions.places(in: "a", all), [P(at: 0, ids: ["a", "e"], now: 0), P(at: 5, ids: ["a", "b", "c"], now: 0)])
        XCTAssertEqual(ChatVersions.places(in: "d", all), [P(at: 0, ids: ["a", "e"], now: 0), P(at: 5, ids: ["a", "b", "c"], now: 1, files: true), P(at: 9, ids: ["b", "d"], now: 1)])
        XCTAssertEqual(ChatVersions.places(in: "c", all), [P(at: 0, ids: ["a", "e"], now: 0), P(at: 5, ids: ["a", "b", "c"], now: 2)])
        XCTAssertEqual(ChatVersions.places(in: "e", all), [P(at: 0, ids: ["a", "e"], now: 1)])
        XCTAssertEqual(ChatVersions.places(in: "x", all), [])
    }

    @MainActor private func open(_ id: String, _ c: FakeEngineClient) async throws -> ConversationModel {
        let rows = try await c.sessions()
        let m = ConversationModel(source: .session(try XCTUnwrap(rows.first { $0.id == id })), client: c)
        await m.prepare()
        await m.boxTask?.value
        return m
    }

    @MainActor func testTheListAndTheChatShowTheOneOnTheScreen() async throws {
        let c = FakeEngineClient(scenario: .chatVersions)
        let list = SessionsListModel(client: c)
        await list.load()
        XCTAssertEqual(list.rows.filter(\.chat).map(\.id), ["chat2", "chat1b"])
        list.shown = "chat1"
        XCTAssertEqual(list.rows.filter(\.chat).map(\.id), ["chat1", "chat2"])
        let m = try await open("chat1b", c)
        let places = m.versions(ChatVersions.places(in: "chat1b", list.sessions))
        XCTAssertEqual(places["chat1b#8"], ChatVersions.Place(at: 6, ids: ["chat1", "chat1b"], now: 1, files: true))
        XCTAssertEqual(places.count, 1)
        m.startsAt = 6
        XCTAssertEqual(m.startsAtMessage, "chat1b#8")
    }

    @MainActor func testAMessageWrittenAnewGoesInItsPlaceInAnotherVersion() async throws {
        let c = FakeEngineClient(scenario: .chatVersions)
        let m = try await open("chat1", c)
        m.draft = "Half a thought"
        let car = try XCTUnwrap(m.messages.first { $0.id == "chat1#7" })
        XCTAssertTrue(m.canWriteAnew(car))
        XCTAssertFalse(m.canWriteAnew(try XCTUnwrap(m.messages.first { $0.id == "chat1#10" })), "an answer isn't the person's")
        m.writeAnew(car)
        XCTAssertEqual(m.draft, "And by car?")
        m.leaveAnew()
        XCTAssertEqual(m.draft, "Half a thought")
        m.writeAnew(car)
        m.draft = "And by bus?"
        let went = await m.send()
        XCTAssertTrue(went)
        let acts = await c.acts, sent = await c.sent
        XCTAssertEqual(acts, [.anew(7)])
        guard case .version(let id, nil, nil)? = m.opens else { return XCTFail("the version isn't opened") }
        XCTAssertEqual(sent.last?.session, id)
        XCTAssertEqual(sent.last?.text, "And by bus?")
        XCTAssertNil(m.anew)
        XCTAssertEqual(m.draft, "Half a thought")
        let made = try await c.sessions().first { $0.id == id }
        XCTAssertEqual(made?.version, ChatVersion(root: "chat1", from: "chat1", at: 7))
    }

    /// While it works nothing is written anew, and where the environment has no such thing the words stay.
    @MainActor func testWhatDoesNotGoStays() async throws {
        let c = FakeEngineClient(scenario: .chatVersions)
        let m = try await open("chat1", c)
        let car = try XCTUnwrap(m.messages.first { $0.id == "chat1#7" })
        m.writeAnew(car)
        await c.setBox(nil)
        let went = await m.send()
        XCTAssertFalse(went)
        XCTAssertEqual(m.draft, "And by car?")
        XCTAssertNotNil(m.anew)
        XCTAssertEqual(m.errorText, "Update MOSS on your environment to edit a message from here.")
        m.leaveAnew()
        m.hears(.statusLine(subject: "chat1", line: "Working"))
        XCTAssertFalse(m.canWriteAnew(car))
    }
}
