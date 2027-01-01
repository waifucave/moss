import MossPhoneCore
import MossEngineClient
import MossPhoneKit
import XCTest
@testable import MossEngineCore

/// What a message of a bot's conversation is besides its words (`SessionItem.note`), as the conversation has it.
final class MessageNoteMappingTests: XCTestCase {
    func testAnUnfinishedProjectSaveKeepsItsFileNameInTheConversation() {
        let words = "/work/Studio/.moss/settings.local.json could not be finished."
        guard case .message(let row) = item(8, .note(label: nil, text: words, approval: nil, told: nil)) else { return XCTFail() }
        XCTAssertEqual(row.role, .note)
        XCTAssertFalse(row.forBot)
        XCTAssertEqual(row.text, words)
    }

    func testOnlyAHistoryFailureOffersShortening() {
        for shorten in [true, false] {
            guard case .message(let m) = item(1, .turnError(text: "Chat", shorten: shorten, details: "Network", code: shorten ? "context_overflow" : "network")) else { return XCTFail() }
            XCTAssertTrue(m.error)
            XCTAssertEqual(m.failureCode, shorten ? "context_overflow" : "network")
            XCTAssertEqual(m.failureDetails, "Network")
            XCTAssertEqual(m.shortenChat, shorten)
            XCTAssertEqual(m.role, .note)
        }
    }
    func testStopIsForCodingSessionsOnly() {
        guard case .turnAborted(let m) = item(2, .turnEnded(reason: "aborted")) else { return XCTFail() }
        XCTAssertEqual(m.text, "Interrupted")
        XCTAssertTrue(m.forBot)
        XCTAssertFalse(m.error)
        guard case .turnFailed(let failure) = item(3, .turnEnded(reason: "error")) else { return XCTFail("Missing failed turn") }
        XCTAssertEqual(failure.id, "b#3")
        XCTAssertTrue(failure.failedTurn)
        XCTAssertFalse(failure.forBot)
        XCTAssertEqual(item(4, .turnEnded(reason: "end_turn")), .turnEnded)
    }
    private func item(_ seq: UInt64, _ kind: ItemKind, _ note: MessageNote? = nil) -> LinkItem {
        Records.item(MossPhoneCore.SessionItem(id: "b#\(seq)", session: "b", seq: seq, at: 1_000, late: false, kind: kind, note: note))
    }
    private let to = ReplyNote(message: "m3-aaaaa", thread: "m1-aaaaa", said: ReplySaid(byPerson: true, text: "at what time?", files: [], takenBack: false),
                               on: .init(piece: "1", words: "At nine?"))
    private var link: ReplyLink { ReplyLink(id: "b#3", thread: "b#1", said: .init(mine: true, text: "at what time?"), on: .init(piece: "1", words: "At nine?")) }

    func testWhatAMessageAnswersItsReactionsAndThatItWasCorrected() throws {
        let note = MessageNote(message: "m5-aaaaa", replyTo: to, person: [ReactionMark(piece: "1", emoji: "👍")], bot: "✅", edited: 9, withMessage: false)
        guard case .message(let m) = item(5, .assistant(text: "At nine.", files: [], page: nil), note) else { return XCTFail() }
        XCTAssertEqual([m.message, m.replyTo, m.thread, m.reaction], ["m5-aaaaa", "b#3", "b#1", "✅"])
        XCTAssertEqual(m.replied, link.said)
        XCTAssertEqual(m.reactions, ["1": "👍"])
        XCTAssertTrue(m.edited)
        // An older MOSS says none of it.
        guard case .message(let plain) = item(5, .assistant(text: "At nine.", files: [], page: nil)) else { return XCTFail() }
        XCTAssertEqual(plain, ChatMessage(id: "b#5", role: .agent, text: "At nine.", at: 1_000))
        // The connector's page it was sent with.
        guard case .message(let walks) = item(6, .assistant(text: "35 km.", files: [], page: MossPhoneCore.SentPage(call: "call-1", from: "walks"))) else { return XCTFail() }
        XCTAssertEqual(walks.page, MossPhoneKit.SentPage(call: "call-1", from: "walks"))
    }

    /// What a page's button says goes to the bot as its connector's words.
    func testAPluginsWordsAreForTheBot() throws {
        guard case .message(let m) = item(8, .fromPlugin(text: "the person pressed Walk")) else { return XCTFail() }
        XCTAssertEqual(m.role, .note)
        XCTAssertEqual(m.text, "the person pressed Walk")
        XCTAssertTrue(m.forBot, "its chat doesn't show them")
        guard case .message(let failed) = item(9, .turnError(text: "No model answered.", shorten: false, details: nil, code: nil)) else { return XCTFail() }
        XCTAssertFalse(failed.forBot, "why a turn failed is for the person")
    }

    func testAConnectorPageCanStandAloneInAnAnswer() {
        let page = MossPhoneCore.SentPage(call: "walk", from: "Walks")
        guard case .message(let m) = item(6, .assistant(text: "", files: [], page: page)) else { return XCTFail("Missing page") }
        XCTAssertEqual(m.page, MossPhoneKit.SentPage(call: "walk", from: "Walks"))
    }

    func testWhatABotCantSayItselfIsAWarning() throws {
        let kinds: [(MossPhoneCore.WarningKind, ChatMessage.Warning)] = [(.waitingForInternet, .internet), (.localModel, .localModel), (.waitingForAllowance, .allowance), (.plan, .plan), (.modelEnded, .modelEnded)]
        for (kind, warning) in kinds {
            guard case .message(let m) = item(6, .warning(warning: kind, text: "Said.", told: nil)) else { return XCTFail() }
            XCTAssertEqual([m.role == .note, m.warning == warning, m.forBot], [true, true, false])
        }
        for (label, bots) in [("Plugin stopped", true), ("Earlier on Studio", true), ("Forecast", false)] {
            guard case .message(let m) = item(7, .note(label: label, text: "Said.", approval: nil, told: nil)) else { return XCTFail() }
            XCTAssertEqual(m.forBot, bots, label)
        }
    }

    func testBubblesReactionsAndAMessageTakenBack() throws {
        XCTAssertEqual(item(6, .replyBubble(text: "At nine.", first: true, replyTo: to)), .replyBubble("At nine.", first: true, answers: link))
        XCTAssertEqual(item(7, .messageReaction(message: "m5-aaaaa", of: 5, byPerson: true, piece: "f1", emoji: nil)), .reacted(of: 5, mine: true, piece: "f1", emoji: nil))
        let note = MessageNote(message: "m5-aaaaa", replyTo: nil, person: [], bot: nil, edited: nil, withMessage: false)
        guard case .message(let gone) = item(5, .messageGone(byPerson: false), note) else { return XCTFail() }
        XCTAssertTrue(gone.takenBack)
        XCTAssertEqual([gone.message, gone.text], ["m5-aaaaa", ""])
    }
}
