import XCTest

/// A bot's conversation reads right up to its top and its composer: nothing of ours is drawn below the top's frame or above the
/// composer's (the system's soft scroll edge effect softens only what passes under them, as in Messages). Ordinary rows:
/// at rest from the top, the first message starts right below the top; a user's bubble (Alpha's coral in both appearances) put right
/// below the top reads at full contrast there; at rest at the end, the last message ends above the composer, close to it, and
/// reads at full contrast. The values are printed (`IW EDGES …`).
@MainActor
final class BotTopEdgeUITests: XCTestCase {
    struct Pixels {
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
        // Alpha's pinned face colour from the light and dark palettes. Check all
        // three channels so a neutral bubble of similar brightness fails too.
        func isCoral(_ x: Int, _ y: Int, dark: Bool) -> Bool {
            let i = (min(max(y, 0), h - 1) * w + min(max(x, 0), w - 1)) * 4
            // (The person's bubble keeps one colour in both looks since 2026-12-24.)
            let rgb = [236, 66, 30]
            return rgb.indices.allSatisfy { abs(Int(data[i + $0]) - rgb[$0]) <= 18 }
        }
        func redness(_ x: Int, _ y: Int) -> Double {
            let i = (min(max(y, 0), h - 1) * w + min(max(x, 0), w - 1)) * 4
            return Double(data[i]) - Double(data[i + 1])
        }
        func luma(_ x: Int, _ y: Int) -> Double {
            let i = (min(max(y, 0), h - 1) * w + min(max(x, 0), w - 1)) * 4
            return (0.2126 * Double(data[i]) + 0.7152 * Double(data[i + 1]) + 0.0722 * Double(data[i + 2])) / 255
        }
    }

    private func launch(_ args: [String], dark: Bool) -> XCUIApplication {
        // The dark look is the app's own (`-dark`): a simulator driven by a UI test cannot be switched from outside.
        XCUIDevice.shared.appearance = .light
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", "conversation", "-stillMotion"] + args + (dark ? ["-dark"] : [])
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
        XCTAssertTrue(app.scrollViews["conversation-transcript"].firstMatch.waitForExistence(timeout: 30))
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// The accessibility frame survives an empty Canvas. Sample Alpha's actual silhouette and name.
    func testFaceAndNameSurviveKeyboardAndScroll() throws {
        for dark in [false, true] {
            for keyboard in [false, true] {
                let args = keyboard ? ["-scenario", "quiet", "-focus"] : ["-scenario", "visualReply", "-scrollTo", "v3"]
                let app = launch(args, dark: dark)
                let target = keyboard ? app.keyboards.firstMatch : app.buttons["jump-to-end"]
                XCTAssertTrue(target.waitForExistence(timeout: 15))
                let name = element(app, "bot-top-name")
                XCTAssertEqual(name.label, "Alpha")
                let centre = app.buttons["drawer-open"].frame
                let shot = XCUIScreen.main.screenshot()
                let image = try XCTUnwrap(Pixels(shot.image))
                let scale = CGFloat(image.w) / app.windows.firstMatch.frame.width
                let title = name.frame
                var coral = 0
                var words = [Double]()
                for dx in -18...18 {
                    for dy in -16...16 {
                        let column = Int((title.midX + CGFloat(dx)) * scale)
                        if image.redness(column, Int((centre.midY + CGFloat(dy)) * scale)) > 95 { coral += 1 }
                        words.append(image.luma(column, Int((title.maxY - 16 + CGFloat(dy)) * scale)))
                    }
                }
                print("IW header pixels dark=\(dark) keyboard=\(keyboard) coral=\(coral)")
                let attachment = XCTAttachment(screenshot: shot)
                attachment.lifetime = .keepAlways
                add(attachment)
                XCTAssertGreaterThan(coral, 500)
                XCTAssertGreaterThan((words.max() ?? 0) - (words.min() ?? 0), 0.4)
                app.terminate()
            }
        }
    }

    /// What the conversation shows (every element with a label: a time, a message, a card's parts), top to bottom.
    private func messages(_ app: XCUIApplication) -> [CGRect] {
        let scroll = app.scrollViews["conversation-transcript"].firstMatch.frame
        let q = app.scrollViews["conversation-transcript"].firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label != ''"))
        return q.allElementsBoundByIndex.map(\.frame).filter { $0.height > 4 && $0.height < scroll.height - 20 }.sorted { $0.minY < $1.minY }
    }

    func testAtRestTheFirstMessageStartsRightBelowTheTop() {
        let app = launch(["-scrollTop"], dark: false)
        let bar = element(app, "bot-top")
        XCTAssertTrue(bar.waitForExistence(timeout: 30), "the bot's top is drawn")
        sleep(4)
        let first = messages(app).first(where: { $0.maxY > bar.frame.maxY })
        let gap = (first?.minY ?? .infinity) - bar.frame.maxY
        print("IW EDGES first-below-top: top ends \(bar.frame.maxY), first message starts \(first?.minY ?? -1), gap \(gap)")
        XCTAssertGreaterThanOrEqual(gap, -0.5, "the first message starts below the top")
        XCTAssertLessThanOrEqual(gap, 16, "nothing is kept clear below the top: the first message starts right below it (gap \(gap) pt)")
        // The first bubble there (the person's "Can you ship the docs fix tonight?", coral in light) reads at full contrast in its
        // top rows: nothing of ours (a band, a fade) is drawn over it.
        let bubble = app.scrollViews["conversation-transcript"].firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You:'"))
            .allElementsBoundByIndex.map(\.frame).filter { $0.minY >= bar.frame.maxY - 0.5 }.min(by: { $0.minY < $1.minY })
        XCTAssertNotNil(bubble, "the first bubble is drawn below the top")
        if let b = bubble, let shot = Pixels(XCUIScreen.main.screenshot().image) {
            let width = Double(app.windows.firstMatch.frame.width), k = Double(shot.w) / width
            let page = shot.luma(Int((width - 3) * k), Int(b.midY * k))
            var coral = 0, count = 0
            var y = b.minY + 1
            while y < min(b.minY + 8, b.maxY) {
                var x = b.minX + 10
                while x < b.maxX - 10 {
                    if shot.isCoral(Int(x * k), Int(y * k), dark: false) { coral += 1 }
                    count += 1
                    x += 1
                }
                y += 0.5
            }
            print("IW EDGES first-contrast: page \(page), coral samples \(coral)/\(count)")
            XCTAssertGreaterThanOrEqual(Double(coral) / Double(max(1, count)), 0.6, "the first bubble keeps its full face colour")
        }
        app.terminate()
    }

    func testAtRestAtTheEndTheLastMessageEndsRightAboveTheComposer() {
        for dark in [false, true] {
            let app = launch([], dark: dark)
            let composer = element(app, "chrome-composer")
            XCTAssertTrue(composer.waitForExistence(timeout: 30), "the composer is drawn")
            sleep(4)
            let c = composer.frame
            let last = messages(app).filter { $0.minY < c.minY }.max(by: { $0.maxY < $1.maxY })
            let gap = c.minY - (last?.maxY ?? -.infinity)
            print("IW EDGES last-above-composer \(dark ? "dark" : "light"): composer starts \(c.minY), last message ends \(last?.maxY ?? -1), gap \(gap)")
            XCTAssertGreaterThanOrEqual(gap, -0.5, "the last message is never under the composer")
            XCTAssertLessThanOrEqual(gap, 16, "nothing is kept clear above the composer (gap \(gap) pt)")
            // The last message's last text reads at full contrast: its lowest text element that is not a button's label (a card's
            // muted Deny is not its text), read inside that element's own frame.
            let buttons = app.buttons.allElementsBoundByIndex.map(\.frame)
            // (The lowest element above the composer can be a card's button itself, so the text is looked for in the whole
            // conversation: its lowest text above the composer that is not in a button.)
            let scroll = app.scrollViews["conversation-transcript"].firstMatch.frame
            let text = app.scrollViews["conversation-transcript"].firstMatch.descendants(matching: .staticText).allElementsBoundByIndex.map(\.frame)
                .filter { f in
                    f.height > 4 && f.minY >= scroll.minY && f.maxY <= c.minY + 0.5
                        && !buttons.contains { $0.contains(CGPoint(x: f.midX, y: f.midY)) }
                }
                .max(by: { $0.maxY < $1.maxY })
            XCTAssertNotNil(text, "the last message has text")
            if let text, let last, let shot = Pixels(XCUIScreen.main.screenshot().image) {
                let k = Double(shot.w) / Double(app.windows.firstMatch.frame.width)
                let page = shot.luma(Int((Double(app.windows.firstMatch.frame.width) - 3) * k), Int((last.midY) * k))
                var far = 0.0
                var y = text.minY
                while y < text.maxY { var x = text.minX; while x < text.maxX { far = max(far, abs(shot.luma(Int(x * k), Int(y * k)) - page)); x += 0.5 }; y += 0.5 }
                // Full contrast: at least 60% of what the quietest text colour (secondary label: #8A8A8E in light, #8D8D93 in dark,
                // over the page) gives; a small caption's smoothed glyphs reach about 75%, and the old fade left about 1%.
                let need = 0.6 * abs((dark ? 141.0 : 138.0) / 255 - page)
                print("IW EDGES last-contrast \(dark ? "dark" : "light"): last text \(text.minY)-\(text.maxY), page \(String(format: "%.3f", page)), farthest from the page \(String(format: "%.3f", far)), needed \(String(format: "%.3f", need))")
                XCTAssertGreaterThanOrEqual(far, need, "the last message's last text reads at full contrast")
            }
            app.terminate()
        }
    }

    /// A user's bubble put right below the top (`-scrollTo v2`): its first rows below the top's frame are the bubble's own colour.
    private func bubbleBelowTheTop(dark: Bool) {
        // v3 is the person's "And split the dinner bill?": scrolled to the top it sits right below the bar (v2 is the bot's reply).
        let app = launch(["-scenario", "visualReply", "-scrollTo", "v3"], dark: dark)
        let bar = element(app, "bot-top")
        XCTAssertTrue(bar.waitForExistence(timeout: 30), "the bot's top is drawn")
        // Wait for v3 itself, including the final scroll offset after chart layout.
        let target = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: And split the dinner bill?'")).firstMatch
        let deadline = Date().addingTimeInterval(30)
        var settled: CGRect?
        var previous: CGRect?
        while Date() < deadline {
            if target.exists {
                let frame = target.frame
                let edge = bar.frame.maxY
                if frame.maxY > edge + 14 && frame.minY < edge + 40 && frame.minY >= edge - 4 {
                    if previous == frame { settled = frame; break }
                    previous = frame
                } else { previous = nil }
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        let edge = bar.frame.maxY
        guard let b = settled else {
            let all = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You:'")).allElementsBoundByIndex.map(\.frame)
            print("IW EDGES bubble-below-top \(dark ? "dark" : "light"): top ends \(edge), the person's bubbles \(all.map { "\(Int($0.minY))-\(Int($0.maxY))" })")
            return XCTFail("a bubble sits right below the top")
        }
        guard let shot = Pixels(XCUIScreen.main.screenshot().image) else { return XCTFail("a screenshot was not readable") }
        let k = Double(shot.w) / Double(app.windows.firstMatch.frame.width)
        let y0 = max(b.minY, edge) + 2, y1 = y0 + 8
        var near = 0, n = 0
        var x = b.minX + 8
        while x < b.maxX - 8 { var y = y0; while y < y1 { if shot.isCoral(Int(x * k), Int(y * k), dark: dark) { near += 1 }; n += 1; y += 1 }; x += 2 }
        let share = n > 0 ? Double(near) / Double(n) : 0
        print("IW EDGES bubble-below-top \(dark ? "dark" : "light"): top ends \(edge), bubble \(b.minY) to \(b.maxY), rows \(Int(y0)) to \(Int(y1)), share at the bubble's colour \(String(format: "%.2f", share)) (\(n) samples)")
        XCTAssertGreaterThanOrEqual(share, 0.6, "right below the top the bubble is its own colour: nothing is drawn over it")
        app.terminate()
    }

    /// Both samples fit on one line at the 71% outgoing cap. A device caption would add a line.
    func testAMessageSaysNotWhichDeviceItCameFrom() {
        let app = launch(["-scenario", "seenSpacing", "-scrollTop"], dark: false)
        let here = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'You: Save the outline'")).firstMatch
        let laptop = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'You: Keep both drafts'")).firstMatch
        XCTAssertTrue(here.waitForExistence(timeout: 30) && laptop.waitForExistence(timeout: 10), "both messages are drawn")
        print("IW EDGES from-line: here \(here.frame.height) pt, from the laptop \(laptop.frame.height) pt")
        XCTAssertEqual(laptop.frame.height, here.frame.height, accuracy: 3, "a message from another device shows no \"from\" line")
        app.terminate()
    }

    func testABubbleRightBelowTheTopReadsAtFullContrastInLight() { bubbleBelowTheTop(dark: false) }
    func testABubbleRightBelowTheTopReadsAtFullContrastInDark() { bubbleBelowTheTop(dark: true) }
}
