import XCTest

/// The app a person runs, on the runner's engine: a bot that has the repository's figure shows her at the top of its chat, a 2D one and a 3D one, drawn by
/// the page the environment brings. The app was paired by `ConnectorPageOnEngineUITests`, which runs before.
@MainActor
final class CharacterOnEngineUITests: XCTestCase {
    func testABotsCharacterStandsAtTheTopOfItsChat() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        let harness = Harness()
        try await harness.open()
        defer { harness.close(); XCUIDevice.shared.appearance = .light }
        let bot = try await harness.run("makeBot", ["name": "Alpha"]) as? [String: Any], id = try XCTUnwrap(bot?["id"] as? String)
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios"), top = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        func open(_ figure: String?, says: String, picture: String, dark: Bool = false, largest: Bool = false) async throws {
            _ = try await harness.run("giveCharacter", figure.map { ["bot": id, "figure": $0] } ?? ["bot": id])
            XCUIDevice.shared.appearance = dark ? .dark : .light
            app.terminate()
            app.launchArguments = largest ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
            app.launch()
            XCTAssertTrue(top.waitForExistence(timeout: 90), app.debugDescription)
            let stands = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", says), object: top)
            if figure != nil { XCTAssertEqual(XCTWaiter().wait(for: [stands], timeout: 120), .completed, "she didn't come: \(String(describing: top.value))") }
            else { try await Task.sleep(for: .seconds(4)); XCTAssertNotEqual(top.value as? String, says) }
            try await Task.sleep(for: .seconds(1))
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-engine-character-\(picture).png"), options: .atomic)
            print("IW character: \(picture)")
        }
        try await open(nil, says: "MOSS", picture: "none-light")
        try await open("alpha", says: "MOSS", picture: "2d-light")
        try await open("alpha", says: "MOSS", picture: "2d-dark", dark: true)
        try await open("alpha-vrm", says: "MOSS (3D)", picture: "3d-light")
        try await open("alpha-vrm", says: "MOSS (3D)", picture: "3d-largest-dark", dark: true, largest: true)
    }
}
