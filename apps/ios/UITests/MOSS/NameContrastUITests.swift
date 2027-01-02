import XCTest

/// The check that measures the bot's name in the bar when the system's own fails it (`NameContrast`): what reads passes, what doesn't is red.
@MainActor
final class NameContrastUITests: XCTestCase {
    private func launch(_ args: [String], dark: Bool, size: String?) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = args + ["-stillMotion"] + (dark ? ["-dark"] : []) + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
        app.launch()
        return app
    }
    private func every(_ check: (Bool, String?, String) -> Void) {
        for dark in [false, true] { for size in [nil, AuditRunner.largest] { check(dark, size, "\(dark ? "dark" : "light"), \(size == nil ? "normal" : "largest")") } }
    }
    private func sample(_ way: String, dark: Bool, size: String?, _ tag: String) -> NameContrast? {
        let app = launch(["-screen", "home", "-scenario", "quiet", "-settingsTab", "audit-name-\(way)"], dark: dark, size: size)
        let name = app.staticTexts["Alpha"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 30))
        AuditRunner.settle(app, name: way, size: size)
        let image = XCUIScreen.main.screenshot().image, read = NameContrast.read("Alpha", in: name.frame, size: size, of: image)
        print("IW NAME \(way), \(tag): \(read?.words ?? "the letters weren't found")")
        NameContrast.keep(read, "\(way) \(tag)", of: image, in: self)
        app.terminate()
        return read
    }

    func testANameOnPlainGroundReads() {
        continueAfterFailure = true
        every { dark, size, tag in XCTAssertGreaterThan(sample("clear", dark: dark, size: size, tag)?.worst ?? 0, 15, tag) }
    }
    func testAPaleNameIsRed() {
        continueAfterFailure = true
        every { dark, size, tag in
            guard let read = sample("pale", dark: dark, size: size, tag) else { return XCTFail("its letters are found, \(tag)") }
            XCTAssertLessThan(read.worst, NameContrast.needed, tag)
        }
    }
    func testALineOfTheChatBehindTheLettersIsRed() {
        continueAfterFailure = true
        every { dark, size, tag in
            guard let read = sample("line", dark: dark, size: size, tag) else { return XCTFail("its letters are found, \(tag)") }
            XCTAssertLessThan(read.worst, NameContrast.needed, tag)
        }
    }
    /// The whole way through: the system's check fails the pale name, the measurement agrees, and the audit is red.
    func testTheAuditStaysRedForAPaleName() throws {
        let options = XCTExpectedFailure.Options()
        options.issueMatcher = { $0.compactDescription.contains("Contrast failed twice on audit-name-pale, default: Alpha") }
        try XCTExpectFailure("the audit must find it", options: options) {
            _ = try AuditRunner.run(bundleID: "com.waifucave.moss.ios", scene: ("audit-name-pale", ["-screen", "home", "-scenario", "quiet", "-settingsTab", "audit-name-pale"]), size: nil, in: self)
        }
    }
    /// The bar itself, over a busy chat, whatever the system's check says of it. `look`: the bot's face there (its colour, material and shape).
    private func bar(_ look: String? = nil, dark: Bool, size: String?, _ tag: String) {
        let app = launch(["-screen", "conversation", "-scenario", "appAccess", "-moreOptions", "-draft", "A short note"] + (look.map { ["-alphaLook", $0] } ?? []), dark: dark, size: size)
        let bar = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        if let look { XCTAssertTrue((bar.value as? String ?? "").hasPrefix(look.components(separatedBy: ",")[0]), "the face wears \(look)") }
        AuditRunner.settle(app, name: "bar", size: size)
        let image = XCUIScreen.main.screenshot().image, frame = bar.frame
        // The face is its upper part.
        let read = NameContrast.read(bar.label, in: CGRect(x: frame.minX, y: frame.minY + 40, width: frame.width, height: frame.height - 40), somewhere: true, size: size, of: image)
        print("IW NAME bar, \(tag): \(read?.words ?? "the letters weren't found") (bar \(frame))")
        NameContrast.keep(read, "bar \(tag)", of: image, in: self)
        if look != nil { AuditRunner.printPart("bar-\(tag)".replacingOccurrences(of: ",", with: "").replacingOccurrences(of: " ", with: "-"), frame.insetBy(dx: -24, dy: -4), of: image) }
        XCTAssertGreaterThanOrEqual(read?.worst ?? 0, NameContrast.needed, tag)
        app.terminate()
    }
    func testTheNameInTheBarReadsOverABusyChat() {
        continueAfterFailure = true
        every { dark, size, tag in bar(dark: dark, size: size, tag) }
    }

    /// The face shows through the glass behind its name: every colour a face can have. (A colour of one's own lies between these; next to white or black it is the neutral one.)
    private static let colours = ["ink", "gold", "coral", "sky", "mint", "violet", "lagoon", "lime", "orchid", "ember", "iris"]
    func testTheNameReadsBeforeEveryFaceColourInTheDark() {
        continueAfterFailure = true
        executionTimeAllowance = 480
        for colour in Self.colours { bar(colour, dark: true, size: nil, "dark, \(colour)") }
        bar("ink", dark: true, size: AuditRunner.largest, "dark, largest, ink")
    }
    func testTheNameReadsBeforeEveryFaceColourInTheLight() {
        continueAfterFailure = true
        executionTimeAllowance = 480
        for colour in Self.colours { bar(colour, dark: false, size: nil, "light, \(colour)") }
        bar("ink", dark: false, size: AuditRunner.largest, "light, largest, ink")
    }
    /// The white face is the brightest in the dark: in every material, and in every shape, since each ends elsewhere under the name.
    func testTheNameReadsBeforeEveryMaterial() {
        continueAfterFailure = true
        for material in ["glow", "clay", "glass", "fold"] { bar("ink,\(material)", dark: true, size: nil, "dark, ink, \(material)") }
    }
    func testTheNameReadsBeforeEveryShape() {
        continueAfterFailure = true
        for shape in ["ball", "dome", "bowl", "pill", "loaf", "tile", "peak", "gem", "cup"] { bar("ink,flat,\(shape)", dark: true, size: nil, "dark, ink, \(shape)") }
    }
    /// The iPad's bar over a busy chat, its messages lying under it, as on the iPhone: upright, beside the sidebar, and on its side.
    func testOnTheIPad() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "only on an iPad")
        over(["-scenario", "visualReply", "-scrollTo", "v3"], "busy", [("ink", true, false, "0"), ("ink,flat,tile", true, false, "30"), ("ink,flat,tile", true, true, "0"), ("ink,flat,tile", true, true, "30"), ("coral", true, false, "30"),
            ("ink", false, false, "0"), ("coral", false, false, "30"), ("coral", false, true, "0")])
    }
    /// The person's own bubble wears the bot's colour: white in the dark and black in the light, the hardest ground its name can have.
    func testOverThePersonsOwnLongMessages() {
        let pad = UIDevice.current.userInterfaceIdiom == .pad
        over(["-scenario", "longSaid", "-scrollTo", "l15"], "own", covered: true, [("ink", true, false, "0"), ("ink", true, false, "40"), ("ink,flat,tile", true, pad, "20"), ("gold", true, false, "20"), ("iris", true, false, "20"),
            ("ink", false, false, "0"), ("ink", false, false, "40"), ("ink", false, pad, "20"), ("iris", false, false, "20")])
    }
    private func over(_ chat: [String], _ name: String, covered: Bool = false, _ looks: [(look: String, dark: Bool, turned: Bool, by: String)]) {
        continueAfterFailure = true
        executionTimeAllowance = 480
        for (look, dark, turned, by) in looks {
            let tag = "\(name) \(dark ? "dark" : "light") \(look.replacingOccurrences(of: ",", with: " "))\(turned ? " turned" : "") \(by)"
            XCUIDevice.shared.orientation = .portrait
            let app = launch(["-screen", "conversation"] + chat + ["-scrollBy", by, "-draft", "A short note", "-alphaLook", look], dark: dark, size: nil)
            let bar = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
            XCTAssertTrue(bar.waitForExistence(timeout: 60), tag)
            if turned { XCUIDevice.shared.orientation = .landscapeLeft; Thread.sleep(forTimeInterval: 3) }
            AuditRunner.settle(app, name: "bar", size: nil)
            let image = upright(XCUIScreen.main.screenshot().image, turned: turned), frame = bar.frame
            let read = NameContrast.read(bar.label, in: CGRect(x: frame.minX, y: frame.minY + 40, width: frame.width, height: frame.height - 40), somewhere: true, size: nil, of: image)
            // It counts only where a message lies beside the name, and so under it.
            if covered { XCTAssertGreaterThan(offThePage(CGRect(x: frame.minX - 14, y: frame.maxY - 30, width: 2, height: 24), of: image, dark: dark), 60, "a message lies there, \(tag)") }
            print("IW NAME bar, \(tag): \(read?.words ?? "the letters weren't found") (bar \(frame), picture \(image.size))")
            AuditRunner.printPart("bar-" + tag.replacingOccurrences(of: " ", with: "-"), frame.insetBy(dx: -90, dy: -30), of: image)
            XCTAssertGreaterThanOrEqual(read?.worst ?? 0, NameContrast.needed, tag)
            app.terminate()
        }
    }
    /// How far the farthest spot of a part is from the bare page, 0 to 255.
    private func offThePage(_ part: CGRect, of image: UIImage, dark: Bool) -> Int {
        let w = Int(part.width), h = Int(part.height)
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        guard let c = CGContext(data: &bytes, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 0 }
        c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)
        UIGraphicsPushContext(c); image.draw(at: CGPoint(x: -part.minX, y: -part.minY)); UIGraphicsPopContext()
        return stride(from: 0, to: bytes.count, by: 4).flatMap { bytes[$0..<$0 + 3] }.map { dark ? Int($0) : 255 - Int($0) }.max() ?? 0
    }
    /// A turned iPad's picture comes as the panel holds it.
    private func upright(_ image: UIImage, turned: Bool) -> UIImage {
        guard turned, let cg = image.cgImage, cg.width < cg.height else { return image }
        let s = image.scale, w = CGFloat(cg.width), h = CGFloat(cg.height), format = UIGraphicsImageRendererFormat(); format.scale = s
        return UIGraphicsImageRenderer(size: CGSize(width: h / s, height: w / s), format: format).image { c in
            c.cgContext.translateBy(x: 0, y: w / s); c.cgContext.rotate(by: -.pi / 2)
            UIImage(cgImage: cg, scale: s, orientation: .up).draw(in: CGRect(x: 0, y: 0, width: w / s, height: h / s))
        }
    }
}
