import Foundation
import XCTest
@testable import MossPhoneKit

/// Every card the engine raises, and cards of things no build has heard of, held against this phone. The list is the engine's own
/// (`packages/core/test/approvals/engine-cards.json`, made and kept up to date by `card-drawing.test.ts` beside it), so a new kind of
/// card, field or shape is in it before it reaches a phone: each is drawn whole, each field under its heading with all it holds, and
/// each answer is a button that answers.
final class CardDrawingTests: XCTestCase {
    func testExactInputKeepsTypesAndSpelling() throws {
        for (one, other) in [
            (#"{"to":["a","b"]}"#, #"{"to":"a\nb"}"#),
            (#"{"to":null}"#, #"{"to":"None"}"#),
            (#"{"to":true}"#, #"{"to":"Yes"}"#),
            (#"{"old_string":"a"}"#, #"{"oldString":"a"}"#)
        ] {
            let code = SealedValue.code(one, language: "json")
            let json = try JSONSerialization.data(withJSONObject: ["id": "test", "kind": "tool", "fields": ["detail": ["type": "code", "language": "json", "code": one]], "options": [["id": "deny", "kind": "deny", "label": "Deny"]]])
            let card = try XCTUnwrap(Card.read(json: String(decoding: json, as: UTF8.self)))
            XCTAssertEqual(card.fields["detail"], code)
            XCTAssertNotEqual(card.shown("detail"), CardReadable.input(.code(other, language: "json")))
        }
    }

    func testARowPreviewNamesBothEndsAndCountsTheMiddle() {
        let preview = Sealed.rowPreview("abcd" + String(repeating: "日", count: 40) + "wxyz", limit: 8)
        XCTAssertTrue(preview.hasPrefix("abcd") && preview.hasSuffix("wxyz") && preview.contains("40"))
    }


    private struct Entry { let json: String; let drawn: [(name: String, label: String, value: SealedValue)] }
    private func entries(_ part: String) throws -> [Entry] {
        var repo = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { repo = repo.deletingLastPathComponent() }
        let file = try JSONSerialization.jsonObject(with: Data(contentsOf: repo.appendingPathComponent("packages/core/test/approvals/engine-cards.json"))) as! [String: Any]
        func json(_ x: Any) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: x, options: .fragmentsAllowed), as: UTF8.self) }
        return try (file[part] as! [[String: Any]]).map { e in
            Entry(json: try json(e["card"]!), drawn: try (e["drawn"] as! [[String: Any]]).map {
                ($0["name"] as! String, $0["label"] as! String, CardReadable.value(try XCTUnwrap(JSONValue(json: try json($0["value"]!)))))
            })
        }
    }

    @MainActor
    func testEveryCardIsDrawnWholeAndAnswered() async throws {
        let engine = try entries("engine"), invented = try entries("invented")
        XCTAssertGreaterThan(engine.count, 40); XCTAssertGreaterThan(invented.count, 6)
        for e in engine + invented {
            let card = try XCTUnwrap(Card.read(json: e.json))
            XCTAssertNil(card.broken, card.id)
            XCTAssertEqual(card.drawnNames, e.drawn.map(\.name), "every part of \(card.id), in order")
            for d in e.drawn {
                XCTAssertEqual(card.shown(d.name), d.value, "\(card.id) \(d.name)")
                XCTAssertEqual(card.label(d.name), d.label, "\(card.id) \(d.name)")
            }
            // Each part is somewhere on the card: the heading, a line under it, a field, or behind "Show everything".
            let onCard = Set(card.lines + card.bodyFields + card.saidNames).union(card.title == card.heading ? ["title"] : [])
            XCTAssertTrue(onCard.isSuperset(of: card.drawnNames), "\(card.id): \(Set(card.drawnNames).subtracting(onCard))")
            XCTAssertFalse(card.heading.isEmpty)

            // Every answer answers, once what is cut was opened and read.
            let fake = FakeEngineClient(scenario: .quiet)
            for option in card.options {
                let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
                var again = card; again.id = "\(card.id)-\(option.id)"; again.expiresAt = Int64.max; again.session = nil; again.bot = "alpha"
                await fake.raise(again)
                await model.load()
                model.seenOnScreen(again)
                for f in again.cutFields {
                    model.open(f, of: again); model.readOnScreen(f, of: again)
                    if f == Card.childrenField { for c in again.children ?? [] { model.boxOnScreen(c.id, of: again) } }
                }
                XCTAssertTrue(model.mayAnswer(again, with: option), "\(again.id): \(model.waitReason(again) ?? "")")
                await model.answer(again, with: option)
                let sent = await fake.answered.last
                XCTAssertEqual(sent?.card, again.id); XCTAssertEqual(sent?.option, option.id)
            }
        }
    }
    @MainActor private func eventually(_ done: () -> Bool) async throws {
        for _ in 0..<200 where !done() { try await Task.sleep(for: .milliseconds(5)) }
    }

    /// The largest a sealed value may be (the protocol's own limits): shown in pieces, all of it, and never a reason not to answer.
    func testTheLongestTextIsShownWhole() throws {
        let code = (1...1_600).map { "line \($0) " + String(repeating: "x", count: 30) }.joined(separator: "\n")
        XCTAssertGreaterThan(code.count, 60_000)
        var card = SampleData.startAgentCard
        card.fields["detail"] = .code(code, language: "text")
        XCTAssertTrue(card.drawnWhole)
        XCTAssertEqual(card.cutFields, ["detail"])
        XCTAssertEqual(CardView.pieces(code).joined(separator: "\n"), code, "nothing lost between the pieces")
        let unbroken = String(repeating: "y", count: 5_000)
        XCTAssertEqual(CardView.pieces(unbroken).joined(), unbroken)
    }

    func testStartingAnAgentInWords() {
        let card = SampleData.startAgentCard
        XCTAssertEqual(card.heading, "Alpha wants to start OpenCode on Beta")
        XCTAssertEqual(card.bodyFields, ["detail"], "what it is asked to do, and no table")
        XCTAssertEqual(card.always, "Always: Alpha may start OpenCode on Beta")
        // The same card from an engine that has no words for it: answered here all the same, its table one line.
        let old = SampleData.startAgentOldCard
        XCTAssertNil(old.broken)
        XCTAssertEqual(old.always, "Always: Alpha may start opencode on Beta")
        XCTAssertFalse(old.bodyFields.contains("rule"))
        XCTAssertTrue(old.bodyFields.contains("what"), "what it asks is on the card, though it came as code")
    }

    /// A start on a model with no plain name: which model of which provider, and the key, are the sentence's; the id's own field stays behind.
    func testStartingAnAgentOnAModelById() {
        let card = SampleData.startAgentModelCard
        XCTAssertEqual(card.heading, "Alpha wants to start a coding agent with nova-ember-2 of Acme, with a key of yours, on Beta")
        XCTAssertFalse(card.bodyFields.contains("command"))
        XCTAssertEqual(card.fields["command"], .code("acme/nova-ember-2", language: nil))
        XCTAssertEqual(card.always, "Always: Alpha may start moss-code on Beta")
    }

    /// The phone's own line for a card without the engine's words says what the engine's says, or there is none and the table is shown.
    func testThePhonesOwnAlwaysLineIsTheEngines() throws {
        var composed = 0, tables = 0
        for e in try entries("engine") {
            var card = try XCTUnwrap(Card.read(json: e.json))
            guard let engines = card.say?.always, case .rows(let rule)? = card.fields["rule"] else { continue }
            card.say = nil
            let target = try XCTUnwrap(rule.first { $0.label == "target" }).value
            if let own = card.always {
                composed += 1
                // (The engine shortens a path and knows an agent's proper name.)
                let file = rule.contains { $0.label == "kind" && $0.value == "file" }
                XCTAssertEqual(file ? own.replacingOccurrences(of: target, with: "").lowercased() : own.lowercased(),
                               file ? engines.replacingOccurrences(of: #"…\S+"#, with: "", options: .regularExpression).lowercased() : engines.lowercased())
            } else { tables += 1; XCTAssertTrue(card.bodyFields.contains("rule"), engines) }
        }
        XCTAssertGreaterThan(composed, 3); XCTAssertGreaterThan(tables, 1)
    }

    @MainActor
    func testABrokenCardSaysWhatIsWrongAndCanBePutAway() async throws {
        let noAnswers = try XCTUnwrap(Card.read(json: #"{"id":"card_broken01","kind":"tool","bot":"alpha","fields":{"title":{"type":"text","text":"T"}},"options":[]}"#))
        XCTAssertEqual(noAnswers.broken, "It came without any answers.")
        let halfAnswer = try XCTUnwrap(Card.read(json: #"{"id":"card_broken02","kind":"tool","fields":{},"options":[{"kind":"approve","label":"Yes"},{"id":"deny","kind":"deny","label":"No"}]}"#))
        XCTAssertEqual(halfAnswer.broken, "One of its answers came without a name.")
        let model = CardsModel(client: FakeEngineClient(scenario: .quiet), app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        await model.apply(.cardRequested(halfAnswer))
        try await eventually { model.settling.isEmpty }
        model.seenOnScreen(halfAnswer)
        XCTAssertFalse(model.mayAnswer(halfAnswer)); XCTAssertTrue(model.mayAnswer(halfAnswer, with: halfAnswer.options[0]), "its no still goes to the engine")
        // One with no answers at all: "Not now" puts it away, and it stays away when the cards are read again.
        let fake = FakeEngineClient(scenario: .quiet)
        await fake.raise(noAnswers)
        let other = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await other.load()
        XCTAssertTrue(other.cards.contains(noAnswers))
        other.dismiss(noAnswers)
        await other.load()
        await other.apply(.cardRequested(noAnswers))
        XCTAssertFalse(other.cards.contains(noAnswers))
        XCTAssertNil(Card.read(json: "[1]")); XCTAssertNil(Card.read(json: "{}"))
    }

    func testTheCardForRemovingAnEnvironmentThatIsOffSaysWhatHappensInItsOwnLine() {
        let card = SampleData.awayCard
        XCTAssertEqual(card.heading, "Revoke this device?")
        XCTAssertEqual(card.lines, ["what"])
        XCTAssertEqual(card.what?.hasPrefix("It is off now: it loses access at once"), true)
        XCTAssertEqual(card.bodyFields, ["detail"])
    }
}
