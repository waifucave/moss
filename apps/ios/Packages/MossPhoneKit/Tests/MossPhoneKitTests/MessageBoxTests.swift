import XCTest
@testable import MossPhoneKit

/// A coding session's message box on the phone: the commands of a typed `/`, the messages that wait, the side chat, and the hints.
@MainActor
final class MessageBoxTests: XCTestCase {
    func testWarningsStandUntilTheNextMessageAndACodingSessionKeepsItsLines() async {
        let client = FakeEngineClient(scenario: .warnings)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: client)
        await m.load()
        XCTAssertEqual(m.messages.compactMap(\.warning), [.modelEnded, .localModel, .plan, .allowance, .internet])
        // Of each kind only the newest.
        m.apply(.message(subject: "s_alpha", .warning(.internet, id: "again", text: "Again.", at: 5)))
        XCTAssertEqual(m.messages.filter { $0.warning == .internet }.map(\.text), ["Again."])
        // The person's next message takes them all away, and the bot's the one said since.
        m.apply(.message(subject: "s_alpha", ChatMessage(id: "hi", role: .user, text: "Hi", at: 6)))
        XCTAssertTrue(m.messages.allSatisfy { $0.warning == nil })
        m.apply(.message(subject: "s_alpha", .warning(.internet, id: "more", text: "Still none.", at: 7)))
        XCTAssertEqual(m.messages.last?.warning, .internet)
        m.apply(.message(subject: "s_alpha", ChatMessage(id: "yes", role: .bot, text: "It is.", at: 8)))
        XCTAssertTrue(m.messages.allSatisfy { $0.warning == nil })
        let code = await model("c3", client)
        code.apply(.message(subject: "c3", .warning(.internet, id: "line", text: "No internet.", at: 4)))
        code.apply(.message(subject: "c3", ChatMessage(id: "on", role: .user, text: "Go on", at: 5)))
        XCTAssertTrue(code.messages.contains { $0.text == "No internet." && $0.warning == nil })
    }

    func testABotFailureWaitsForANewMessageAndShowsNoInterruptedLine() async {
        let client = FakeEngineClient(scenario: .quiet)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: client)
        let a = ChatMessage.turnError(id: "one", text: "First", at: 1)
        var b = ChatMessage.turnError(id: "two", text: "Second", at: 2)
        b.failureDetails = "Network"
        await client.setConversation("s_alpha", [a, b])
        await m.load()
        XCTAssertEqual(m.messages.map(\.text), ["Second"])
        XCTAssertEqual(m.messages.first?.failureDetails, "Network")
        m.draft = "Hi"
        let sent = await m.send()
        XCTAssertTrue(sent)
        let messages = await client.sent
        XCTAssertEqual(messages.map { $0.text }, ["Hi"])
        let acts = await client.acts
        let retries = await client.retries
        XCTAssertTrue(acts.isEmpty)
        XCTAssertTrue(retries.isEmpty)
        m.apply(.message(subject: "s_alpha", ChatMessage(id: "hi", role: .user, text: "Hi", at: 3)))
        m.apply(.message(subject: "s_alpha", .interrupted(id: "stop", at: 4)))
        XCTAssertEqual(m.messages.map(\.text), ["Hi"])
        m.apply(.message(subject: "s_alpha", a))
        XCTAssertEqual(m.messages.filter(\.error).map(\.text), ["First"])
        m.apply(.replyBubble(subject: "s_alpha", text: "Here", first: true, answers: nil))
        XCTAssertFalse(m.messages.contains(where: \.error))
        let code = await model("c3", client)
        code.apply(.message(subject: "c3", .interrupted(id: "stop", at: 4)))
        XCTAssertEqual(code.messages.last?.text, "Interrupted")
    }

    func testShortenDoesNotResendOrReplaceTheDraft() async {
        let client = FakeEngineClient(scenario: .quiet)
        var note = ChatMessage(id: "c3#1", role: .note, text: "Chat", at: 1)
        note.shortenChat = true
        await client.setConversation("c3", [note])
        let m = await model("c3", client)
        m.draft = "keep this"
        for id in ["old", note.id, note.id] { await m.shortenChat(after: id) }
        let acts = await client.acts, sent = await client.sent
        XCTAssertEqual(acts, [.compact])
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(m.draft, "keep this")
        XCTAssertEqual(m.shortenedAfter, note.id)
    }
    private func model(_ id: String = "c1", _ client: FakeEngineClient) async -> ConversationModel {
        let model = ConversationModel(source: .session(SampleData.sessions.first { $0.id == id }!), client: client)
        await model.load()
        await model.loadComposer()
        await model.boxTask?.value
        return model
    }
    /// A conversation as the screen has it: it hears what the client says.
    private func open(_ id: String, _ client: FakeEngineClient) async -> ConversationModel {
        let model = ConversationModel(source: .session(SampleData.sessions.first { $0.id == id }!), client: client)
        model.start()
        await until { model.isRunning && model.box != nil }
        return model
    }
    private func until(_ line: UInt = #line, _ done: () -> Bool) async {
        for _ in 0..<400 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(done(), "not in time", line: line)
    }

    func testASlashListsWhatTheEnvironmentOffersAndNarrowsWhileTyping() async {
        let m = await model("c3", FakeEngineClient(scenario: .quiet))
        XCTAssertTrue(m.commandRows.isEmpty)
        m.draft = "/"
        XCTAssertEqual(m.commandRows.map(\.name), ["model", "permissions", "compact", "diff", "btw", "rename", "release-notes", "tidy-tests", "init", "review", "tests.run", "review.diff"])
        m.draft = "/re"
        XCTAssertEqual(m.commandRows.map(\.name), ["rename", "release-notes", "review", "review.diff"])
        m.draft = "/review"
        XCTAssertEqual(m.commandRows.map(\.name), ["review", "review.diff"])
        // Its name is written: what follows is its words.
        m.draft = "/review "
        XCTAssertTrue(m.commandRows.isEmpty)
        for plain in ["/usr/bin is missing", " /", "a /re", "/re\nmore", "/ x"] { m.draft = plain; XCTAssertTrue(m.commandRows.isEmpty, plain) }
    }

    func testAnOlderEnvironmentShowsNoListAndNoHint() async {
        let client = FakeEngineClient(scenario: .midTurn)
        await client.setBox(nil)
        let m = await model("c1", client)
        m.draft = "/"
        XCTAssertNil(m.box); XCTAssertNil(m.hint); XCTAssertTrue(m.commandRows.isEmpty)
        // And what is typed is a message like any other.
        m.draft = "/compact"
        _ = await m.send()
        let sent = await client.sent.map(\.text), acts = await client.acts
        XCTAssertEqual(sent, ["/compact"]); XCTAssertEqual(acts, [])
    }

    func testBtwBeginsASideChatWithItsWordsAndOpensIt() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        let m = await model("c3", client)
        m.draft = "/btw how long does it take?"
        let done = await m.send()
        XCTAssertTrue(done)
        guard case .sideChat(let chat, let unsent) = m.opens else { return XCTFail("nothing opened") }
        XCTAssertNil(unsent)
        let sent = await client.sent
        XCTAssertEqual(sent.map(\.session), [chat]); XCTAssertEqual(sent.map(\.text), ["how long does it take?"])
        XCTAssertEqual(m.draft, "")
        let side = try await client.sessions().first { $0.id == chat }
        XCTAssertEqual(side?.sideOf, "c3")
        // A side chat has none of its own.
        let inside = ConversationModel(source: .session(try XCTUnwrap(side)), client: client)
        await inside.loadComposer(); await inside.boxTask?.value
        XCTAssertFalse(inside.commands.contains { ["btw", "diff", "rename", "permissions"].contains($0.name) })
        XCTAssertFalse(inside.commands.isEmpty)
    }

    func testMossesOwnCommandsAreNoMessagesAndTheAgentsAre() async {
        let client = FakeEngineClient(scenario: .quiet)
        let m = await model("c3", client)
        for (typed, opens) in [("/model", ConversationModel.BoxPanel.model), ("/permissions", .permissions), ("/DIFF", .changes)] {
            m.opens = nil; m.draft = typed
            _ = await m.send()
            XCTAssertEqual(m.opens, opens); XCTAssertEqual(m.draft, "")
        }
        m.draft = "/compact"; _ = await m.send()
        m.draft = "/tests.run"; _ = await m.send()
        m.draft = "/rename"; _ = await m.send()
        XCTAssertEqual(m.draft, "/rename", "with no name it stays, and says what is missing"); XCTAssertNotNil(m.errorText)
        m.draft = "/rename Pairing, once more"; _ = await m.send()
        let acts = await client.acts, run = await client.commandsRun, none = await client.sent.map(\.text)
        XCTAssertEqual(acts, [.compact]); XCTAssertEqual(run, ["tests.run"]); XCTAssertEqual(none, [])
        let title = try? await client.sessions().first { $0.id == "c3" }?.title
        XCTAssertEqual(title, "Pairing, once more")
        m.draft = "/review the last two"; _ = await m.send()
        m.draft = "/unknown thing"; _ = await m.send()
        let sent = await client.sent.map(\.text)
        XCTAssertEqual(sent, ["/review the last two", "/unknown thing"])
    }

    func testPluginArgumentsAndReplyStayOutOfTheConversation() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        let m = await model("c3", client)
        m.draft = "/review.diff the last two"
        let sent = await m.send()
        XCTAssertTrue(sent)
        let calls = await client.hostCalls.filter { $0.method == "command.run" }
        let params = try XCTUnwrap(calls.first?.params)
        let request = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(params.utf8)) as? [String: Any])
        XCTAssertEqual(request["name"] as? String, "review.diff")
        XCTAssertEqual(request["args"] as? [String: String], ["range": "the last two"])
        XCTAssertEqual(m.commandResult, "Reviewed")
        XCTAssertEqual(m.draft, "")
        for line in ["/review.diff {bad", "/tests.run unused"] {
            m.draft = line
            let ok = await m.send()
            XCTAssertFalse(ok)
            XCTAssertEqual(m.draft, line)
            XCTAssertNotNil(m.errorText)
        }
        await m.run(PluginCommand(id: "review.diff", title: "Review the diff"))
        XCTAssertEqual(m.commandPrompt?.id, "review.diff")
        XCTAssertEqual(m.draft, "/tests.run unused")
        let messages = await client.sent, runs = await client.commandsRun
        XCTAssertTrue(messages.isEmpty)
        XCTAssertEqual(runs, ["review.diff"])
    }

    func testCommandSchemasKeepJSONTypesAndOnlyFillAnUnambiguousField() throws {
        func run(_ schema: String, _ text: String) throws -> String {
            let list = #"{"commands":[{"name":"example.run","args":\#(schema)}]}"#
            let form = try CodeCommandForm.read("example.run").answer(list, visible: { $0 })
            return try form.request(text).params
        }
        let object = #"{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}}}"#
        XCTAssertThrowsError(try run(object, "which"))
        XCTAssertEqual(try run(object, #"{"a":"one","b":"two"}"#), #"{"args":{"a":"one","b":"two"},"name":"example.run"}"#)
        XCTAssertEqual(try run(#"{"type":"boolean"}"#, "true"), #"{"args":true,"name":"example.run"}"#)
        XCTAssertThrowsError(try run(#"{"type":"boolean"}"#, "1"))
        XCTAssertEqual(try run(#"{"type":"number"}"#, "-3.5"), #"{"args":-3.5,"name":"example.run"}"#)
        XCTAssertThrowsError(try run(#"{"type":"number"}"#, "true"))
        XCTAssertEqual(try run(#"{"type":"string"}"#, "true"), #"{"args":"true","name":"example.run"}"#)
    }

    func testAMessageGoesInAtOnceOrWaitsItsTurn() async {
        let client = FakeEngineClient(scenario: .midTurn)
        let m = await open("c1", client), before = m.sentRevision
        m.draft = "Use the short name"; _ = await m.send()
        m.draft = "And then the notes"; _ = await m.send(queue: true)
        // The agent's own command is only ever a message of its own.
        m.draft = "/init"; _ = await m.send()
        await until { m.box?.waiting.map(\.text) == ["And then the notes", "/init"] && m.messages.contains { $0.text == "Use the short name" } }
        XCTAssertFalse(m.messages.contains { $0.text == "And then the notes" }, "it stands over the box, not in the conversation")
        // Each takes the conversation to its end as it is sent.
        XCTAssertEqual(m.sentRevision, before + 3)
        let first = m.box!.waiting[0], second = m.box!.waiting[1]
        m.draft = "typed since"
        await m.takeBack(first)
        XCTAssertEqual(m.draft, "And then the notes\ntyped since")
        XCTAssertFalse(m.messages.contains { $0.text == "And then the notes" })
        await m.sendNow(second)
        await until { m.box?.waiting.isEmpty == true && m.messages.contains { $0.text == "/init" } }
        XCTAssertEqual(m.sentRevision, before + 3, "taken later, it moves nobody who reads further up")
        // Gone meanwhile: it is said, and nothing is typed.
        m.draft = ""
        await m.takeBack(first)
        XCTAssertEqual(m.draft, ""); XCTAssertEqual(m.errorText, "That message isn't waiting any more.")
        // Without the link nobody knows whether it still waits.
        m.draft = "One more"; _ = await m.send(queue: true)
        await until { m.box?.waiting.map(\.text) == ["One more"] }
        let third = m.box!.waiting[0]
        await client.dropLink()
        await m.takeBack(third)
        XCTAssertEqual(m.errorText, "That didn't work.")
        await m.sendNow(third)
        XCTAssertEqual(m.errorText, "That didn't work.")
        m.stopListening()
    }

    func testTheHintsAreOnlyWhatIsTrueNow() async {
        let all = SlashCommands.all(box: MessageBox(joins: true, compacts: true, sideChats: true), offers: ComposerOffers(), sideChat: false)
        func can(_ box: MessageBox?, _ running: Bool, _ commands: [SlashCommand]? = nil) -> [BoxHint] { BoxHint.can(box: box, commands: commands ?? all, running: running) }
        XCTAssertEqual(can(nil, false), []); XCTAssertEqual(can(nil, true), [])
        XCTAssertEqual(can(MessageBox(joins: true), false), [.commands, .diff])
        XCTAssertEqual(can(MessageBox(joins: true, used: 0.95), false), [.compact, .commands, .diff])
        XCTAssertEqual(can(MessageBox(joins: true), true), [.queue, .btw])
        XCTAssertEqual(can(MessageBox(joins: false), true), [.queueOnly, .btw])
        let side = SlashCommands.all(box: MessageBox(joins: true, sideChats: true), offers: ComposerOffers(), sideChat: true)
        XCTAssertEqual(can(MessageBox(joins: true), false, side), [.commands]); XCTAssertEqual(can(MessageBox(joins: true), true, side), [.queue])
        // One after the other; a full context before all; never the last again while there is another.
        XCTAssertEqual(BoxHint.next([.commands, .diff], seen: []), .commands)
        XCTAssertEqual(BoxHint.next([.commands, .diff], seen: [.commands]), .diff)
        XCTAssertEqual(BoxHint.next([.commands, .diff], seen: [.queue, .commands, .diff]), .commands)
        XCTAssertEqual(BoxHint.next([.compact, .commands, .diff], seen: [.commands]), .compact)
        XCTAssertEqual(BoxHint.next([.commands], seen: [.commands]), .commands)
        XCTAssertNil(BoxHint.next([], seen: [.commands]))
        let m = await model("c1", FakeEngineClient(scenario: .quiet))
        XCTAssertEqual(m.hint, .commands)
        m.apply(.statusLine(subject: "c1", line: "Working"))
        XCTAssertEqual(m.hint, .queue)
        m.apply(.statusLine(subject: "c1", line: nil))
        XCTAssertEqual(m.hint, .diff)
    }

    func testABotsConversationHasNone() async {
        let client = FakeEngineClient(scenario: .midTurn)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: client)
        await m.load(); await m.loadComposer(); await m.boxTask?.value
        m.draft = "/"
        XCTAssertNil(m.box); XCTAssertTrue(m.commandRows.isEmpty); XCTAssertNil(m.hint)
    }

    /// The message box makes its room by the place its foot is measured at: a rounding's difference isn't another place, or the page is laid out for ever.
    func testAPlaceMeasuredAgainIsTakenOnlyWhenItMoved() {
        var foot: CGFloat = 0
        foot.moves(to: 874)
        for place in [873.9999999999999, 874, 874.0000000000001] as [CGFloat] { foot.moves(to: place); XCTAssertEqual(foot.bitPattern, CGFloat(874).bitPattern) }
        // A third of a point is one pixel: that is a move, there and back.
        foot.moves(to: 874 - 1 / 3); XCTAssertEqual(foot, 874 - 1 / 3)
        foot.moves(to: 874); XCTAssertEqual(foot, 874)
    }
}
