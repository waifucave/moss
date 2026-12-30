import SwiftUI
import UniformTypeIdentifiers
import XCTest
@testable import MossPhoneKit

/// A table in a bot's answer (`BotTable`): how it is read, its columns, one that is still being written, what is copied and what is read
/// out; and the block that points to coding sessions.
final class BotTableTests: XCTestCase {
    private struct Cases: Decodable {
        struct Table: Decodable { let name: String, text: String, head: [String], rows: [[String]], align: [String] }
        struct Writing: Decodable { let text: String, words: String, head: [String]?, rows: [[String]] }
        let tables: [Table], writing: [Writing]
    }
    /// The table every surface keeps (bubble-cases.json).
    private func cases() throws -> Cases {
        try JSONDecoder().decode(Cases.self, from: Data(contentsOf: repoRoot().appendingPathComponent("plugins/moss/plugins/conversation/bubble-cases.json")))
    }
    /// A cell's words, without the host the phone notes beside a link.
    private func words(_ cell: AttributedString) -> String {
        cell.runs.filter { $0.swiftUI.font == nil }.map { String(cell[$0.range].characters) }.joined().trimmingCharacters(in: .whitespacesAndNewlines)
    }
    /// The answer as it stands: the words of its bubbles, and its tables.
    private func drawn(_ text: String) -> (said: [String], tables: [BotTableWords]) {
        var said: [String] = [], tables: [BotTableWords] = []
        for piece in Markdown.pieces(Markdown.blocks(Markdown.wholeTable(text))) {
            guard case .words(let blocks) = piece else { continue }
            if let table = BotTableWords(blocks) { tables.append(table) } else { said.append(Markdown.plainText(blocks)) }
        }
        return (said, tables)
    }

    func testATableReadsAsOnTheDesktop() throws {
        let all = try cases().tables
        XCTAssertGreaterThan(all.count, 5)
        for c in all {
            let tables = drawn(c.text).tables
            XCTAssertEqual(tables.count, 1, c.name)
            guard let table = tables.first else { continue }
            XCTAssertEqual(table.head.map(words), c.head, c.name)
            XCTAssertEqual(table.rows.map { $0.map(words) }, c.rows, c.name)
            XCTAssertEqual(table.ends.map(\.rawValue), c.align, c.name)
        }
    }

    func testATableBeingWrittenShowsNoBars() throws {
        for c in try cases().writing {
            let (said, tables) = drawn(c.text)
            XCTAssertEqual(said.joined(separator: "\n"), c.words, c.text)
            XCTAssertEqual(tables.map { $0.head.map(words) }, c.head.map { [$0] } ?? [], c.text)
            XCTAssertEqual(tables.first?.rows.map { $0.map(words) } ?? [], c.rows, c.text)
        }
        let lead = "Three trains go there.\n\nAll of them are direct:\n\n"
        let whole = lead + "| Train | Leaves | Price |\n|:------|---:|---|\n| **Early** | 8:05 | €24 |\n| Late | 12:05 | €19 |"
        for n in lead.count...whole.count {
            let (said, tables) = drawn(String(whole.prefix(n)))
            XCTAssertEqual(said, ["Three trains go there.", "All of them are direct:"], "what stands above it stays: \(whole.prefix(n))")
            XCTAssertFalse(tables.contains { t in (t.head + t.rows.flatMap { $0 }).contains { words($0).contains("|") || words($0).contains("--") } }, String(whole.prefix(n)))
        }
        for text in ["Say `a | b`.", "| one line |\n\nand more", "```\n| a | b |", "a\n---", "x | y", ""] { XCTAssertEqual(Markdown.wholeTable(text), text) }
    }

    /// Keep the plain fallback while Code draws the structured cells for the same blocks.
    func testACodingSessionsTableHasItsColumnsAndItsPlainFallback() throws {
        let blocks = Markdown.blocks("The fares:\n\n| Train | Price |\n|---|---|\n| Early | 20 |")
        let table = try XCTUnwrap(BotTableWords(Array(blocks.dropFirst())))
        XCTAssertEqual(table.ends, [.start, .end])
        XCTAssertEqual(table.rows.map(table.said), ["Train: Early. Price: 20"])
        XCTAssertEqual(blocks.map(\.style), [.paragraph, .tableRow, .tableRow])
        XCTAssertEqual(blocks.map { String($0.text.characters) }, ["The fares:", "Train  |  Price", "Early  |  20"])
    }

    func testCodeKeepsTheLastCompleteRowUntilTheNextIsWritten() {
        let stable = "| Page | Before | Now |\n|---|---|---|\n| Orders | 2.4 s | 0.6 s |"
        let next = "| Checkout | 1.1 s | 1.0 s |"
        for n in 1..<next.count { XCTAssertEqual(Markdown.writingTable(stable + "\n" + String(next.prefix(n))), stable) }
        XCTAssertEqual(Markdown.writingTable(stable + "\n" + next), stable + "\n" + next)
        let code = "~~~\n" + stable + "\n| raw"
        XCTAssertEqual(Markdown.writingTable(code), code)
        XCTAssertEqual(Markdown.writingTable("Above\n|"), "Above")
        XCTAssertTrue(Markdown.blocks(Markdown.writingTable("| A | B |\n|---|:")).first?.row?.header == true)
    }

    @MainActor func testCodeTablesStayInTheReadingColumnAtBothTextSizes() throws {
        let wide = try table("seven")
        let small = size(CodeTable(words: wide))
        let large = size(CodeTable(words: wide), .accessibility5)
        XCTAssertLessThanOrEqual(small.width, 345.5)
        XCTAssertLessThanOrEqual(large.width, 345.5)
        XCTAssertGreaterThan(large.height, small.height)
    }

    @MainActor func testCodeAndBotTableFormulasUseTheSameHeightAndSpokenText() throws {
        let page = try XCTUnwrap(BasicReplySamples.codeAnswer("answer-formulas-grid")?.last)
        XCTAssertEqual(page.text, BasicReplySamples.messages("basic-formulas-grid")?.last?.text)
        let words = try XCTUnwrap(BotTableWords(Markdown.blocks(page.text)))
        XCTAssertEqual(words.spokenHeading, "Table: Cut, Share fraction: a over b, From 24")
        XCTAssertEqual(words.said(words.rows[0]), "Cut: Half. Share fraction: a over b: Use fraction: 1 over 2. From 24: 12")
        XCTAssertEqual(Markdown.copied(page.text)[UTType.utf8PlainText.identifier] as? String, page.text)
        for (cells, font) in [(words.head, UIFont.TextStyle.footnote), (words.rows[0], .subheadline)] {
            let offsets = BotTable.baselineOffsets(cells, letters: font, size: .large)
            let points = FormulaWords.points(font, .large)
            let rise = cells[1].formulasRise(letters: points)
            XCTAssertGreaterThan(rise, UIFont.systemFont(ofSize: points).ascender)
            XCTAssertEqual(offsets.count, cells.count)
            guard offsets.count == cells.count else { return }
            XCTAssertEqual(offsets[0] + UIFont.systemFont(ofSize: points).ascender, rise, accuracy: 0.1)
            XCTAssertEqual(offsets[1], 0)
            XCTAssertEqual(offsets[2], offsets[0])
        }
        let wide = try XCTUnwrap(BasicReplySamples.codeAnswer("answer-formulas-gridwide")?.last)
        let table = try XCTUnwrap(BotTableWords(Markdown.blocks(wide.text)))
        XCTAssertEqual(table.columns, 8)
        XCTAssertLessThanOrEqual(size(CodeTable(words: table)).width, 345.5)
        XCTAssertGreaterThan(size(CodeTable(words: words), .accessibility5).height, size(CodeTable(words: words)).height)
    }

    func testAnUnfinishedFractionDoesNotLeakItsSourceIntoTheTable() throws {
        let page = try XCTUnwrap(BasicReplySamples.codeAnswer("answer-formulas-gridwriting")?.last)
        XCTAssertTrue(page.coming)
        let words = try XCTUnwrap(BotTableWords(Markdown.blocks(Markdown.writingTable(page.text))))
        XCTAssertEqual(words.rows.count, 1)
        XCTAssertTrue(words.said(words.rows[0]).contains("Use fraction: 1 over 2"))
        XCTAssertTrue(page.text.hasSuffix("\\frac{1}{"))
        let head = try XCTUnwrap(BasicReplySamples.codeAnswer("answer-formulas-gridhead")?.last)
        let first = try XCTUnwrap(BotTableWords(Markdown.blocks(Markdown.writingTable(head.text))))
        XCTAssertTrue(first.rows.isEmpty)
        XCTAssertEqual(first.spokenHeading, words.spokenHeading)
    }

    func testColumnsAreAsWideAsWhatIsInThemAndGiveWayByTheirWords() {
        func widths(_ natural: [CGFloat], _ word: [CGFloat], _ numbers: [Bool], _ room: CGFloat) -> [CGFloat] { BotTableWords.widths(natural: natural, word: word, numbers: numbers, room: room, letter: 8) }
        XCTAssertEqual(widths([60, 40], [60, 40], [false, true], 300), [60, 40], "where there is room")
        let shared = widths([80, 600, 40], [80, 90, 40], [false, false, true], 320)
        XCTAssertEqual(shared.reduce(0, +), 320, accuracy: 0.5, "the room is used")
        XCTAssertEqual(shared[2], 40, "a number never wraps")
        XCTAssertTrue(shared[0] >= 80 && shared[1] >= 90, "whole words")
        let close = widths([85, 45, 60, 100], [70, 45, 60, 55], [false, true, true, false], 260)
        XCTAssertEqual(close.reduce(0, +), 260, accuracy: 0.5, "close to fitting, it fits")
        XCTAssertEqual(close[0], 85, "and what a row is about stays on its line")
        let wide = widths([200, 300, 300, 60], [90, 120, 180, 60], [false, false, false, true], 320)
        XCTAssertGreaterThan(wide.reduce(0, +), 320, "wider than the room")
        XCTAssertLessThanOrEqual(wide[0], 320 * 0.42 + 0.5, "the first column leaves the others most of it")
        XCTAssertTrue(wide[1] >= 120 && wide[2] >= 180 && wide[3] == 60)
        let beside = BotTableWords.widths(natural: [300, 900, 170, 60], word: [150, 200, 90, 60], numbers: [false, false, false, true], room: 260, letter: 8, view: 320, pad: 26)
        XCTAssertLessThanOrEqual(beside[0] + 26 + max(beside[1], beside[2]), 320.5, "a whole column of words is seen beside the first")
    }

    /// Its edge never falls between two columns where a little room more or less lets it cut one.
    func testAWideTableShowsThatThereIsMore() {
        let gaps: [CGFloat] = [10, 9, 11, 8, 12, 7, 13, 14, 15]
        XCTAssertEqual(BotTableWords.gap([100, 100, 100, 100], room: 330, edge: 16, gaps: gaps, seen: 34), 10, "it cuts one as it is")
        let widths: [CGFloat] = [103, 43, 45, 56, 57, 56, 50], gap = BotTableWords.gap(widths, room: 352, edge: 16, gaps: gaps, seen: 34)
        XCTAssertNotEqual(gap, 10)
        var x: CGFloat = 16, cut = false
        for w in widths { if x <= 352 - 34, x + w > 352 { cut = true }; x += w + 2 * gap }
        XCTAssertTrue(cut, "\(gap)")
    }

    @MainActor private func size<V: View>(_ view: V, _ type: DynamicTypeSize = .large) -> CGSize {
        UIHostingController(rootView: view.environment(\.dynamicTypeSize, type).environment(\.pageBounds, CGRect(x: 0, y: 60, width: 393, height: 700)))
            .sizeThatFits(in: CGSize(width: 345, height: 20_000))
    }
    private func table(_ page: String) throws -> BotTableWords {
        try XCTUnwrap(drawn(XCTUnwrap(BasicReplySamples.messages("basic-table-" + page)?.last?.text)).tables.first)
    }

    @MainActor func testASmallTableIsAsWideAsItIsAndAWideOneStaysInTheConversation() throws {
        XCTAssertLessThan(size(TableBubble(words: try table("two"))).width, 220)
        for page in ["seven", "words", "thirty"] { XCTAssertLessThanOrEqual(size(TableBubble(words: try table(page))).width, 345.5, page) }
        XCTAssertEqual(size(TableBubble(words: try table("seven"))).width, 345, accuracy: 0.5, "it takes the column and moves inside it")
    }

    /// A row of one line each: nothing measured too narrow wraps.
    @MainActor func testWhatFitsStandsOnOneLine() throws {
        let four = size(TableBubble(words: try table("four"))).height
        XCTAssertLessThan(four, 40 + 3 * 42, "three rows of one line")
    }

    @MainActor func testTheLargestTextSetsARowAsAListOfItsOwn() throws {
        let words = try table("four")
        let large = size(TableBubble(words: words), .accessibility5)
        XCTAssertLessThanOrEqual(large.width, 345.5)
        XCTAssertGreaterThan(large.height, size(TableBubble(words: words)).height * 4)
    }

    func testARowIsReadWithItsHeads() {
        let table = drawn("| Name | Note | Size |\n|---|---|---|\n| One | [the notes](https://example.org/n) |  |\n| Two | `run` | 4 GB |").tables[0]
        XCTAssertEqual(table.rows.map(table.said), ["Name: One. Note: the notes", "Name: Two. Note: run. Size: 4 GB"])
    }

    func testACopiedAnswerIsStillATable() throws {
        let text = "The **fares**:\n\n| Train | Price |\n|---|---|\n| A & B | [20](https://example.org/x) |\n\n- one\n- two"
        let copied = Markdown.copied(text)
        XCTAssertEqual(copied[UTType.utf8PlainText.identifier] as? String, text)
        XCTAssertEqual(String(decoding: try XCTUnwrap(copied[UTType.html.identifier] as? Data), as: UTF8.self),
                       "<p>The <strong>fares</strong>:</p><table><thead><tr><th>Train</th><th>Price</th></tr></thead><tbody><tr><td>A &amp; B</td><td><a href=\"https://example.org/x\">20</a></td></tr></tbody></table><ul><li>one</li><li>two</li></ul>")
        XCTAssertNil(Markdown.copied("Just **words**.")[UTType.html.identifier], "words are enough without one")
    }

    // MARK: Sessions

    private func ids(_ json: String) -> [String]? {
        guard case .session(let all) = BasicPart.parse(json) else { return nil }
        return all.map { $0.id + ":" + $0.title }
    }
    func testABlockPointsToOneSessionOrSeveral() {
        XCTAssertEqual(ids(#"{"type":"session","id":"c1","title":"Settings"}"#), ["c1:Settings"])
        XCTAssertEqual(ids(#"{"type":"session","id":"c1","title":"Settings","more":[{"id":"c2","title":"Site"},{"id":"c1","title":"Again"}]}"#), ["c1:Settings", "c2:Site"])
        XCTAssertEqual(ids(#"{"type":"session","items":[{"id":"c1","title":"Settings"},{"id":"c2","title":"Site"}]}"#), ["c1:Settings", "c2:Site"])
        for bad in [#"{"type":"session"}"#, #"{"type":"session","id":"a b","title":"x"}"#, #"{"type":"session","id":"c1","title":"x","more":"c2"}"#,
                    #"{"type":"session","id":"c1","title":"x","more":[{"id":"c2"}]}"#, #"{"type":"session","items":[]}"#] { XCTAssertNil(ids(bad), bad) }
    }

    @MainActor func testASessionSaysWhereItRunsAndWhatItDoesOrThatItIsGone() async throws {
        let model = ConversationModel(source: .bot(SampleData.bots[0]), client: FakeEngineClient(scenario: .quiet))
        let known = try XCTUnwrap(model.linkedSessions)
        XCTAssertNil(SessionBlock.line(nil, known: known, failed: false), "nothing before it is known")
        await known.load()
        for (id, word) in [("c1", "Running"), ("c2", "Needs you"), ("c3", "Waiting")] {
            let row = try XCTUnwrap(known.sessions.first { $0.id == id })
            XCTAssertEqual(SessionBlock.line(row, known: known, failed: false), row.computer + " · " + word)
        }
        var over = try XCTUnwrap(known.sessions.first { $0.id == "c3" })
        over.waiting = nil
        XCTAssertEqual(SessionBlock.line(over, known: known, failed: false), over.computer + " · Done")
        let row = try XCTUnwrap(known.sessions.first { $0.id == "c2" })
        XCTAssertEqual(SessionBlock.line(nil, known: known, failed: false), "Can’t be found.")
        XCTAssertEqual(SessionBlock.line(row, known: known, failed: true), "Couldn’t open it.")
        let away = SessionsListModel(client: FakeEngineClient(scenario: .unreachable))
        await away.load()
        XCTAssertEqual(SessionBlock.line(nil, known: away, failed: false), "Can’t be reached.")
        XCTAssertNil(ConversationModel(source: .session(row), client: FakeEngineClient(scenario: .quiet)).linkedSessions)
    }

    @MainActor func testARimIsSeenOnTheBubblesGrey() {
        for dark in [false, true] {
            let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
            func grey(_ color: UIColor) -> CGFloat { var w: CGFloat = 0, a: CGFloat = 0; color.resolvedColor(with: traits).getWhite(&w, alpha: &a); return w }
            let bubble = grey(UIColor(Theme.botBubble)), ink = grey(.label), page = grey(.systemBackground)
            let rim = bubble + (ink - bubble) * BubbleRim.strength
            XCTAssertEqual(grey(UIColor(BubbleRim.colour)), rim, accuracy: 0.01)
            XCTAssertTrue(abs(rim - bubble) > 0.08 && abs(rim - page) > 0.08, "dark \(dark)")
        }
    }

    /// The first column is drawn heavier, with figures of one width: a time in it stays in one line.
    @MainActor func testTheFirstColumnIsAsWideAsItsFigures() throws {
        let table = try XCTUnwrap(drawn("| Train | Price |\n|:--|--:|\n| 11:11 | 24 |").tables.first)
        let widths = TableMeasure.of(table, size: .large, room: 340, view: 340, pad: 12).widths
        let size = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: UITraitCollection(preferredContentSizeCategory: .large)).pointSize
        let figures = ("11:11" as NSString).size(withAttributes: [.font: UIFont.monospacedDigitSystemFont(ofSize: size, weight: .medium)]).width
        XCTAssertGreaterThanOrEqual(widths[0], figures)
    }
}
