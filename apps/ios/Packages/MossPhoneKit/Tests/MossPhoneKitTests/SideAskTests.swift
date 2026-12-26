import XCTest
@testable import MossPhoneKit

/// Beginning a side chat: from the session's menu, or about one answer, whose words stand quoted over the question.
@MainActor
final class SideAskTests: XCTestCase {
    private func model(_ id: String, _ client: FakeEngineClient, opens: Bool = true) async throws -> ConversationModel {
        let row = try await client.sessions().first { $0.id == id }
        let model = ConversationModel(source: .session(try XCTUnwrap(row)), client: client)
        model.opensSessions = opens
        await model.load()
        await model.loadComposer()
        await model.boxTask?.value
        return model
    }

    /// The desktop's quote (`beside.ts`).
    func testAnAnswerIsQuotedWithoutItsMarksAndCutBetweenTwoWords() {
        XCTAssertEqual(SideAsk.quote(of: "## Done\n\n- **Four** files, see [the list](https://example.com/a)\n- `profile` first\n\n```sh\nls\n```"), "Done Four files, see the list profile first ls")
        let long = SideAsk.quote(of: String(repeating: "word ", count: 100))
        XCTAssertLessThanOrEqual(long.count, SideAsk.quoted); XCTAssertTrue(long.hasSuffix("word"))
        XCTAssertEqual(SideAsk.asking("Why?", about: "It **waits**."), "\u{201c}It waits.\u{201d}\n\nWhy?")
        XCTAssertEqual(SideAsk.asking("Why?", about: nil), "Why?")
    }

    func testTheChatBeginsWithTheQuestionAndNotBefore() async throws {
        let c = FakeEngineClient(scenario: .branches)
        let ask = SideAsk(session: "c2", about: "Four of them.", client: c)
        XCTAssertFalse(ask.canSend)
        let none = await c.acts
        XCTAssertEqual(none, [])
        ask.draft = " Which four? "
        let begun = await ask.send()
        let chat = try XCTUnwrap(begun?.chat), sent = await c.sent, acts = await c.acts
        XCTAssertEqual(acts, [.sideChat])
        XCTAssertEqual(sent.map(\.session), [chat]); XCTAssertEqual(sent.map(\.text), ["\u{201c}Four of them.\u{201d}\n\nWhich four?"])
        XCTAssertEqual(ask.draft, ""); XCTAssertNil(ask.about)
        let row = try await c.sessions().first { $0.id == chat }
        XCTAssertEqual(row?.sideOf, "c2")
    }

    func testOneThatWasRefusedKeepsTheQuestion() async throws {
        let c = FakeEngineClient(scenario: .branches)
        await c.refuseStarts("Studio is asleep.")
        let ask = SideAsk(session: "c2", about: "Four of them.", client: c)
        ask.draft = "Which four?"
        let begun = await ask.send()
        XCTAssertNil(begun); XCTAssertEqual(ask.note, "Studio is asleep."); XCTAssertEqual(ask.draft, "Which four?"); XCTAssertEqual(ask.about, "Four of them.")
    }

    func testAnAgentThatCantSaysSoInTheSlashList() async throws {
        let c = FakeEngineClient(scenario: .branches)
        let can = try await model("c2", c), cannot = try await model("c5", c), words = "Gemini can't hold a side chat yet."
        XCTAssertTrue(can.asksBeside); XCTAssertNil(can.commands.first { $0.name == "btw" }?.off)
        XCTAssertFalse(cannot.asksBeside); XCTAssertEqual(cannot.commands.first { $0.name == "btw" }?.off, words)
        XCTAssertFalse(BoxHint.can(box: cannot.box, commands: cannot.commands, running: true).contains(.btw), "no hint of what can't be done")
        cannot.draft = "/btw why?"
        _ = await cannot.send()
        XCTAssertEqual(cannot.errorText, words); XCTAssertEqual(cannot.draft, "/btw why?")
        // Shown beside a bot's conversation there is no page to begin one on.
        let beside = try await model("c2", c, opens: false)
        XCTAssertFalse(beside.asksBeside)
    }
}
