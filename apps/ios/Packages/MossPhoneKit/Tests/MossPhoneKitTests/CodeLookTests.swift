import SwiftUI
import XCTest
@testable import MossPhoneKit

/// The numbers of MOSS Code's look on the phone that no screen test can read: the room between an answer's blocks, its links, and how
/// heavy its bars' marks are drawn.
@MainActor
final class CodeLookTests: XCTestCase {
    private func gaps(_ text: String) -> [CGFloat] {
        let blocks = Markdown.blocks(text), gaps = AnswerRhythm.gaps(blocks)
        XCTAssertNil(blocks.first.flatMap { gaps[$0.id] }, "none above the first")
        return blocks.dropFirst().map { gaps[$0.id] ?? 0 }
    }

    func testParagraphsStandApartAndAHeadingHoldsOnToWhatItOpens() {
        XCTAssertEqual(gaps("One.\n\nTwo."), [29])
        XCTAssertEqual(gaps("One.\n\n### Next\n\nTwo."), [26, 14])
    }

    func testAListsPointsStayTogetherUnderTheWordsThatIntroduceThem() {
        XCTAssertEqual(gaps("Check these:\n\n- One\n- Two\n\nThen go on."), [14, 7, 29])
        XCTAssertEqual(gaps("1. One\n   - Inside\n2. Two"), [7, 7])
    }

    func testAQuotesLinesKeepTogether() {
        XCTAssertEqual(gaps("> One.\n>\n> Two."), [8])
    }

    func testALinkHasNoLineUnderItAndStaysALink() {
        let text = Markdown.blocks("Read [the notes](https://example.com/notes) today.")[0].text
        XCTAssertTrue(text.runs.contains { $0.link != nil && ($0.uiKit.underlineStyle != nil || $0.swiftUI.underlineStyle != nil) }, "a bubble's link keeps its line")
        let plain = MarkdownBlockView.unlined(text)
        XCTAssertEqual(plain.runs.compactMap(\.link), text.runs.compactMap(\.link))
        XCTAssertTrue(plain.runs.allSatisfy { $0.uiKit.underlineStyle == nil && $0.swiftUI.underlineStyle == nil })
    }

    func testACommandInsideASentenceIsQuieterThanItsWords() {
        let text = MarkdownBlockView.quietCode(Markdown.blocks("Run `bun test` and read [`notes`](https://example.com/notes).")[0].text)
        let quiet = text.runs.filter { $0.swiftUI.foregroundColor == Theme.subtle }.map { String(text[$0.range].characters) }
        XCTAssertEqual(quiet, ["bun test"], "the words around it and a link keep their colours")
    }

    /// The drawing's own box in points, in a picture of its square.
    private func ink(_ image: UIImage) throws -> CGRect {
        let cg = try XCTUnwrap(image.cgImage), w = cg.width, h = cg.height
        var raw = [UInt8](repeating: 0, count: w * h * 4)
        raw.withUnsafeMutableBytes { raw in
            CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        let drawn = (0..<w * h).filter { raw[$0 * 4 + 3] > 127 }
        let x = drawn.map { $0 % w }, y = drawn.map { $0 / w }
        let left = try XCTUnwrap(x.min()), right = try XCTUnwrap(x.max()), top = try XCTUnwrap(y.min()), bottom = try XCTUnwrap(y.max())
        return CGRect(x: CGFloat(left) / 3, y: CGFloat(top) / 3, width: CGFloat(right - left + 1) / 3, height: CGFloat(bottom - top + 1) / 3)
    }

    func testTheBarsMarksAreAsHeavyAsTheTitleBesideThem() throws {
        let back = try ink(MossIcon.chevronLeft.template(side: CodeMark.barSide, scale: 3, zoom: CodeMark.back.zoom, weight: CodeMark.back.weight))
        XCTAssertEqual(back.height, 16.3, accuracy: 0.8)
        XCTAssertEqual(back.width, 9, accuracy: 0.8)
        let more = try ink(MossIcon.more.template(side: CodeMark.barSide, scale: 3, zoom: CodeMark.more.zoom, weight: CodeMark.more.weight))
        XCTAssertEqual(more.height, 4, accuracy: 0.5)
        XCTAssertEqual(more.width, 17.7, accuracy: 0.8)
        // The middle dot is whole: a hole in it would show the button's ground.
        let drawing = MossIcon.more.template(side: CodeMark.barSide, scale: 3, zoom: CodeMark.more.zoom, weight: CodeMark.more.weight)
        let middle = try XCTUnwrap(drawing.cgImage?.cropping(to: CGRect(x: 29, y: 29, width: 2, height: 2)))
        XCTAssertEqual(try ink(UIImage(cgImage: middle)).width, 2.0 / 3, accuracy: 0.01)
    }

    /// Seven levels on the bar as it stands on the reference's width: the stops 44.7 apart, the ends 24 from the bar's.
    func testTheEffortsStopsStandEvenlyAndAFingerFindsTheNearest() {
        let places = (0..<7).map { EffortSlider.place($0, of: 7, in: 316) }
        XCTAssertEqual(places[0], 24)
        XCTAssertEqual(places[6], 292)
        XCTAssertEqual(places[1] - places[0], 44.7, accuracy: 0.1)
        for (i, x) in places.enumerated() {
            XCTAssertEqual(EffortSlider.value(at: x + 10, of: 7, in: 316).rounded(), Double(i))
            XCTAssertEqual(EffortSlider.value(at: x - 10, of: 7, in: 316).rounded(), Double(i))
        }
    }

    func testSendsArrowReadsOnThePersonsColour() {
        XCTAssertEqual(CodeSendGlyph.arrow(on: UIColor(red: 0.93, green: 0.43, blue: 0.18, alpha: 1)), .white)
        XCTAssertEqual(CodeSendGlyph.arrow(on: UIColor(red: 0.96, green: 0.83, blue: 0.37, alpha: 1)), .black)
    }

    func testAMenusIconsAreAsTallAsItsWords() throws {
        for icon: MossIcon in [.edit, .copy, .archive, .gear] {
            let box = try ink(icon.template(side: CodeMark.menuSide, scale: 3))
            XCTAssertEqual(max(box.width, box.height), 17.4, accuracy: 1.3, icon.rawValue)
        }
    }
}
