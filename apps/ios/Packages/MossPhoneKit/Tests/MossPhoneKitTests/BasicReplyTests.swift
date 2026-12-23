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

    /// The options stand one under the other, all as wide as the widest; where there is no room a long one keeps the height its lines need.
    @MainActor func testTheOptionsAreOneColumnOfOneWidth() {
        func size<V: View>(_ view: V, _ width: CGFloat) -> CGSize {
            UIHostingController(rootView: view.environment(\.dynamicTypeSize, .large)).sizeThatFits(in: CGSize(width: width, height: 2000))
        }
        func option(_ words: String) -> some View {
            Button {} label: { Text(verbatim: words).fixedSize(horizontal: false, vertical: true) }.buttonStyle(ChoiceStyle())
        }
        let short = "Before lunch", long = "Vegetable curry with rice, and enough left for lunch"
        XCTAssertGreaterThanOrEqual(size(option(short), 260).height, 44)
        let both = size(OneWidth { option("Soup"); option(short) }, 1000)
        XCTAssertEqual(both.width, size(OneWidth { option(short) }, 1000).width, accuracy: 0.5)
        XCTAssertEqual(both.height, 2 * size(OneWidth { option(short) }, 1000).height + 6, accuracy: 0.5)
        let narrow = size(OneWidth { option(long) }, 260)
        XCTAssertLessThanOrEqual(narrow.width, 260)
        XCTAssertGreaterThan(narrow.height, 60)
        XCTAssertEqual(size(OneWidth { option(short); option(long) }, 260).height, narrow.height + size(option(short), 260).height + 6, accuracy: 1)
    }

    /// The words hold 4.5 to 1 on every ground they stand on: an option that waits, one under the finger, the one that was taken and
    /// one that can't be pressed now. An option is told from the bubble's ground, and a taken one from the others.
    @MainActor func testAnOptionsWordsAreReadOnItsGround() {
        for dark in [false, true] {
            let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            func grey(_ color: UIColor) -> CGFloat { var w: CGFloat = 0, a: CGFloat = 0; color.resolvedColor(with: traits).getWhite(&w, alpha: &a); return w }
            func light(_ v: CGFloat) -> CGFloat { (v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)) + 0.05 }
            func ratio(_ a: CGFloat, _ b: CGFloat) -> CGFloat { max(light(a), light(b)) / min(light(a), light(b)) }
            let bubble = grey(UIColor(Theme.botBubble)), ink = grey(.label)
            func over(_ ground: CGFloat, _ part: Double) -> CGFloat { ground + (ink - ground) * part }
            let option = over(bubble, ChoiceStyle.fill), taken = over(bubble, ChoiceStyle.taken)
            XCTAssertGreaterThanOrEqual(ratio(ink, taken), 4.5, "dark \(dark)")
            XCTAssertGreaterThanOrEqual(ratio(ink, option), 4.5, "dark \(dark)")
            XCTAssertGreaterThanOrEqual(ratio(over(option, ChoiceStyle.waits), option), 4.5, "dark \(dark)")
            XCTAssertGreaterThan(abs(option - bubble), 0.05, "dark \(dark)")
            XCTAssertGreaterThan(abs(taken - option), 0.05, "dark \(dark)")
        }
    }
}
