import SwiftUI
import XCTest
@testable import MossPhoneKit

/// Formulas in a reply (`Formulas`): where they are, that they are drawn, what stays as typed, and what is read out.
final class FormulaTests: XCTestCase {
    private struct Cases: Decodable {
        struct One: Decodable { let name: String, text: String, formulas: [String] }
        struct Break: Decodable { let name: String, tex: String, parts: [String] }
        let formulas: [One], breaks: [Break]
    }
    private func cases() throws -> Cases { try JSONDecoder().decode(Cases.self, from: Data(contentsOf: repoRoot().appendingPathComponent("plugins/moss/plugins/conversation/bubble-cases.json"))) }
    private func words(_ text: String) -> [AttributedString] { Markdown.blocks(text).flatMap { $0.row?.cells ?? [$0.text] } }
    private func formulas(_ text: String) -> [ReplyFormula] { words(text).flatMap { $0.runs[ReplyFormulaKey.self].compactMap(\.0) } }
    private func drawing(_ source: String, _ letters: CGFloat = 17) -> FormulaDrawing? { FormulaDrawing.of(ReplyFormula(source: source, at: 0), letters: letters, dark: false) }

    /// The table every surface keeps (bubble-cases.json).
    func testTheSameFormulasAsOnTheDesktop() throws {
        let cases = try cases().formulas
        XCTAssertGreaterThan(cases.count, 10)
        for c in cases {
            XCTAssertEqual(formulas(c.text).map(\.source), c.formulas, c.name)
            for source in c.formulas { XCTAssertNotNil(drawing(source), source) }
        }
    }

    func testTheWordsAroundAFormulaAndWhatIsCopiedStayAsWritten() {
        let text = "**Note** that $a_1*b_1$ is [here](https://example.org/$x$), and `$y$` is code."
        let words = words(text)[0]
        XCTAssertEqual(String(words.characters), "Note that $a_1*b_1$ is here, and $y$ is code.")
        XCTAssertEqual(words.runs.compactMap(\.link).first?.absoluteString.contains("example.org"), true)
        XCTAssertEqual(formulas(text).map(\.source), ["$a_1*b_1$"])
        XCTAssertEqual(Markdown.plainText(Markdown.blocks("- $x_i$\n- two")), "\u{2022} $x_i$\n\u{2022} two")
        XCTAssertEqual(Markdown.blocks("```\n$$\na\n$$\n```").map { String($0.text.characters) }, ["$$\na\n$$"], "a code block keeps its lines")
    }

    func testOneThatCannotBeDrawnStaysAsTyped() {
        for source in ["$\\unknownsign{x}$", "$\\frac{1}{$", "$$ $$", "$\\rule{900pt}{900pt}$", "$" + String(repeating: "{", count: 200) + "x" + String(repeating: "}", count: 200) + "$"] {
            XCTAssertNil(drawing(source), source)
            XCTAssertNil(FormulaSpeech.said(ReplyFormula(source: source, at: 0)), source)
        }
        XCTAssertEqual(Markdown.plainText(Markdown.blocks("So $\\unknownsign{x}$ it is."), spoken: true), "So $\\unknownsign{x}$ it is.")
    }

    /// The commands answers are written with.
    func testWhatAnswersAreWrittenWithIsDrawn() {
        for tex in ["\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}", "\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}", "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
                    "\\begin{cases} x & \\text{if } x \\ge 0 \\\\ -x & \\text{otherwise} \\end{cases}", "\\begin{aligned} a &= b + c \\\\ &= d \\end{aligned}", "\\vec{F} = m\\vec{a}", "\\mathbb{R}^n", "\\hat{y} \\approx \\beta_0",
                    "\\binom{n}{k}", "\\left( \\frac{a}{b} \\right)^2", "P(A \\mid B)", "\\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\varepsilon_0}", "\\operatorname{Var}(X)", "\\overline{AB} \\perp \\ell", "x \\in \\{1, 2, \\dots, n\\}", "\\boxed{42}", "f'(x)", "10\\,\\text{m/s}^2"] {
            XCTAssertNotNil(drawing("$$\(tex)$$"), tex)
        }
    }

    func testAFormulaIsReadByWhatItMeans() {
        func said(_ tex: String) -> String? { FormulaSpeech.said(ReplyFormula(source: "$\(tex)$", at: 0)) }
        XCTAssertEqual(said("x^2"), "x squared")
        XCTAssertEqual(said("\\frac{1}{2}"), "fraction: 1 over 2")
        XCTAssertEqual(said("\\sqrt{12}"), "square root of 12")
        XCTAssertEqual(said("x_i - 1"), "x sub i minus 1")
        XCTAssertEqual(said("a^n"), "a to the power of n")
        XCTAssertEqual(said("\\sum_{i=1}^{n} i"), "sum from i equals 1 to n i")
        XCTAssertEqual(said("v = 3\\,\\text{km}"), "v equals 3 km")
        XCTAssertEqual(Markdown.plainText(Markdown.blocks("It is $x^2$."), spoken: true), "It is x squared.")
        let table = BotTableWords(Markdown.blocks("| Shape | Area |\n|---|---|\n| Square | $a^2$ |"))
        XCTAssertEqual(table?.said(table?.rows.first ?? []), "Shape: Square. Area: a squared")
    }

    @MainActor private func size(_ text: String, _ type: DynamicTypeSize = .large, _ style: ReplyStyle = .bubbles) -> CGSize {
        UIHostingController(rootView: MarkdownText(text).hugging(true).environment(\.replyStyle, style).environment(\.dynamicTypeSize, type).environment(\.pageBounds, CGRect(x: 0, y: 60, width: 393, height: 700)))
            .sizeThatFits(in: CGSize(width: 243, height: 20_000))
    }

    /// A formula grows with the letters; one that is wider than its room moves in it and never makes a bubble wider.
    @MainActor func testAFormulaKeepsToItsRoomAtEverySize() throws {
        let long = "$$e^x = 1 + x + \\frac{x^2}{2!} + \\frac{x^3}{3!} + \\frac{x^4}{4!} + \\frac{x^5}{5!} + \\frac{x^6}{6!} + \\cdots$$"
        XCTAssertGreaterThan(try XCTUnwrap(drawing(long)).image.size.width, 243)
        XCTAssertGreaterThan(try XCTUnwrap(drawing("$x^2$", 53)).image.size.width, try XCTUnwrap(drawing("$x^2$")).image.size.width * 2)
        for type in [DynamicTypeSize.large, .accessibility5] {
            for text in [long, "It is $a+b+c+d+e+f+g+h+i+j+k+l+m+n+o+p+q+r+s+t+u$ in all.", "So $\\frac{1}{2}$ it is."] {
                let room = size(text, type)
                XCTAssertLessThanOrEqual(room.width, 243.5, text)
                XCTAssertGreaterThan(room.height, 20, text)
            }
        }
        XCTAssertLessThan(size("$x^2$").width, 60, "a short one is a short bubble")
    }

    /// Where a formula may go on in the next line (bubble-cases.json, `breaks`), and that each piece is drawn.
    func testAFormulaBreaksBeforeAnEqualsSign() throws {
        for c in try cases().breaks {
            XCTAssertEqual(Formulas.pieces(c.tex), c.parts, c.name)
            if c.parts.count > 1 { for piece in c.parts { XCTAssertNotNil(drawing("$$\(piece)$$"), piece) } }
        }
    }

    func testTheLinesOfABrokenFormula() {
        let three = FormulaLines(widths: [20, 100, 40], space: 5, letters: 17)
        func lines(_ room: CGFloat) -> [Range<Int>]? { three.lines(in: room)?.lines }
        XCTAssertEqual(lines(170), [0..<3], "it fits")
        XCTAssertEqual(lines(130), [0..<2, 2..<3])
        XCTAssertEqual(three.lines(in: 130)?.indent, 25, "the next line begins under the first sign")
        XCTAssertEqual(lines(118), [0..<1, 1..<2, 2..<3])
        XCTAssertEqual(three.lines(in: 118)?.indent, 17, "or a little way in")
        XCTAssertEqual(three.lines(in: 100)?.indent, 0)
        XCTAssertNil(lines(99), "a piece wider than the room: it is moved sideways")
    }

    /// One too wide for its bubble takes a second line and stays inside; the same in one line where there is room.
    @MainActor func testAFormulaThatFitsInTwoLinesTakesThem() throws {
        let source = "$$(a+b)^2 = (a+b)(a+b) = a^2 + 2ab + b^2$$"
        let whole = try XCTUnwrap(drawing(source)).image.size
        XCTAssertGreaterThan(whole.width, 243)
        let bubble = size(source)
        XCTAssertLessThan(bubble.width, 243)
        XCTAssertGreaterThan(bubble.height, whole.height * 1.8)
        let page = UIHostingController(rootView: MarkdownText(source).environment(\.replyStyle, .fullWidth).environment(\.dynamicTypeSize, .large).environment(\.pageBounds, CGRect(x: 0, y: 60, width: 393, height: 700)))
            .sizeThatFits(in: CGSize(width: 353, height: 20_000))
        XCTAssertLessThan(page.height, whole.height * 1.5)
    }

    /// The lowest ink of each group of columns with ink in them, in points from the top.
    @MainActor private func feet(_ view: some View) throws -> [Double] {
        let renderer = ImageRenderer(content: view.foregroundStyle(.black).background(.white))
        renderer.scale = 3
        let picture = try XCTUnwrap(renderer.cgImage), w = picture.width, h = picture.height
        var pixels = [UInt8](repeating: 255, count: w * h)
        try XCTUnwrap(CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
            .draw(picture, in: CGRect(x: 0, y: 0, width: w, height: h))
        var feet: [Double] = [], foot: Int?
        for x in 0...w {
            let ink = x < w ? (0..<h).last { pixels[$0 * w + x] < 100 } : nil
            if let ink { foot = max(foot ?? 0, ink) } else if let ended = foot { feet.append(Double(ended + 1) / 3); foot = nil }
        }
        return feet
    }

    /// A letter in a formula stands on the line of the letters beside it, and that line is where a table's row counts on it (`formulasRise`): the
    /// row's other words are lowered to it. Under the line a formula has the letters' own depth as well as its own.
    @MainActor func testAFormulaStandsOnTheWordsLine() throws {
        for letters in [CGFloat(15), 17, 21] {
            let font = UIFont.systemFont(ofSize: letters)
            func words(_ s: String) throws -> AttributedString { try XCTUnwrap(Markdown.blocks(s).first).text }
            func drawn(_ s: String) throws -> Text { Text.formulas(try words(s), letters: letters, dark: false) { Text($0) }.font(.system(size: letters)) }
            let level = try feet(drawn("H $H$"))
            XCTAssertEqual(level.count, 2, "\(level)")
            XCTAssertEqual(level.first ?? 0, level.last ?? 99, accuracy: 0.7, "\(letters): \(level)")

            let tall = "H $\\frac{1}{2}$", rise = try words(tall).formulasRise(letters: letters), fraction = try XCTUnwrap(drawing("$\\frac{1}{2}$", letters))
            let line = UIHostingController(rootView: try drawn(tall)).sizeThatFits(in: CGSize(width: 400, height: 400)).height
            let stands = try feet(drawn(tall)).first ?? 0
            let measured = "\(letters): the line at \(stands) of \(line); counted \(rise), under it \(fraction.below) and \(-font.descender)"
            print("[formula line] \(measured)")
            XCTAssertEqual(stands, rise, accuracy: 1, measured)
            XCTAssertEqual(line, rise + fraction.below - font.descender, accuracy: 1, measured)

            // Two cells of a row, as the table sets them (`BotTable.row`).
            let formula = try drawn("$H\\frac{1}{2}$")
            let row = try feet(HStack(alignment: .top, spacing: 12) { Text("H").font(.system(size: letters)).padding(.top, rise - font.ascender); formula })
            XCTAssertEqual(row.first ?? 0, row.dropFirst().first ?? 99, accuracy: 1, "\(letters): \(row)")
        }
    }
}
