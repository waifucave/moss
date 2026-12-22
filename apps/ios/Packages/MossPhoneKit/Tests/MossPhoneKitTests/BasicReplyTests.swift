import SwiftUI
import XCTest
@testable import MossPhoneKit

final class BasicReplyTests: XCTestCase {
    func testAllFiveSamplesAreBotBlocks() throws {
        for kind in ["choices", "links", "photos", "map", "session"] {
            let text = try XCTUnwrap(BasicReplySamples.messages("basic-" + kind)?.last?.text)
            guard case .visual(let data, _) = Markdown.segments(Markdown.blocks(text)).first else {
                return XCTFail("Missing bot part: \(kind)")
            }
            XCTAssertNotNil(BasicPart.parse(data))
        }
        XCTAssertNil(BasicPart.parse(#"{"type":"chart","items":[1]}"#))
        XCTAssertNil(BasicPart.parse(#"{"type":"photos","items":[{"file":0}]}"#))
    }
    @MainActor func testSessionMustExistOnThisEnvironment() async {
        let client = FakeEngineClient(scenario: .quiet)
        let model = ConversationModel(source: .bot(SampleData.bots[0]), client: client)
        let found = await model.linkedConversation("c2")
        let missing = await model.linkedConversation("no-such-session")
        XCTAssertEqual(found?.kind, .codingSession)
        XCTAssertNil(missing)
    }

    /// The pieces as they stand: a bubble's words, or a component's kind in brackets.
    private func pieces(_ text: String) -> [String] {
        Markdown.pieces(Markdown.blocks(text)).map {
            switch $0 {
            case .words(let blocks): return Markdown.plainText(blocks).replacingOccurrences(of: "\n", with: " ")
            case .part(.choices): return "[choices]"
            case .part(.links): return "[links]"
            case .part(.map): return "[map]"
            case .part(.photos): return "[photos]"
            case .part(.session): return "[session]"
            }
        }
    }

    func testABotsWordsStandInBubblesAndItsComponentsBetweenThem() {
        let picks = "```moss-bot\n{\"type\":\"choices\",\"items\":[\"Dinner idea\",\"Meal plan\"]}\n```"
        let links = "```moss-bot\n{\"type\":\"links\",\"items\":[{\"title\":\"Recipes\",\"url\":\"https://example.org/\"}]}\n```"
        XCTAssertEqual(pieces("I can help with recipes.\n\nWhat are you in the mood for?\n\n" + picks),
                       ["I can help with recipes.", "What are you in the mood for?", "[choices]"])
        XCTAssertEqual(pieces("Here are the forms.\n\n**1. Choices.** Tap one.\n\n" + picks + "\n\n**2. Links.** Tap to open.\n\n" + links + "\n\nThat's all.\n\nAsk for more."),
                       ["Here are the forms.", "1. Choices. Tap one.", "[choices]", "2. Links. Tap to open.", "[links]", "That's all.", "Ask for more."])
        XCTAssertEqual(pieces(picks + "\n\n" + links), ["[choices]", "[links]"], "no empty bubble")
        XCTAssertEqual(pieces("Two ideas:\n\n- Soup\n- Rice\n\n" + picks).count, 2, "a list stays whole with its text")
        XCTAssertEqual(pieces("One.\n\nTwo."), ["One.", "Two."], "each paragraph a bubble")
        XCTAssertEqual(pieces("Pick one.\n\n```moss-bot\n{\"type\":\"choices\",\"items\":[]}\n```").count, 1, "a malformed block is words in the bubble")
    }

    /// The table every surface keeps (bubble-cases.json): the same bubbles the engine lets go one by one.
    func testAnAnswersBubblesAreTheOnesTheEngineLetsGo() throws {
        struct Table: Decodable { struct Case: Decodable { let name: String; let parts: [String]; let bubbles: [String] }; let cases: [Case] }
        let table = try JSONDecoder().decode(Table.self, from: Data(contentsOf: repoRoot().appendingPathComponent("plugins/moss/plugins/conversation/bubble-cases.json")))
        XCTAssertGreaterThan(table.cases.count, 10)
        // Its letters and figures, without a list's marks.
        func letters(_ s: String) -> String { String(s.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.map(Character.init)) }
        for c in table.cases {
            let drawn = Markdown.pieces(Markdown.blocks(c.parts.joined(separator: "\n\n"))).map { piece -> String in
                guard case .words(let blocks) = piece else { return "choices" }
                return letters(blocks.map { String($0.text.characters) }.joined())
            }
            XCTAssertEqual(drawn, c.bubbles.map(letters), c.name)
        }
    }

    /// A choice is the size of the person's own bubble with the same words: one line, and two.
    @MainActor func testAChoiceIsTheSizeOfThePersonsBubble() {
        func size<V: View>(_ view: V) -> CGSize {
            UIHostingController(rootView: view.environment(\.dynamicTypeSize, .large)).sizeThatFits(in: CGSize(width: 260, height: 2000))
        }
        for words in ["Before lunch", "Vegetable curry with rice, and enough left for lunch"] {
            let bubble = size(Text(verbatim: words).padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical))
            let choice = size(Button {} label: { Text(verbatim: words) }.buttonStyle(ChoiceStyle(accent: "coral")))
            XCTAssertEqual(choice.height, bubble.height, accuracy: 0.5, words)
            XCTAssertEqual(choice.width, bubble.width, accuracy: 0.5, words)
            XCTAssertGreaterThanOrEqual(choice.height, 44, words)
        }
    }

    /// Among the other choices a long one keeps the height its two lines need.
    @MainActor func testALongChoiceKeepsItsHeightInTheRow() {
        func height<V: View>(_ view: V) -> CGFloat { UIHostingController(rootView: view.environment(\.dynamicTypeSize, .large)).sizeThatFits(in: CGSize(width: 260, height: 2000)).height }
        let choice = Button {} label: { Text(verbatim: "Vegetable curry with rice, and enough left for lunch").fixedSize(horizontal: false, vertical: true) }.buttonStyle(ChoiceStyle(accent: "coral"))
        XCTAssertGreaterThan(height(choice), 60)
        XCTAssertEqual(height(VisualFlow { choice }), height(choice), accuracy: 1)
    }

    /// The words of a choice hold 4.5 to 1 on the conversation's ground and its rim 3 to 1, in every colour a bot can wear.
    @MainActor func testAChoicesWordsAndRimAreReadOnTheConversation() {
        func light(_ color: Color, _ dark: Bool) -> CGFloat {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: dark ? .dark : .light)).getRed(&r, green: &g, blue: &b, alpha: &a)
            let l: [CGFloat] = [r, g, b].map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
            return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] + 0.05
        }
        for name in CardPalette.names + [CardPalette.neutral, "#FFEEAA", "#FACADE", "#777777", "#22765B", "#801190"] {
            for dark in [false, true] {
                let ground = light(Color(uiColor: .systemBackground), dark)
                func ratio(_ c: Color) -> CGFloat { let l = light(c, dark); return max(l, ground) / min(l, ground) }
                XCTAssertGreaterThanOrEqual(ratio(ChoiceStyle.words(name)), 4.5, "\(name) words, dark \(dark)")
                XCTAssertGreaterThanOrEqual(ratio(ChoiceStyle.rim(name)), 3, "\(name) rim, dark \(dark)")
            }
        }
    }
}
