import XCTest

/// Where MOSS Code's parts stand on the real screen, in points.
@MainActor
final class CodeMeasuresUITests: XCTestCase {
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        return app
    }

    func testCopyAndShareStandCloseAndEachKeepsItsWholeTouch() {
        let app = launch(["-screen", "session", "-open", "c1", "-scenario", "codeLayout"])
        let copy = app.buttons["Copy answer"], share = app.buttons["Share answer"]
        XCTAssertTrue(copy.waitForExistence(timeout: 30))
        print("IW answer marks \(copy.frame) \(share.frame)")
        for one in [copy, share] {
            XCTAssertGreaterThanOrEqual(one.frame.width, 43.9)
            XCTAssertGreaterThanOrEqual(one.frame.height, 43.9)
            XCTAssertTrue(one.isHittable)
        }
        // Each drawing lies three points from the edge the two share.
        XCTAssertEqual(copy.frame.maxX, share.frame.minX, accuracy: 0.5)
        XCTAssertGreaterThanOrEqual(copy.frame.minX, 0)
        XCTAssertEqual(copy.frame.maxX, 45, accuracy: 1)
    }

    /// The three dots at a session's top are drawn as strongly as the side panel's button at its other end, and each is whole.
    func testTheDotsOfMoreAreAsStrongAsTheButtonBesideThem() throws {
        for dark in [false, true] {
            let app = launch(["-screen", "session", "-open", "c1", "-scenario", "codeLayout"] + (dark ? ["-dark"] : []))
            let more = app.descendants(matching: .any).matching(identifier: "session-more").firstMatch, panel = app.buttons["sidebar-open"].firstMatch
            XCTAssertTrue(more.waitForExistence(timeout: 30))
            XCTAssertTrue(panel.waitForExistence(timeout: 10))
            let screen = XCUIScreen.main.screenshot().image
            func around(_ element: XCUIElement, _ side: CGFloat) -> CGRect { CGRect(x: element.frame.midX - side / 2, y: element.frame.midY - side / 2, width: side, height: side) }
            let dots = try strength(screen, around(more, 24)), beside = try strength(screen, around(panel, 24))
            // The middle dot is four points across: its innermost point, against the ground of the same button.
            let middle = try strength(screen, around(more, 24), inner: 1)
            print("IW dots \(dark ? "dark" : "light"): \(dots), their middle \(middle), the button beside them \(beside)")
            XCTAssertGreaterThan(beside, 120, "the button beside them is on the screen")
            XCTAssertGreaterThanOrEqual(dots, beside * 0.9)
            XCTAssertGreaterThanOrEqual(middle, beside * 0.9, "a dot with a hole or a dim middle")
            app.terminate()
        }
    }

    /// How far a drawing stands from its ground, 0 to 255: the furthest point of `box`, or the faintest one of the `inner` points at its middle.
    private func strength(_ image: UIImage, _ box: CGRect, inner: CGFloat? = nil) throws -> Double {
        let cg = try XCTUnwrap(image.cgImage), scale = CGFloat(cg.width) / image.size.width
        let part = try XCTUnwrap(cg.cropping(to: box.applying(CGAffineTransform(scaleX: scale, y: scale)).integral)), w = part.width, h = part.height
        var grey = [UInt8](repeating: 0, count: w * h)
        try grey.withUnsafeMutableBytes { raw in
            let context = try XCTUnwrap(CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
            context.draw(part, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        let ground = Double(grey[0])
        guard let inner else { return grey.map { abs(Double($0) - ground) }.max() ?? 0 }
        let half = max(1, Int(inner * scale / 2))
        return (h / 2 - half..<h / 2 + half).flatMap { y in (w / 2 - half..<w / 2 + half).map { x in abs(Double(grey[y * w + x]) - ground) } }.min() ?? 0
    }

    /// The side panel's list and the Environments page are one list: the same chips, rows and marks.
    func testTheTwoListsOfSessionsStandAlike() {
        var tops: [CGFloat] = []
        for (screen, row) in [("sessions", "list-row"), ("environments", "environment-c2")] {
            let app = launch(["-screen", screen, "-scenario", "codeLayout"])
            let all = app.buttons["All"].firstMatch
            XCTAssertTrue(all.waitForExistence(timeout: 30))
            let bar = app.navigationBars.firstMatch.frame
            print("IW \(screen) bar \(bar) all \(all.frame)")
            XCTAssertEqual(all.frame.minX, 24, accuracy: 1)
            XCTAssertEqual(all.frame.height, 44, accuracy: 1)
            tops.append(all.frame.minY)
            let one = app.descendants(matching: .any).matching(identifier: row).firstMatch
            XCTAssertTrue(one.waitForExistence(timeout: 10))
            print("IW \(screen) row \(one.frame)")
            XCTAssertEqual(one.frame.minX, 24, accuracy: 1)
            XCTAssertEqual(one.frame.height, 52, accuracy: 1)
            app.terminate()
        }
        XCTAssertEqual(tops[0], tops[1], accuracy: 1)
    }
}
