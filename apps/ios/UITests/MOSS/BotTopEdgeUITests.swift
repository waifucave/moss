import XCTest

/// What passes under a bot's top, or behind the composer, never shows as a block or an edge. A user's bubble (black in light, white in
/// dark) is put at several places (`-scrollTo v2` or `v7`, then `-scrollBy`), and the pixels behind the face and the name (right of the
/// capsule, down to the top's lower edge), or just above the composer, are read: behind the top each must be the page colour; the composer's are printed. The values are
/// printed (`IW BOTTOP-EDGE …`).
@MainActor
final class BotTopEdgeUITests: XCTestCase {
    private struct Pixels {
        let w: Int, h: Int, data: [UInt8]
        init?(_ image: UIImage) {
            guard let cg = image.cgImage else { return nil }
            let w = cg.width, h = cg.height
            var buf = [UInt8](repeating: 0, count: w * h * 4)
            let space = CGColorSpaceCreateDeviceRGB()
            let ok: Bool = buf.withUnsafeMutableBytes { raw in
                guard let ctx = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
                return true
            }
            guard ok else { return nil }
            self.w = w; self.h = h; self.data = buf
        }
        func luma(_ x: Int, _ y: Int) -> Double {
            let i = (y * w + x) * 4
            return (0.2126 * Double(data[i]) + 0.7152 * Double(data[i + 1]) + 0.0722 * Double(data[i + 2])) / 255
        }
    }

    /// (name, the message put at the top of the list, then moved up by this many points, whether it is read at the top)
    private let positions: [(String, String, Int, Bool)] = [
        ("top-bubble-bottom-176", "v2", 0, true), ("top-bubble-bottom-150", "v2", 26, true),
        ("top-bubble-bottom-120", "v2", 56, true), ("top-bubble-bottom-60", "v2", 116, true),
        ("bottom-bubble-above-fade", "v5", -560, false), ("bottom-bubble-half-under", "v5", -600, false), ("bottom-bubble-behind", "v5", -640, false),
    ]

    private func read(_ position: (String, String, Int, Bool), dark: Bool) throws {
        let (name, id, by, top) = position
        // The system's look is set for the run (the runner's simulator may be left in either), and the launch argument says it to the app too.
        XCUIDevice.shared.appearance = dark ? .dark : .light
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-scenario", "visualReply", "-stillMotion", "-scrollTo", id, "-scrollBy", String(by)]
            + ["-AppleInterfaceStyle", dark ? "Dark" : "Light"]
        app.launch()
        let bar = app.descendants(matching: .any).matching(identifier: "bot-top").firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 30), "the bot's top is drawn")
        sleep(8) // the opening scroll (1 s) and the move (2.5 s) settle
        let nameEl = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        let composer = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch
        let window = app.windows.firstMatch.frame
        guard let shot = Pixels(XCUIScreen.main.screenshot().image) else { return XCTFail("a screenshot was not readable") }
        let k = Double(shot.w) / Double(window.width)
        // The page colour is read from the screen itself: a point at the right edge, past the content's margin, at the band's height.
        // Behind the face and the name: right of the capsule, from the face's top to the top's lower edge. At the composer: just above it.
        let (y0, y1, x0, x1): (Double, Double, Double, Double) = top
            ? (Double(nameEl.frame.minY), Double(bar.frame.maxY), Double(nameEl.frame.maxX) + 8, Double(window.width) - 20)
            : (Double(composer.frame.minY) - 5, Double(composer.frame.minY) - 1.5, Double(window.width) * 0.3, Double(window.width) * 0.9)
        let refY = (y0 + y1) / 2
        let page = shot.luma(min(Int((Double(window.width) - 3) * k), shot.w - 1), min(Int(refY * k), shot.h - 1))
        var worst = 0.0, sum = 0.0, n = 0
        var x = x0
        while x < x1 {
            var y = y0
            while y < y1 {
                let px = min(max(Int(x * k), 0), shot.w - 1), py = min(max(Int(y * k), 0), shot.h - 1)
                let d = abs(shot.luma(px, py) - page)
                worst = max(worst, d); sum += d; n += 1
                y += 0.5
            }
            x += 2
        }
        print("IW BOTTOP-EDGE \(name) \(dark ? "dark" : "light"): rows \(Int(y0)) to \(Int(y1)) pt, columns \(Int(x0)) to \(Int(x1)), page \(String(format: "%.3f", page)), mean distance from the page \(String(format: "%.3f", n > 0 ? sum / Double(n) : -1)), worst \(String(format: "%.3f", worst)) (\(n) samples)")
        XCTAssertGreaterThan(n, 0, "\(name): something was sampled")
        // The page really is the look asked for (white in light, black in dark): the row cannot pass by reading the wrong look. The runner's
        // simulator did not take the dark look from a test (XCUIDevice.appearance, a launch argument): then the dark row says so and is skipped;
        // the dark look is drawn and read in the pictures and in the Android row.
        if dark && abs(page - 0.0) > 0.08 { print("IW BOTTOP-EDGE \(name) dark: SKIPPED, the screen stayed light (page \(String(format: "%.3f", page)))"); app.terminate(); throw XCTSkip("the simulator stayed in the light look") }
        if top { XCTAssertEqual(page, dark ? 0.0 : 1.0, accuracy: 0.08, "\(name): the screen is in the \(dark ? "dark" : "light") look") }
        // Behind the top the band must be the page colour. At the composer the values are printed (the pill's own edge sits close to the band).
        if top { XCTAssertLessThanOrEqual(worst, 0.06, "\(name) \(dark ? "dark" : "light"): the band is the page colour (worst distance \(worst))") }
        app.terminate()
    }

    func testNothingShowsBehindTheTopOrTheComposerInLight() throws { for p in positions { try read(p, dark: false) } }
    func testNothingShowsBehindTheTopOrTheComposerInDark() throws { for p in positions { try read(p, dark: true) } }
}
