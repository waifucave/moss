import XCTest
@testable import MossPhoneKit

/// A card in the engine's two lines (`CardSay`: `title`, `line`, `acts`, `words`): a short question over one sentence, what it is done to under them,
/// everything else behind Details.
final class CardSayTests: XCTestCase {
    private func card(_ say: String, command: String = "git push") throws -> Card {
        try XCTUnwrap(Card.read(json: """
        {"id":"c1","kind":"tool","computer":"Studio","bot":"luna","issuedAt":1,"expiresAt":null,"hash":"h",
         "fields":{"title":{"type":"text","text":"Run a command"},"what":{"type":"text","text":"Bash"},"command":{"type":"code","code":"\(command)"},
                   "computer":{"type":"text","text":"Studio"},"reason":{"type":"text","text":"The branch is ready."}},
         "options":[{"id":"allow","kind":"approve","label":"Allow"},{"id":"deny","kind":"deny","label":"Deny"}],
         "say":{"ask":"Luna wants to run a command on Studio","labels":{"reason":"Good to know"},"said":["computer","title","what"]\(say)}}
        """))
    }
    private let two = #","title":"Run a command?","line":"Luna wants to run this command on Studio.","acts":["command"],"words":"The sentence is Luna's own description.""#

    func testTheShortQuestionTheSentenceAndWhatItIsDoneTo() throws {
        let c = try card(two)
        XCTAssertEqual(c.heading, "Run a command?")
        XCTAssertEqual(c.say?.line, "Luna wants to run this command on Studio.")
        XCTAssertEqual(c.say?.words, "The sentence is Luna's own description.")
        XCTAssertEqual(c.acts, ["command"])
        XCTAssertEqual(c.lines, [], "the sentence stands for them")
        XCTAssertTrue(c.saysItself("command"))
        XCTAssertFalse(c.saysItself("reason"))
        XCTAssertEqual(Set(c.bodyFields), ["command", "reason"])
        XCTAssertEqual(Set(c.saidNames), ["computer", "title", "what"])
    }

    func testAnOlderEnginesCardIsDrawnFromItsSentence() throws {
        let c = try card("")
        XCTAssertEqual(c.heading, "Luna wants to run a command on Studio")
        XCTAssertNil(c.say?.line)
        XCTAssertEqual(c.acts, ["command"], "a card for a tool shows its command")
    }

    /// What stands open and was cut short waits to be opened before the card can be allowed, also when the sentence says it.
    func testWhatIsCutShortIsOpenedFirst() throws {
        let long = String(repeating: "word ", count: 2_000)
        XCTAssertEqual(try card(#","title":"Run a command?","line":"Luna wants to run this.","acts":["command"]"#, command: long).cutFields, ["command"])
        XCTAssertEqual(try card(two).cutFields, [])
    }

    /// A list from a newer engine may name a field this card doesn't carry.
    func testAFieldThatIsNotThereIsNoneOfThem() throws {
        XCTAssertEqual(try card(#","title":"Change a file?","line":"Luna wants to change this file.","acts":["paths","command"]"#).acts, ["command"])
    }
}
