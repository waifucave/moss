import XCTest
import UIKit

/// The message field's hint on the real screen. It is a drawing (`FieldHint`), so the audit reads neither its contrast nor its
/// size: these rows measure them, and that the field itself still says the words.
///
/// Why it is a drawing (Xcode 27, iOS 27.2): on a bot's plain chat `performAccessibilityAudit(for: .textClipped)` never came to an
/// end while the hint was a `Text`. The smallest view that shows it is the conversation screen with everything out but three things:
/// the bot's name in the header, one line of a reply, and the empty field in its glass with `Text(hint).accessibilityHidden(true)`
/// over it. Without the name, or without the hint, or with a draft in the field, it ends within two seconds; so it does in a view of
/// its own with the same three parts, bars, glass and traits. No face, button, divider, bubble or scroll edge matters. To see whether
/// it is mended: put `Text(hint).font(.body)` in `FieldHint`'s place and run `MOSSAudits/testDefaultSize_visualReply`; if that ends,
/// the drawing can be a `Text` again and these rows can go.
@MainActor
final class FieldHintUITests: XCTestCase {
    private let code = Bundle(for: FieldHintUITests.self).bundleURL.lastPathComponent.contains("MOSSCode")

    private func launch(_ more: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = (code ? ["-screen", "session", "-open", "c3"] : ["-screen", "conversation", "-open", "wren"]) + ["-scenario", "quiet", "-stillMotion"] + more
        app.launch()
        return app
    }

    /// The hint has to fit beside the buttons. The person's draft must keep growing past the hint's cap.
    func testOneLineOfDraftHasRoomForTheLargestBodyText() throws {
        let app = launch(["-draft", "Hi", "-UIPreferredContentSizeCategoryName", AuditRunner.largest])
        defer { app.terminate() }
        let bar = app.descendants(matching: .any)["chrome-composer"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        AuditRunner.settle(app, name: "draft", size: AuditRunner.largest)
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        XCTAssertEqual(field.value as? String, "Hi")
        let traits = UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)
        let line = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits).lineHeight
        XCTAssertGreaterThanOrEqual(field.frame.height, line - 1)
    }

    /// The field, the hint's contrast against its ground, and how high its ink is.
    private func hint(_ more: [String]) throws -> (label: String, contrast: Double, height: Double) {
        let app = launch(more)
        defer { app.terminate() }
        let bar = app.descendants(matching: .any)["chrome-composer"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        let field = bar.textViews.firstMatch.exists ? bar.textViews.firstMatch : bar.textFields.firstMatch
        AuditRunner.settle(app, name: "hint", size: nil)
        let image = XCUIScreen.main.screenshot().image
        let k = image.scale, cg = try XCTUnwrap(image.cgImage)
        // The field is one line high; a hint of two stands half a line above it and half below.
        let line = field.frame.applying(CGAffineTransform(scaleX: k, y: k)).integral
        let beyond = Int(line.height / 2), box = line.insetBy(dx: 0, dy: -CGFloat(beyond))
        let part = try XCTUnwrap(cg.cropping(to: box)), w = part.width, h = part.height
        var data = [UInt8](repeating: 0, count: w * h * 4)
        data.withUnsafeMutableBytes { raw in
            let context = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            context?.draw(part, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        func light(_ i: Int) -> Double {
            func linear(_ v: UInt8) -> Double { let c = Double(v) / 255; return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
            return 0.2126 * linear(data[i]) + 0.7152 * linear(data[i + 1]) + 0.0722 * linear(data[i + 2])
        }
        let all = (0..<(w * h)).map { light($0 * 4) }
        let ground = all.sorted()[all.count / 2]
        func contrast(_ a: Double, _ b: Double) -> Double { (max(a, b) + 0.05) / (min(a, b) + 0.05) }
        // The strokes' own colour: a letter's edge is thinner, so the hundredth of the ink farthest from the ground.
        let ranked = all.map { contrast($0, ground) }.sorted(by: >)
        let ink = ranked[ranked.count / 100]
        let inked = (0..<h).map { y in (0..<w).contains { contrast(all[y * w + $0], ground) > 2 } }
        let rows = inked.indices.filter { inked[$0] }
        let height = rows.isEmpty ? 0 : Double(rows.last! - rows.first!) / Double(k)
        print("IW hint \(more): '\(field.label)' contrast \(String(format: "%.2f", ink)), ink \(height) high in a field of \(field.frame.height)")
        XCTAssertGreaterThan(rows.first ?? 0, 0, "the hint is not cut at the top"); XCTAssertLessThan(rows.last ?? h, h - 1, "nor at the bottom")
        // Nor at the field's own edges: ink that reaches one goes on past it.
        let top = beyond, foot = h - 1 - beyond
        XCTAssertFalse(inked[top] && !inked[top - 1] && !inked[top - 2], "the hint is not cut where the field begins")
        XCTAssertFalse(inked[foot] && !inked[foot + 1] && !inked[foot + 2], "nor where it ends")
        return (field.label, ink, height)
    }

    func testTheHintReadsInLightAndDarkAndTheFieldSaysIt() throws {
        for more in [[], ["-dark"]] {
            let hint = try hint(more)
            XCTAssertGreaterThanOrEqual(hint.contrast, 4.5)
            XCTAssertTrue(hint.label.hasPrefix(code ? "Work on " : "Message Wren"), "the field says its hint: \(hint.label)")
        }
    }

    func testTheHintGrowsWithTheTextSize() throws {
        let usual = try hint([]), large = try hint(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        XCTAssertGreaterThan(large.height, usual.height * 1.4)
        XCTAssertGreaterThanOrEqual(large.contrast, 4.5)
    }
}
