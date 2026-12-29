import SwiftUI
import UIKit
import XCTest
@testable import MossPhoneKit

/// The composer's one row at the largest text sizes, and the names that fade out.
@MainActor
final class ComposerNamesTests: XCTestCase {
    /// Every size from the default to the largest accessibility size.
    private let sizes: [UIContentSizeCategory] = [.large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge, .accessibilityMedium,
                                                  .accessibilityLarge, .accessibilityExtraLarge, .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge]
    private func capped(_ size: UIContentSizeCategory, at cap: UIContentSizeCategory) -> UIContentSizeCategory { size > cap ? cap : size }
    private func traits(_ c: UIContentSizeCategory) -> UITraitCollection { UITraitCollection(preferredContentSizeCategory: c) }

    func testTheCapsAreTheSameInSwiftUIAndUIKit() {
        XCTAssertEqual(DynamicTypeSize(ComposerMetrics.iconCapCategory), ComposerMetrics.iconCap)
        XCTAssertEqual(DynamicTypeSize(ComposerMetrics.fieldCapCategory), ComposerMetrics.fieldCap)
    }

    /// Measure the actual vector view at the composer's Dynamic Type cap.
    private func glyph(_ icon: MossIcon, size: CGFloat, relativeTo style: Font.TextStyle, category: UIContentSizeCategory) -> CGSize {
        let renderer = ImageRenderer(content: MossGlyph(icon, size: size, relativeTo: style)
            .dynamicTypeSize(...ComposerMetrics.iconCap)
            .environment(\.dynamicTypeSize, DynamicTypeSize(category) ?? .large))
        return renderer.uiImage?.size ?? .zero
    }

    func testTheIconsStayInsideTheirSlotsAtEverySize() {
        for size in sizes {
            for (icon, side) in [(MossIcon.plus, ComposerMetrics.attachmentSize), (.microphone, ComposerMetrics.microphoneSize)] {
                let g = glyph(icon, size: side, relativeTo: .callout, category: size)
                XCTAssertGreaterThan(min(g.width, g.height), 0, icon.rawValue)
                XCTAssertLessThanOrEqual(max(g.width, g.height), ComposerMetrics.iconSlot * 0.85, "\(icon) at \(size.rawValue): \(g)")
            }
            // Send, stop and the voice orb sit in a dark circle (36 pt, the orb 34).
            for icon: MossIcon in [.arrowUp, .stop, .waveform] {
                let g = glyph(icon, size: ComposerMetrics.actionSize, relativeTo: .body, category: size)
                XCTAssertGreaterThan(min(g.width, g.height), 0, icon.rawValue)
                XCTAssertLessThanOrEqual(max(g.width, g.height), 34 * 0.75, "\(icon) at \(size.rawValue): \(g)")
            }
        }
    }

    func testTheHintFitsItsOneLineAtEverySize() {
        // The room the field has in the narrowest phone: the pill (screen less 2 x 36), less the plus, the microphone and the orb.
        let screen: CGFloat = 375
        let room = screen - 72 - (6 + ComposerMetrics.iconSlot + 8 + 8 + ComposerMetrics.iconSlot + 4 + ComposerMetrics.primarySlot + 2)
        for hint in ["Message", "Message Alpha", "Message Quarterly Receipts And Travel Planning Helper"] {
            for size in sizes {
                let c = capped(size, at: ComposerMetrics.fieldCapCategory)
                let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits(c))
                // A hint wraps at its spaces: the longest word is the least width it needs.
                let longest = hint.split(separator: " ").map { ($0 as NSString).size(withAttributes: [.font: font]).width }.max() ?? 0
                XCTAssertLessThanOrEqual(longest, room, "the hint '\(hint)' at \(size.rawValue): its longest word needs \(longest) pt, the field has \(room) pt")
            }
        }
    }

    // MARK: Names that fade

    private struct Ink { var width: Int; var height: Int; var dark: [Double] }  // 0 = paper, 1 = black, row-major

    /// A view drawn black on white at 1 pixel per point: hosted in a window (a real layout pass, as on a phone), and printed as a
    /// profile of ink per column (`FADE` lines) so a failing row can be read from the log.
    private func render<V: View>(_ view: V, width: CGFloat, height: CGFloat, label: String = "") async throws -> Ink {
        let content = view.frame(width: width, height: height, alignment: .leading).background(Color.white).environment(\.colorScheme, .light)
        // Tiny windows shorter than the system insets leave even plain Text
        // blank. Host the same fixed-size sample centrally and capture only it.
        let margin: CGFloat = 100
        let host = UIHostingController(rootView: content.padding(.vertical, margin))
        host.safeAreaRegions = []
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: height + 2 * margin))
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        try await Task.sleep(nanoseconds: 500_000_000)
        host.view.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1; format.opaque = true
        // A headless test host can return an all-black drawHierarchy image.
        // Render its laid-out layer directly and reject a blank capture.
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { context in
            context.cgContext.translateBy(x: 0, y: -margin)
            host.view.layer.render(in: context.cgContext)
        }
        window.isHidden = true
        let cg = try XCTUnwrap(image.cgImage)
        let w = cg.width, h = cg.height
        var raw = [UInt8](repeating: 0, count: w * h * 4)
        try raw.withUnsafeMutableBytes { pixels in
            let ctx = try XCTUnwrap(CGContext(data: pixels.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        var dark = [Double](repeating: 0, count: w * h)
        for i in 0..<(w * h) { dark[i] = 1 - (Double(raw[i * 4]) + Double(raw[i * 4 + 1]) + Double(raw[i * 4 + 2])) / (3 * 255) }
        XCTAssertTrue(dark.contains { $0 < 0.05 } && dark.contains { $0 > 0.6 }, "the capture must contain both paper and letters")
        let ink = Ink(width: w, height: h, dark: dark)
        if !label.isEmpty {
            let profile = stride(from: 0, to: w, by: 6).map { x in String(format: "%.1f", strongest(ink, columns: x..<min(x + 6, w))) }.joined(separator: " ")
            print("FADE \(label) \(w)x\(h): \(profile)")
        }
        return ink
    }
    private func strongest(_ ink: Ink, columns: Range<Int>) -> Double {
        var m = 0.0
        for y in 0..<ink.height { for x in columns where x < ink.width { m = max(m, ink.dark[y * ink.width + x]) } }
        return m
    }

    private let long = "Move the whole settings page to the new form component and delete the old form folder afterwards"

    func testOnlyAccessibilityHeadingsTakeASecondLineAndNeverAThird() throws {
        func height(_ name: String, _ size: DynamicTypeSize) throws -> CGFloat {
            let view = Text(name).font(.body).modifier(ConversationTitle())
                .frame(width: 210, alignment: .leading).environment(\.dynamicTypeSize, size)
            return try XCTUnwrap(ImageRenderer(content: view).uiImage).size.height
        }
        for size in [DynamicTypeSize.large, .xxxLarge, .accessibility1, .accessibility5] {
            let single = try height("Hi", size)
            let wrapped = try height(long, size)
            if size.isAccessibilitySize {
                XCTAssertGreaterThan(wrapped, single * 1.5)
                XCTAssertEqual(wrapped, try height("Hi\nHi", size), accuracy: 2)
            } else {
                XCTAssertEqual(wrapped, single, accuracy: 1)
            }
        }
    }

    func testOnlyAnOverflowingNameGetsTheFadingStrip() {
        XCTAssertEqual(FadeFit.stripWidth(ideal: 800, width: 180), FadingName.fadeWidth, "a long name is faded at its end")
        XCTAssertEqual(FadeFit.stripWidth(ideal: 100, width: 180), 0, "a name that fits is not")
        XCTAssertEqual(FadeFit.stripWidth(ideal: 180.3, width: 180), 0, "nor one that is a fraction of a point over")
        XCTAssertEqual(FadeFit.stripWidth(ideal: 181, width: 180), FadingName.fadeWidth)
        XCTAssertEqual(FadeFit.stripWidth(ideal: 800, width: 20), 20, "the strip is never wider than the room")
    }

    /// The pixels of a long name drawn in a window, as a profile (`FADE ...`) to read in the log; the fade itself is seen in the
    /// pictures (names-*), where the screen is a real one. The name is not cut by an ellipsis: its letters reach the strip.
    func testALongNameIsDrawnWholeUpToItsFade() async throws {
        let fade = try await render(Text(long).font(.body).foregroundStyle(.black).fadesWhenLong(wrapLines: 1), width: 180, height: 30, label: "long name")
        let whole = try await render(Text(long).font(.body).foregroundStyle(.black).lineLimit(1).fixedSize(horizontal: true, vertical: false), width: 180, height: 30)
        XCTAssertGreaterThan(strongest(fade, columns: 20..<120), 0.8, "the name is drawn at full strength where it fits")
        // Over the part before the fade begins the name is the whole name's own pixels (it is cut, not shortened).
        var different = 0
        for y in 0..<fade.height { for x in 0..<(180 - Int(FadingName.fadeWidth)) where abs(fade.dark[y * fade.width + x] - whole.dark[y * whole.width + x]) > 0.15 { different += 1 } }
        XCTAssertEqual(different, 0, "the letters before the fade are the whole name's letters")
    }

    func testAShortNameIsDrawnAsItWasWithNoFade() async throws {
        let width: CGFloat = 180
        let fade = try await render(Text("Alpha").font(.body).foregroundStyle(.black).fadesWhenLong(wrapLines: 1), width: width, height: 30)
        let plain = try await render(Text("Alpha").font(.body).foregroundStyle(.black).lineLimit(1), width: width, height: 30)
        XCTAssertEqual(fade.dark.count, plain.dark.count)
        var different = 0
        for i in fade.dark.indices where abs(fade.dark[i] - plain.dark[i]) > 0.1 { different += 1 }
        XCTAssertEqual(different, 0, "a name that fits is not masked")
    }

    func testAtTheAccessibilitySizesTheFirstLinesStayAtFullStrength() async throws {
        let wrapped = try await render(Text(long).font(.body).foregroundStyle(.black).fadesWhenLong(wrapLines: 3).environment(\.dynamicTypeSize, .accessibility3), width: 180, height: 400)
        XCTAssertGreaterThan(strongest(wrapped, columns: 150..<180), 0.8, "only the last visible line fades when the name wraps")
    }

    func testArabicNameInAnEnglishWindowFadesOnTheLeft() async throws {
        let words = String(repeating: "مرحبا بالعالم ", count: 10)
        let view = Text(verbatim: words).font(.body).foregroundStyle(.black).fadesWhenLong().environment(\.layoutDirection, .leftToRight)
        let ink = try await render(view, width: 180, height: 40, label: "Arabic name")
        XCTAssertLessThan(strongest(ink, columns: 0..<8), 0.45)
        XCTAssertGreaterThan(strongest(ink, columns: 156..<180), 0.65)
    }

    func testAtLargestSizeOnlyTheLastWrappedLineFades() async throws {
        for word in ["MMMM", "مرحبا"] {
            func sample(_ lines: Int) async throws -> Ink {
                let text = Array(repeating: word, count: lines).joined(separator: "\n")
                let view = Text(verbatim: text).font(.body).foregroundStyle(.black).fadesWhenLong(wrapLines: 2)
                    .environment(\.dynamicTypeSize, .accessibility5).environment(\.layoutDirection, .leftToRight)
                return try await render(view, width: 300, height: 240)
            }
            let whole = try await sample(2), cut = try await sample(3)
            let dimmed = whole.dark.indices.filter { whole.dark[$0] - cut.dark[$0] > 0.2 }
            XCTAssertGreaterThan(dimmed.count, 10)
            let columns = whole.dark.indices.filter { whole.dark[$0] > 0.4 }.map { $0 % whole.width }
            let edge = try XCTUnwrap(word == "MMMM" ? columns.max() : columns.min())
            XCTAssertTrue(dimmed.allSatisfy { abs(($0 % whole.width) - edge) <= 32 })
            XCTAssertTrue(dimmed.allSatisfy { $0 / whole.width >= whole.height / 2 })
        }
    }
}
