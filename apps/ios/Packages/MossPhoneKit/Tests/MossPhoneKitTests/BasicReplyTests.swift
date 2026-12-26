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

    /// What a bot has at work beside its chat: its agents, and the tasks its copies are at until they end. A routine's run is none of them.
    func testABotsTasksStandBesideItsAgents() {
        func row(_ kind: String, _ status: SessionStatus, backend: String? = nil) -> SessionRow {
            SessionRow(id: "x", kind: kind, bot: "alpha", computer: "Studio", title: "Compare", status: status, startedAt: 0, updatedAt: 0, backend: backend)
        }
        let task = row("side-thread", .prompting, backend: "fork"), waits = row("side-thread", .idle, backend: "fork"), over = row("side-thread", .stopped, backend: "fork")
        XCTAssertEqual([task, waits, over, row("agent", .idle, backend: "codex"), row("side-thread", .prompting)].map(\.isBotsWork), [true, true, false, true, false])
        XCTAssertEqual([task, waits, over].map(\.word), ["Running", "Waiting", "Ended"])
        XCTAssertEqual([task, row("agent", .idle, backend: "codex")].map(\.isTask), [true, false])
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

    /// What a reply to one bubble names it by: its words, a table and a map with what they are first.
    func testABubbleNamesItselfInAReply() {
        let map = "```moss-bot\n{\"type\":\"map\",\"items\":[{\"title\":\"Mercato Centrale\",\"lat\":43.7,\"lon\":11.2},{\"title\":\"Borough Market\",\"lat\":51.5,\"lon\":-0.1}]}\n```"
        XCTAssertEqual(Markdown.pieces(Markdown.blocks("Which **train**?\n\n| Leaves | Price |\n|---|---|\n| 8:05 | 24 |\n\n" + map)).map(\.inReply),
                       ["Which train?", "Table: Leaves, Price\n8:05, 24", "Map: Mercato Centrale, Borough Market"])
    }

    /// A blank line begins a bubble; a single line break stays one inside it, a break Markdown makes itself (two spaces) isn't doubled, and code keeps its own.
    func testASingleLineBreakStaysInsideTheBubble() {
        func said(_ text: String) -> [String] { Markdown.pieces(Markdown.blocks(text)).map(\.said) }
        XCTAssertEqual(said("Name: **Luna**\nPlace: Porto  \nDay: Friday\n\nShall I book it?"), ["Name: Luna\nPlace: Porto\nDay: Friday", "Shall I book it?"])
        XCTAssertEqual(said("- Soup\n  with bread\n- Rice"), ["\u{2022} Soup\nwith bread\n\u{2022} Rice"])
        XCTAssertEqual(said("One line."), ["One line."])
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

    // (Until the design of 24 December 2026 these two held the reply's own choices, which are words now: what can be picked is a question's option.)
    /// A question's option: a short one is 38 high, and with the gap to the next, which is its too, a finger; a long one takes the lines it needs.
    @MainActor func testALongOptionTakesMoreLines() {
        func size<V: View>(_ view: V, _ width: CGFloat) -> CGSize {
            UIHostingController(rootView: view.environment(\.dynamicTypeSize, .large)).sizeThatFits(in: CGSize(width: width, height: 2000))
        }
        func option(_ words: String) -> some View {
            Button {} label: { Text(verbatim: words).fixedSize(horizontal: false, vertical: true) }.buttonStyle(OptionStyle(chosen: false, left: false, key: nil))
        }
        let short = "Before lunch", long = "Vegetable curry with rice, and enough left for lunch"
        XCTAssertGreaterThanOrEqual(size(option(short), 260).height + OptionStyle.gap, 44)
        let narrow = size(option(long), 200)
        XCTAssertLessThanOrEqual(narrow.width, 200)
        XCTAssertGreaterThan(narrow.height, 60)
    }

    /// The words hold 4.5 to 1 on every ground they stand on: an option that waits and one under the finger. An option is told from the bubble's ground, and a pressed one from the others.
    @MainActor func testAnOptionsWordsAreReadOnItsGround() {
        for dark in [false, true] {
            let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            func grey(_ color: UIColor) -> CGFloat { var w: CGFloat = 0, a: CGFloat = 0; color.resolvedColor(with: traits).getWhite(&w, alpha: &a); return w }
            func light(_ v: CGFloat) -> CGFloat { (v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)) + 0.05 }
            func ratio(_ a: CGFloat, _ b: CGFloat) -> CGFloat { max(light(a), light(b)) / min(light(a), light(b)) }
            let bubble = grey(UIColor(Theme.botBubble)), ink = grey(.label)
            func over(_ ground: CGFloat, _ part: Double) -> CGFloat { ground + (ink - ground) * part }
            let option = over(bubble, OptionStyle.fill(dark: dark)), pressed = over(bubble, OptionStyle.fill(dark: dark) + OptionStyle.press)
            XCTAssertGreaterThanOrEqual(ratio(ink, pressed), 4.5, "dark \(dark)")
            XCTAssertGreaterThanOrEqual(ratio(ink, option), 4.5, "dark \(dark)")
            XCTAssertGreaterThan(abs(option - bubble), 0.05, "dark \(dark)")
            XCTAssertGreaterThan(abs(pressed - option), 0.05, "dark \(dark)")
        }
    }
}
