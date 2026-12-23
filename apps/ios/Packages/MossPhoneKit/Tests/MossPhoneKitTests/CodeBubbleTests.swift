import SwiftUI
import XCTest
@testable import MossPhoneKit

/// A block of code in a bot's answer (`CodeBubble`), the height of the session blocks, and a heading in a bubble.
final class CodeBubbleTests: XCTestCase {
    private struct Cases: Decodable {
        struct Code: Decodable { let language: String, name: String, code: String, pieces: [[String]] }
        let code: [Code]
    }

    func testCodeWearsTheColoursItHasOnTheDesktop() throws {
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: repoRoot().appendingPathComponent("plugins/moss/plugins/conversation/bubble-cases.json"))).code
        XCTAssertGreaterThan(cases.count, 5)
        for c in cases {
            let pieces = CodeColours.pieces(c.code, c.language) ?? []
            XCTAssertEqual(pieces.map { [$0.kind.rawValue, (c.code as NSString).substring(with: $0.range)] }, c.pieces, c.language)
            XCTAssertEqual(CodeColours.name(c.language), c.name)
            XCTAssertEqual(String(CodeColours.coloured(c.code, c.language).characters), c.code, "the code itself is never changed")
        }
        XCTAssertEqual(CodeColours.name(nil), "Code")
        XCTAssertNil(CodeColours.pieces(String(repeating: "1", count: CodeColours.most + 1), "ts"), "a very long block stays plain")
    }

    func testEveryColourIsReadOnTheBubblesGround() {
        for dark in [false, true] {
            let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            func light(_ color: UIColor) -> CGFloat {
                var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
                color.resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a)
                let l = [r, g, b].map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
                return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] + 0.05
            }
            let ground = light(UIColor(Theme.botBubble))
            for kind in CodeColours.Kind.allCases {
                let ink = light(CodeColours.colour(kind))
                XCTAssertGreaterThanOrEqual(max(ink, ground) / min(ink, ground), 4.5, "\(kind) dark \(dark)")
            }
        }
    }

    /// Code is a piece that is nothing but the code; a component that can't be read and an interactive block aren't it.
    func testCodeIsAPieceOfItsOwn() {
        func alone(_ text: String) -> [Bool] { Markdown.pieces(Markdown.blocks(text)).map { if case .words(let blocks) = $0 { return Markdown.codeAlone(blocks) != nil }; return false } }
        XCTAssertEqual(alone("Run:\n\n```sh\nls\n```\n\nDone."), [false, true, false])
        XCTAssertEqual(alone("1. Get it:\n\n   ```sh\n   ls\n   ```\n\n2. Look."), [false, true, false])
        XCTAssertEqual(alone("Pick:\n\n```moss-bot\n{}\n```"), [false])
        XCTAssertEqual(alone("Look:\n\n```openui-lang\nroot = Card([])\n```"), [false])
    }

    @MainActor private func size<V: View>(_ view: V, _ type: DynamicTypeSize = .large) -> CGSize {
        UIHostingController(rootView: view.environment(\.dynamicTypeSize, type).environment(\.pageBounds, CGRect(x: 0, y: 60, width: 393, height: 700)).environment(\.replyStyle, .bubbles))
            .sizeThatFits(in: CGSize(width: 345, height: 20_000))
    }

    /// Long lines never widen the conversation, and every line of the code stands on its own.
    @MainActor func testCodeTakesTheColumnAndItsLinesRunOn() {
        let short = size(CodeBubble(code: "ls", language: "sh")), long = size(CodeBubble(code: "ls " + String(repeating: "long ", count: 80), language: "sh"))
        XCTAssertEqual(short.width, 345, accuracy: 0.5)
        XCTAssertEqual(long.width, 345, accuracy: 0.5)
        XCTAssertEqual(short.height, long.height, accuracy: 0.5)
        XCTAssertGreaterThan(size(CodeBubble(code: "a\nb\nc", language: nil)).height, short.height + 25)
    }

    /// Whatever its name and its state say, and before anything is known, a block is as high as every other.
    @MainActor func testEverySessionBlockIsAsHighAsTheNext() async throws {
        let known = SessionsListModel(client: FakeEngineClient(scenario: .quiet))
        func block(_ id: String, _ title: String, _ type: DynamicTypeSize) -> CGFloat {
            size(SessionBlocks(sessions: [.init(title: title, id: id)], open: nil).environment(\.linkedSessions, known), type).height
        }
        let long = "A session with a name that goes on for much longer than any block could ever be wide"
        let before = block("c1", "Short", .large)
        await known.load()
        for type in [DynamicTypeSize.large, .xxxLarge, .accessibility1, .accessibility5] {
            let first = block("c1", "", type)
            for (id, title) in [("c2", ""), ("c3", ""), ("c4", ""), ("gone", "Short"), ("gone", long)] { XCTAssertEqual(block(id, title, type), first, accuracy: 0.5, "\(id) \(title) \(type)") }
            if type == .large { XCTAssertEqual(before, first, accuracy: 0.5, "it doesn't grow when its state comes") }
        }
        let one = block("c1", "", .large)
        let three = size(SessionBlocks(sessions: [.init(title: "", id: "c1"), .init(title: "", id: "c2"), .init(title: long, id: "gone")], open: nil).environment(\.linkedSessions, known)).height
        XCTAssertEqual(three, 3 * one + 2 * ChatRhythm.sameSpeaker, accuracy: 1)
    }

    /// In a bubble a heading is as large as the words, whatever its level.
    @MainActor func testAHeadingInABubbleIsAsLargeAsTheWords() {
        func height(_ text: String) -> CGFloat { size(MarkdownText(text)).height }
        for marks in ["#", "##", "###", "####"] { XCTAssertEqual(height(marks + " Extra usage"), height("Extra usage"), accuracy: 0.5, marks) }
    }
}
