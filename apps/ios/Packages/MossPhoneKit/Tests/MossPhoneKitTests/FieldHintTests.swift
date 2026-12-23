import SwiftUI
import XCTest
@testable import MossPhoneKit

/// The message field's hint is a drawing, so the audit doesn't measure it: these rows do. It grows with the text size, goes on in
/// a second line at the accessibility sizes instead of losing words, and one that is too long fades at its end.
@MainActor
final class FieldHintTests: XCTestCase {
    /// How much ink each point column and row holds, in a room of this width.
    private func ink(_ text: String, _ size: DynamicTypeSize, room: CGFloat) throws -> (columns: [Double], rows: [Double]) {
        let view = HStack(spacing: 0) { FieldHint(text: text); Spacer(minLength: 0) }.frame(width: room).dynamicTypeSize(size)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 1
        let image = try XCTUnwrap(renderer.cgImage)
        let w = image.width, h = image.height
        var data = [UInt8](repeating: 0, count: w * h * 4)
        data.withUnsafeMutableBytes { raw in
            let context = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            context?.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        var columns = [Double](repeating: 0, count: w), rows = [Double](repeating: 0, count: h)
        for y in 0..<h { for x in 0..<w { let a = Double(data[(y * w + x) * 4 + 3]) / 255; columns[x] += a; rows[y] += a } }
        return (columns, rows)
    }
    private func width(_ columns: [Double]) -> Int { (columns.lastIndex { $0 > 0.2 } ?? 0) - (columns.firstIndex { $0 > 0.2 } ?? 0) }

    func testItGrowsWithTheTextSizeAndIsNotCut() throws {
        var before = 0
        for size in [DynamicTypeSize.large, .xxxLarge, .accessibility2] {
            let ink = try ink("Message Alpha", size, room: 340)
            let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size)))
            let whole = ("Message Alpha" as NSString).size(withAttributes: [.font: font]).width
            print("HINT \(size) \(width(ink.columns)) of \(whole) wide, \(ink.rows.count) high")
            XCTAssertGreaterThan(width(ink.columns), before, "larger text, larger hint")
            XCTAssertEqual(Double(width(ink.columns)), Double(whole), accuracy: 6, "all of its words")
            XCTAssertLessThan(try XCTUnwrap(ink.rows.first), 0.5, "nothing cut at the top")
            XCTAssertLessThan(try XCTUnwrap(ink.rows.last), 0.5, "nothing cut at the bottom")
            before = width(ink.columns)
        }
    }

    func testALongOneGoesOnInASecondLineAtTheAccessibilitySizes() throws {
        let one = try ink("Message Al", .accessibility2, room: 260), two = try ink("Message Bartholomew", .accessibility2, room: 260)
        XCTAssertGreaterThan(Double(two.rows.count), Double(one.rows.count) * 1.8)
        XCTAssertGreaterThan(two.rows.suffix(two.rows.count / 2).reduce(0, +), 20, "the second line has its words")
    }

    func testALongOneFadesAtItsEnd() throws {
        let columns = try ink("Message Bartholomew the Second of Somewhere", .large, room: 200).columns
        let end = columns.suffix(4).reduce(0, +) / 4, middle = columns[60..<140].reduce(0, +) / 80
        XCTAssertGreaterThan(middle, 1)
        XCTAssertLessThan(end, middle * 0.35)
    }
}
