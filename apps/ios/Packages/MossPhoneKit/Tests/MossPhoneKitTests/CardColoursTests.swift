import Foundation
import OpenUI
import SwiftUI
import UIKit
import XCTest
@testable import MossPhoneKit

/// A card's colours and the formatted text inside a card: the ten names and their light and dark values (the desktop's stylesheet,
/// read here), what a chart's series wear (the desktop's own cases of `seriesColours`), which colour a bot's cards wear (the faces
/// kit's `colorName`, on the table the kit's own golden file holds), inline Markdown, and the colours drawn on a hosted card: a
/// colour is looked for in the picture itself, so a card draws a named colour when pixels of exactly that colour are on it, and
/// draws neutral when none of the twenty are.
final class CardColoursTests: XCTestCase {
    private static func repo(_ path: String) -> URL {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }  // …/apps/ios/Packages/MossPhoneKit/Tests/MossPhoneKitTests/<file>
        return url.appendingPathComponent(path)
    }

    // MARK: The palette

    func testTheTenNamesAreTheDesktopsInTheKitsOrder() throws {
        let source = try String(contentsOf: Self.repo("plugins/moss/plugins/conversation/client/openui/palette.ts"), encoding: .utf8)
        let found = try XCTUnwrap(source.range(of: #"COLOUR_NAMES = \[([^\]]*)\]"#, options: .regularExpression))
        let names = String(source[found]).components(separatedBy: "\"").enumerated().filter { $0.offset % 2 == 1 }.map(\.element)
        XCTAssertEqual(names, CardPalette.names)
        XCTAssertEqual(names.count, 10)
    }

    func testAColourNameIsOnlyOneOfTheTenAndAnythingElseIsNone() {
        XCTAssertEqual(CardPalette.name("Coral"), "coral")
        XCTAssertEqual(CardPalette.name(" mint "), "mint")
        let bad: [String?] = ["teal", "#ff0000", "", "custom", nil]
        for b in bad { XCTAssertNil(CardPalette.name(b), "\(b ?? "nil")") }
    }

    private func hex(_ color: UIColor, dark: Bool) -> String {
        let resolved = color.resolvedColor(with: UITraitCollection(userInterfaceStyle: dark ? .dark : .light))
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        resolved.getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "#%02X%02X%02X", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
    }

    func testEveryNamesLightAndDarkValueIsTheDesktopsStylesheetOwn() throws {
        let css = try String(contentsOf: Self.repo("plugins/moss/plugins/conversation/client/styles.css"), encoding: .utf8)
        let rule = try NSRegularExpression(pattern: #"\.cl-conv-ui\[data-accent="(\w+)"\],\s*\.cl-conv-ui \[data-accent="\w+"\]\s*\{\s*--cl-conv-ui-accent:\s*light-dark\((#[0-9A-Fa-f]{6}),\s*(#[0-9A-Fa-f]{6})\);\s*--cl-conv-ui-ink:\s*light-dark\((#[0-9A-Fa-f]{6}),\s*(#[0-9A-Fa-f]{6})\);"#)
        let found = rule.matches(in: css, range: NSRange(css.startIndex..., in: css))
        func group(_ m: NSTextCheckingResult, _ i: Int) -> String { String(css[Range(m.range(at: i), in: css)!]) }
        XCTAssertEqual(found.map { group($0, 1) }, CardPalette.names + [CardPalette.neutral])
        for m in found {
            let name = group(m, 1)
            XCTAssertEqual(CardPalette.hex(name, dark: false), group(m, 2).uppercased(), "\(name) light")
            XCTAssertEqual(CardPalette.hex(name, dark: true), group(m, 3).uppercased(), "\(name) dark")
            // The colour as the screen resolves it, in each theme (the dynamic colour holds the same two values).
            XCTAssertEqual(hex(CardPalette.uiColor(name), dark: false), group(m, 2).uppercased(), "\(name) resolved light")
            XCTAssertEqual(hex(CardPalette.uiColor(name), dark: true), group(m, 3).uppercased(), "\(name) resolved dark")
            // The words on a filled control are black on all ten, in both themes; the neutral colour's flip with it.
            XCTAssertEqual(group(m, 4).lowercased(), name == CardPalette.neutral ? "#ffffff" : "#000000"); XCTAssertEqual(group(m, 5).lowercased(), "#000000")
            let words = UIColor(CardPalette.ink(on: name))
            XCTAssertEqual(hex(words, dark: false), group(m, 4).uppercased(), "\(name) words light")
            XCTAssertEqual(hex(words, dark: true), group(m, 5).uppercased(), "\(name) words dark")
        }
    }

    func testSeriesColoursAreTheDesktopsCases() {
        let u: String? = nil
        XCTAssertEqual(CardPalette.seriesColours(accent: "coral", picks: [u, u, u]), ["coral", "gold", "sky"])
        XCTAssertEqual(CardPalette.seriesColours(accent: "gold", picks: [u, u, u]), ["gold", "coral", "sky"])
        XCTAssertEqual(CardPalette.seriesColours(accent: "coral", picks: [u, "gold", u]), ["coral", "gold", "sky"])
        XCTAssertEqual(CardPalette.seriesColours(accent: "coral", picks: ["mint", u, u]), ["mint", "gold", "sky"])
        XCTAssertEqual(CardPalette.seriesColours(accent: nil, picks: [u, "mint", u]), [u, "mint", u])
        let eleven = CardPalette.seriesColours(accent: "iris", picks: Array(repeating: u, count: 11))
        XCTAssertEqual(eleven[0], "iris")
        XCTAssertFalse(eleven.dropFirst().contains("iris"))
    }

    // MARK: A bot's colour

    /// Every case of the faces kit's golden file (written by the kit itself; Android's tests read it too): the bot's accent is the
    /// kit's `colorName` when that is one of the ten. The phone runs the kit's own file in JavaScriptCore, so this is the desktop's function.
    @MainActor func testABotsCardsWearTheColourItsFaceShowsOnTheKitsOwnTable() throws {
        XCTAssertTrue(FaceEngine.shared.ready, "the kit loaded")
        let data = try Data(contentsOf: Self.repo("apps/android/shared/src/testFake/resources/living-bots-golden.json"))
        let cases = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
        XCTAssertEqual(cases.count, 12)
        var neutral = 0
        for g in cases {
            let name = try XCTUnwrap(g["name"] as? String)
            let o = (g["options"] as? [String: String]) ?? [:]
            let face = BotFaceSpec(shape: o["shape"], color: o["color"], eyes: o["eyes"], temper: o["temper"])
            let want = (g["colorName"] as? String).flatMap { CardPalette.names.contains($0) ? $0 : nil }
            XCTAssertEqual(CardPalette.botAccent(name: name, face: face), want, name)
            if want == nil { neutral += 1 }
        }
        XCTAssertEqual(neutral, 1, "the one table row whose face colour is pinned as a hex")
    }

    @MainActor func testACustomPinIsSeparateFromTheTenNamedColours() {
        XCTAssertNil(CardPalette.botAccent(name: "Alpha", face: BotFaceSpec(color: "#12ab34")))
        XCTAssertEqual(CardPalette.botAccent(name: "Alpha", face: BotFaceSpec(color: "coral")), "coral")
        XCTAssertNotNil(CardPalette.botAccent(name: "Luna", face: nil))
    }

    @MainActor func testTheNeutralColourIsTheKitsAndAPinNextToWhiteOrBlackIsDrawnAsIt() {
        XCTAssertEqual(CardPalette.botAccent(name: "Fern", face: BotFaceSpec(color: "ink")), CardPalette.neutral)
        for pin in ["#FFFFFF", "#FAFAF8", "#e0e0e0", "#000000", "#333333"] {
            XCTAssertEqual(CardPalette.customPin(pin), CardPalette.neutral, pin)
            XCTAssertEqual(CardPalette.botAccent(name: "Fern", face: BotFaceSpec(color: pin)), CardPalette.neutral, pin)
            XCTAssertFalse(BotFaceView.needsContour(pin, dark: false)); XCTAssertFalse(BotFaceView.needsContour(pin, dark: true))
        }
        // A switch's white knob shows on its track in both appearances.
        for name in [CardPalette.neutral, nil] {
            for dark in [false, true] {
                var white: CGFloat = 1
                UIColor(CardPalette.track(name)).resolvedColor(with: UITraitCollection(userInterfaceStyle: dark ? .dark : .light)).getWhite(&white, alpha: nil)
                XCTAssertLessThan(white, 0.65, "\(name ?? "none") dark \(dark)")
            }
        }
        XCTAssertEqual(hex(UIColor(CardPalette.track("coral")), dark: true), hex(UIColor(CardPalette.reply("coral")), dark: true))
        for pin in ["#DFDFDF", "#FFEEAA", "#343434", "#000080"] {
            XCTAssertEqual(CardPalette.customPin(pin), pin)
            XCTAssertNil(CardPalette.botAccent(name: "Fern", face: BotFaceSpec(color: pin)), pin)
        }
    }

    // MARK: Inline Markdown

    private func runs(_ a: AttributedString) -> [(text: String, intent: InlinePresentationIntent?, link: URL?)] {
        a.runs.map { (String(a[$0.range].characters), $0.inlinePresentationIntent, $0.link) }
    }

    func testBoldItalicCodeAndLinksAreDrawnInline() {
        let a = VisualInline.attributed("Fixed **three** crashes, *two* more, `code` and [a link](https://example.com/x).")
        let r = runs(a)
        XCTAssertEqual(String(a.characters), "Fixed three crashes, two more, code and a link.", "a link shows its words alone (the owner, 2026-12-23)")
        XCTAssertEqual(r.filter { $0.intent?.contains(.stronglyEmphasized) == true }.map(\.text), ["three"])
        XCTAssertEqual(r.filter { $0.intent?.contains(.emphasized) == true }.map(\.text), ["two"])
        XCTAssertEqual(r.filter { $0.intent?.contains(.code) == true }.map(\.text), ["code"])
        XCTAssertEqual(r.filter { $0.link != nil }.map(\.text), ["a link"])
        XCTAssertEqual(r.first { $0.link != nil }?.link, URL(string: "https://example.com/x"))
    }

    func testALinkFollowsTheReplysLinkRule() {
        let a = VisualInline.attributed("[ok](https://example.com/x) [mail](mailto:a@b.co) [bad](javascript:alert(1)) [file](file:///etc/hosts) [rel](/x)")
        XCTAssertEqual(runs(a).filter { $0.link != nil }.map(\.text), ["ok", "mail"])
        XCTAssertTrue(String(a.characters).contains("bad"))
        XCTAssertTrue(String(a.characters).contains("rel"))
    }

    func testABlockMarkIsKeptAsTheCharactersTyped() {
        let a = VisualInline.attributed("# Title\n- a\n> quoted\n---\n![pic](https://example.com/p.png) ~~gone~~")
        let text = String(a.characters)
        for kept in ["# Title", "- a", "> quoted", "~~gone~~"] { XCTAssertTrue(text.contains(kept), kept) }
        XCTAssertTrue(runs(a).allSatisfy { ($0.intent ?? []).isEmpty }, "nothing is bold, italic or code")
    }

    func testALinkInAPressableRowShowsItsWordsAlone() {
        let a = VisualInline.attributed("See [the docs](https://example.com/d)", links: false)
        XCTAssertEqual(String(a.characters), "See the docs")
        XCTAssertTrue(runs(a).allSatisfy { $0.link == nil })
        XCTAssertEqual(VisualInline.spoken("See [the docs](https://example.com/d)"), "See the docs")
    }

    func testPlainTextStaysAsItWas() {
        XCTAssertEqual(String(VisualInline.attributed("Plain words, 3 < 4 & done").characters), "Plain words, 3 < 4 & done")
        XCTAssertEqual(String(VisualInline.attributed("3 stars").characters), "3 stars")
    }

    /// The four places that take it (TextContent, Callout, ListItem, Table text cells) draw their words through `VisualInlineText`.
    func testTheFourPlacesDrawTheirWordsThroughInlineMarkdown() throws {
        let source = try String(contentsOf: Self.repo("apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Views/OpenUI/VisualComponents.swift"), encoding: .utf8)
        func body(of type: String) throws -> String {
            let start = try XCTUnwrap(source.range(of: "struct \(type): View"))
            let rest = source[start.lowerBound...]
            let end = rest.dropFirst(10).range(of: "\n@OpenUIName")?.lowerBound ?? rest.endIndex
            return String(rest[..<end])
        }
        XCTAssertEqual(try body(of: "VATextContent").components(separatedBy: "VisualInlineText(text: text").count - 1, 1)
        XCTAssertEqual(try body(of: "VACallout").components(separatedBy: "VisualInlineText(text:").count - 1, 2)
        XCTAssertEqual(try body(of: "VAListItem").components(separatedBy: "VisualInlineText(text:").count - 1, 2)
        XCTAssertEqual(try body(of: "VATable").components(separatedBy: "VisualInlineText(text:").count - 1, 1)
    }

    // MARK: Drawn

    private typealias Picture = (pixels: [UInt8], width: Int, height: Int)

    private func pixels(of image: UIImage) throws -> Picture {
        let cg = try XCTUnwrap(image.cgImage)
        var pixels = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
        let context = try XCTUnwrap(CGContext(data: &pixels, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4,
                                              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        return (pixels, cg.width, cg.height)
    }

    /// How many different colours a picture holds (a picture of nothing holds one or two).
    private func distinctColours(_ p: Picture) -> Int {
        var seen = Set<UInt32>()
        var i = 0
        while i < p.pixels.count, seen.count < 64 {
            seen.insert(UInt32(p.pixels[i]) << 16 | UInt32(p.pixels[i + 1]) << 8 | UInt32(p.pixels[i + 2]))
            i += 4 * 7
        }
        return seen.count
    }

    /// The card hosted and drawn to pixels (2 per point), in light or dark: in a window of its own, else by its layer, else by SwiftUI's own renderer.
    /// The way that worked is printed (`PICTURE ...`), with the number of colours the picture holds.
    @MainActor private func picture(_ code: String, dark: Bool = false, accent: String? = nil) async throws -> Picture {
        func card() -> some View {
            VisualBlock(code: code, live: false, canSend: true, send: { _ in true }, accent: accent) { Text("SHOWN AS CODE") }
                .padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).background(Color(uiColor: .systemBackground))
        }
        let host = UIHostingController(rootView: card())
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.overrideUserInterfaceStyle = dark ? .dark : .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        try await Task.sleep(nanoseconds: 800_000_000)
        host.view.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2; format.opaque = true
        let renderer = UIGraphicsImageRenderer(bounds: window.bounds, format: format)
        var made = try pixels(of: renderer.image { _ in _ = host.view.drawHierarchy(in: window.bounds, afterScreenUpdates: true) })
        var how = "window"
        if distinctColours(made) < 3 {
            made = try pixels(of: renderer.image { ctx in host.view.layer.render(in: ctx.cgContext) })
            how = "layer"
        }
        window.isHidden = true
        if distinctColours(made) < 3 {
            let r = ImageRenderer(content: card().environment(\.colorScheme, dark ? .dark : .light).frame(width: 390, height: 800))
            r.scale = 2
            if let image = r.uiImage { made = try pixels(of: image); how = "swiftui" }
        }
        print("PICTURE \(how) \(dark ? "dark" : "light"): \(made.width)x\(made.height), \(distinctColours(made)) colours, drawn as an interface: \(VisualLibrary.drawable(code))")
        return made
    }

    /// How many pixels are within 3 of `color` (as the screen resolves it in this theme) in every channel.
    private func count(_ picture: Picture, _ color: UIColor, dark: Bool) -> Int {
        let want = hex(color, dark: dark)
        let r = Int(want.dropFirst().prefix(2), radix: 16)!, g = Int(want.dropFirst(3).prefix(2), radix: 16)!, b = Int(want.dropFirst(5).prefix(2), radix: 16)!
        var n = 0
        var i = 0
        while i < picture.pixels.count {
            if abs(Int(picture.pixels[i]) - r) <= 3, abs(Int(picture.pixels[i + 1]) - g) <= 3, abs(Int(picture.pixels[i + 2]) - b) <= 3 { n += 1 }
            i += 4
        }
        return n
    }

    private func shows(_ p: Picture, _ name: String, dark: Bool) -> Bool { count(p, CardPalette.uiColor(name), dark: dark) > 40 }
    private func showsAnyName(_ p: Picture) -> Bool {
        CardPalette.names.contains { n in [false, true].contains { count(p, CardPalette.uiColor(n), dark: $0) > 0 } }
    }

    private let primary = #"root = Card([Buttons([Button("Go", null, "primary")])], "COLOUR")"#

    @MainActor func testACardsColourNameDrawsThatColourInLightAndInDark() async throws {
        for dark in [false, true] {
            for name in ["coral", "violet", "lagoon"] {
                let p = try await picture(primary.replacingOccurrences(of: "COLOUR", with: name), dark: dark)
                XCTAssertTrue(shows(p, name, dark: dark), "\(name) \(dark ? "dark" : "light")")
            }
        }
    }

    @MainActor func testACardWithNoColourKeepsTheDefaultAndShowsNoName() async throws {
        let p = try await picture(#"root = Card([Buttons([Button("Go", null, "primary")]), Stat("Total", 4)])"#)
        XCTAssertFalse(showsAnyName(p))
        XCTAssertGreaterThan(count(p, UIColor(Theme.inverse), dark: false), 40, "the primary button is the text's own colour (the harness sees the card)")
    }

    @MainActor func testAnUnknownNameDrawsTheDefault() async throws {
        let p = try await picture(#"root = Card([Buttons([Button("Go", null, "primary")])], "chartreuse")"#)
        XCTAssertFalse(showsAnyName(p))
        XCTAssertGreaterThan(count(p, UIColor(Theme.inverse), dark: false), 40, "the card still draws")
    }

    @MainActor func testABotsCardWearsTheBotsFaceColourFromTheSameKitFunction() async throws {
        for (name, face) in [("Alpha", BotFaceSpec(color: "coral")), ("Luna", nil), ("Wren", nil)] as [(String, BotFaceSpec?)] {
            let accent = try XCTUnwrap(CardPalette.botAccent(name: name, face: face))
            for dark in [false, true] {
                let p = try await picture(#"root = Card([Buttons([Button("Go", null, "primary")])])"#, dark: dark, accent: accent)
                XCTAssertTrue(shows(p, accent, dark: dark), "\(name) (\(accent)) \(dark ? "dark" : "light")")
            }
        }
    }

    @MainActor func testAHexPinFillsItsOwnReplyButton() async throws {
        let accent = try XCTUnwrap(CardPalette.customPin("#12ab34"))
        let p = try await picture(#"root = Card([Buttons([Button("Go", null, "primary")]), Stat("Total", 4)])"#, accent: accent)
        XCTAssertGreaterThan(count(p, CardPalette.uiColor(accent), dark: false), 40)
        XCTAssertEqual(hex(UIColor(CardPalette.reply("#22765B", .ink)), dark: false), "#FFFFFF")
        XCTAssertEqual(hex(UIColor(CardPalette.reply("#EEEEEE", .ink)), dark: true), "#000000")
        // An answer that says yes: the bot's bright colour in both looks, with black letters; a black bot is white in dark.
        for dark in [false, true] {
            XCTAssertEqual(hex(UIColor(CardPalette.answer("ember")), dark: dark), "#F4893A")
            XCTAssertEqual(hex(UIColor(CardPalette.answer("ember", .ink)), dark: dark), "#000000")
            XCTAssertEqual(hex(UIColor(CardPalette.answer("ink")), dark: dark), dark ? "#FAFAFA" : "#141414")
        }
        XCTAssertNil(CardPalette.customPin("invalid"))
        XCTAssertFalse(showsAnyName(p))
    }

    @MainActor func testACardsOwnColourReplacesTheBotsForThatCard() async throws {
        let p = try await picture(#"root = Card([Buttons([Button("Go", null, "primary")])], "violet")"#, accent: "coral")
        XCTAssertTrue(shows(p, "violet", dark: false))
        XCTAssertFalse(shows(p, "coral", dark: false))
    }

    @MainActor func testAStatsFigureAndAButtonsOwnColourAreDrawn() async throws {
        let p = try await picture(#"root = Card([Stat("Total", 4, "ember"), Buttons([Button("Stop", null, "secondary", "lagoon")])])"#, accent: "mint")
        XCTAssertTrue(shows(p, "ember", dark: false), "the figure wears its own colour")
        XCTAssertGreaterThan(count(p, CardPalette.uiColor("lagoon"), dark: false), 20, "a secondary button is outlined in its own colour")
        XCTAssertFalse(shows(p, "mint", dark: false), "the card's accent is on neither")
    }

    private let lines = #"root = Card([LineChart(["a", "b"], [Series("One", [1, 2]), Series("Two", [2, 3]), Series("Three", [3, 1])])])"#

    @MainActor func testABotsChartWearsItsColourFirstThenTheNextNamesInOrder() async throws {
        let p = try await picture(lines, accent: "coral")
        for n in ["coral", "gold", "sky"] { XCTAssertTrue(shows(p, n, dark: false), n) }
    }

    @MainActor func testAnAgentRepliesChartWithNoPicksStaysNeutral() async throws {
        let p = try await picture(lines, accent: nil)
        XCTAssertFalse(showsAnyName(p))
    }

    @MainActor func testAnAgentRepliesChartWearsOnlyTheColoursItPicked() async throws {
        let p = try await picture(#"root = Card([LineChart(["a", "b"], [Series("One", [1, 2], "gold"), Series("Two", [2, 3]), Series("Three", [3, 1], "lagoon")])])"#, accent: nil)
        XCTAssertTrue(shows(p, "gold", dark: false)); XCTAssertTrue(shows(p, "lagoon", dark: false))
        XCTAssertFalse(CardPalette.names.filter { $0 != "gold" && $0 != "lagoon" }.contains { shows(p, $0, dark: false) })
    }
}
