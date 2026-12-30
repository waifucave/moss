import XCTest

/// The app a person runs, on the runner's engine: a bot that has the repository's figure shows her at the top of its chat, a 2D one and a 3D one, drawn by
/// the page the environment brings. The app was paired by `ConnectorPageOnEngineUITests`, which runs before.
@MainActor
final class CharacterOnEngineUITests: XCTestCase {
    /// How many clearly different colours stand in the middle of the circle at the top of `title` (its first 64 points), each in more than a few pixels.
    static func colours(in image: UIImage, circle title: CGRect) throws -> Int {
        let picture = try XCTUnwrap(image.cgImage), scale = CGFloat(picture.width) / UIScreen.main.bounds.width
        let middle = CGRect(x: title.midX - 20, y: title.minY + 8, width: 40, height: 40).applying(.init(scaleX: scale, y: scale)).integral
        let part = try XCTUnwrap(picture.cropping(to: middle)), side = 80
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        let drawn = CGContext(data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        try XCTUnwrap(drawn).draw(part, in: CGRect(x: 0, y: 0, width: side, height: side))
        var seen: [Int: Int] = [:]
        for i in stride(from: 0, to: pixels.count, by: 4) { seen[Int(pixels[i] >> 5) << 6 | Int(pixels[i + 1] >> 5) << 3 | Int(pixels[i + 2] >> 5), default: 0] += 1 }
        print("IW character: \(seen.values.filter { $0 > 20 }.count) colours in the circle")
        return seen.values.filter { $0 > 20 }.count
    }

    /// The pixels of a place on the screen.
    static func part(_ image: UIImage, _ place: CGRect) throws -> Data {
        let picture = try XCTUnwrap(image.cgImage), scale = CGFloat(picture.width) / UIScreen.main.bounds.width
        let cut = try XCTUnwrap(picture.cropping(to: place.applying(.init(scaleX: scale, y: scale)).integral))
        return try XCTUnwrap(UIImage(cgImage: cut).pngData())
    }
    /// Whether the chat's ground is dark: the left edge, halfway down the picture's upper half.
    static func isDark(_ image: UIImage) throws -> Bool {
        let picture = try XCTUnwrap(image.cgImage), part = try XCTUnwrap(picture.cropping(to: CGRect(x: 4, y: picture.height / 4, width: 4, height: 4)))
        var pixel = [UInt8](repeating: 0, count: 4)
        let drawn = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        try XCTUnwrap(drawn).draw(part, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return Int(pixel[0]) + Int(pixel[1]) + Int(pixel[2]) < 200
    }

    func testABotsCharacterStandsAtTheTopOfItsChat() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let bot = try await harness.run("makeBot", ["name": "Alpha"]) as? [String: Any], id = try XCTUnwrap(bot?["id"] as? String)
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios"), top = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        func open(_ figure: String?, says: String, picture: String, dark: Bool = false, largest: Bool = false) async throws {
            _ = try await harness.run("giveCharacter", figure.map { ["bot": id, "figure": $0] } ?? ["bot": id])
            app.terminate()
            _ = try await harness.run("appearance", ["dark": dark])
            app.launchArguments = largest ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
            app.launch()
            XCTAssertTrue(top.waitForExistence(timeout: 90), app.debugDescription)
            let stands = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", says), object: top)
            if figure != nil { XCTAssertEqual(XCTWaiter().wait(for: [stands], timeout: 120), .completed, "she didn't come: \(String(describing: top.value))") }
            else { try await Task.sleep(for: .seconds(4)); XCTAssertNotEqual(top.value as? String, says) }
            try await Task.sleep(for: .seconds(1))
            let screen = XCUIScreen.main.screenshot()
            // What a person sees, not what the page says of itself: her picture in the circle, never the empty ground of it.
            XCTAssertEqual(try Self.isDark(screen.image), dark, "\(picture) isn't in its colours")
            if figure != nil { XCTAssertGreaterThanOrEqual(try Self.colours(in: screen.image, circle: top.frame), 4, "the circle of \(picture) is empty") }
            try screen.pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-engine-character-\(picture).png"), options: .atomic)
            print("IW character: \(picture)")
        }
        /// Her row in the side panel shows the same drawing, and it moves.
        func inThePanel(_ picture: String) async throws {
            app.buttons["drawer-open"].firstMatch.tap()
            let row = app.descendants(matching: .any).matching(identifier: "rail-bot-" + id).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 20), app.debugDescription)
            try await Task.sleep(for: .seconds(2))
            let screen = XCUIScreen.main.screenshot(), circle = CGRect(x: row.frame.midX - 20, y: row.frame.midY - 20, width: 40, height: 40)
            XCTAssertGreaterThanOrEqual(try Self.colours(in: screen.image, circle: row.frame), 4, "her circle in the panel is empty")
            try screen.pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-engine-character-\(picture).png"), options: .atomic)
            let first = try Self.part(screen.image, circle)
            var moved = false
            for _ in 0..<30 where !moved { try await Task.sleep(for: .milliseconds(500)); moved = try Self.part(XCUIScreen.main.screenshot().image, circle) != first }
            XCTAssertTrue(moved, "she doesn't move in the panel")
            print("IW character: \(picture), moves: \(moved)")
        }
        try await open(nil, says: "MOSS", picture: "none-light")
        try await open("alpha", says: "MOSS", picture: "2d-light")
        try await inThePanel("2d-panel-light")
        try await open("alpha", says: "MOSS", picture: "2d-dark", dark: true)
        try await open("alpha-vrm", says: "MOSS (3D)", picture: "3d-light")
        try await inThePanel("3d-panel-light")
        try await open("alpha-vrm", says: "MOSS (3D)", picture: "3d-largest-dark", dark: true, largest: true)
    }
}
