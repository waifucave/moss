import XCTest
@testable import MossPhoneKit

/// A reply as Markdown: each block kind, the inline styles, links, a code fence (also cut off mid-stream), and no HTML.
final class MarkdownTests: XCTestCase {
    private func text(_ b: MarkdownBlock) -> String { String(b.text.characters) }

    func testEachBlockKind() {
        let src = """
        # Title

        Plain words.

        - one
        - two

        1. first
        2. second

        > quoted

        ```swift
        let x = 1
        let y = 2
        ```
        """
        let blocks = Markdown.blocks(src)
        XCTAssertEqual(blocks.map(text), ["Title", "Plain words.", "one", "two", "first", "second", "quoted", "let x = 1\nlet y = 2"])
        XCTAssertEqual(blocks[0].style, .heading(1))
        XCTAssertEqual(blocks[1].style, .paragraph)
        XCTAssertEqual(blocks[2].marker, "\u{2022}"); XCTAssertEqual(blocks[2].listDepth, 1)
        XCTAssertEqual(blocks[3].marker, "\u{2022}")
        XCTAssertEqual(blocks[4].marker, "1."); XCTAssertEqual(blocks[5].marker, "2.")
        XCTAssertEqual(blocks[6].quoteDepth, 1); XCTAssertNil(blocks[6].marker)
        XCTAssertEqual(blocks[7].style, .code(language: "swift"))
        XCTAssertEqual(blocks.map(\.id), Array(blocks.indices))
    }

    func testHeadingLevels() {
        let blocks = Markdown.blocks("## Two\n\n### Three")
        XCTAssertEqual(blocks.map(\.style), [.heading(2), .heading(3)])
    }

    func testInlineStylesAndLinks() throws {
        let blocks = Markdown.blocks("Some **bold**, *italic*, `code` and [a link](https://example.com/x).")
        XCTAssertEqual(blocks.count, 1)
        let runs = Array(blocks[0].text.runs)
        func run(_ word: String) -> AttributedString.Runs.Run? { runs.first { String(blocks[0].text[$0.range].characters) == word } }
        XCTAssertTrue(run("bold")?.inlinePresentationIntent?.contains(.stronglyEmphasized) ?? false)
        XCTAssertTrue(run("italic")?.inlinePresentationIntent?.contains(.emphasized) ?? false)
        XCTAssertTrue(run("code")?.inlinePresentationIntent?.contains(.code) ?? false)
        XCTAssertEqual(run("a link")?.link, URL(string: "https://example.com/x"))
    }

    func testABareAddressIsLinkedAndOtherSchemesAreNot() {
        let blocks = Markdown.blocks("See https://example.com/notes and [odd](javascript:alert(1)) there.")
        let links = blocks[0].text.runs.compactMap(\.link)
        XCTAssertEqual(links, [URL(string: "https://example.com/notes")])
    }

    func testACodeFenceKeepsItsWordsAndAnyLanguageIsOnlyAName() {
        let blocks = Markdown.blocks("```openui\nroot = Stack([])\n**not bold**\n```")
        XCTAssertEqual(blocks.count, 1)
        XCTAssertEqual(blocks[0].style, .code(language: "openui"))
        XCTAssertEqual(text(blocks[0]), "root = Stack([])\n**not bold**")
        XCTAssertTrue(blocks[0].text.runs.allSatisfy { $0.link == nil })
    }

    func testAnUnterminatedFenceMidStreamIsCodeToTheEnd() {
        let blocks = Markdown.blocks("Here it is:\n\n```python\nprint(1)\nprint(")
        XCTAssertEqual(blocks.map(\.style), [.paragraph, .code(language: "python")])
        XCTAssertEqual(text(blocks[1]), "print(1)\nprint(")
    }

    func testNoHTMLIsInterpreted() {
        let blocks = Markdown.blocks("<b>raw</b> and <i>html</i> <script>x()</script>")
        for b in blocks {
            for r in b.text.runs {
                XCTAssertFalse(r.inlinePresentationIntent?.contains(.stronglyEmphasized) ?? false)
                XCTAssertFalse(r.inlinePresentationIntent?.contains(.emphasized) ?? false)
            }
        }
    }

    func testAnEmptyReplyHasNoBlocks() {
        XCTAssertTrue(Markdown.blocks("").isEmpty)
    }
}

final class AgentReportTests: XCTestCase {
    func testAnEmptyReportIsAFinishedLineNotNothing() {
        let m = AgentReport.message(id: "s#9", text: "", at: 5)
        XCTAssertEqual(m.role, .note)
        XCTAssertEqual(m.text, "Agent finished")
        XCTAssertEqual(m.id, "s#9")
    }
    func testAReportWithWordsKeepsThem() {
        XCTAssertEqual(AgentReport.message(id: "s#9", text: "Fixed the bug.", at: 5).text, "Fixed the bug.")
    }
}
