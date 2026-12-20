import XCTest
@testable import MossPhoneKit

@MainActor
final class ShardCreatorTests: XCTestCase {
    func testReadsTerminalAndDesktopDesignsAndIgnoresInvalidOverrides() throws {
        XCTAssertEqual(ShardDesign.read(nil), .standard)
        XCTAssertEqual(ShardDesign.read("  "), .standard)
        XCTAssertEqual(ShardDesign.read(String(repeating: "a", count: 8193)), .standard)
        XCTAssertEqual(ShardDesign.read("Garden"), ShardDesign(seed: "Garden"))
        XCTAssertEqual(ShardDesign.read("{bad"), .standard)
        let clean = ShardDesign.read(#"{"seed":"Garden","shape":"other","pieces":9,"seam":"url(foo)"}"#)
        XCTAssertEqual(clean, ShardDesign(seed: "Garden"))
        let design = ShardDesign(seed: "Garden", shape: "tile", pieces: 4, seam: "#E76F81")
        XCTAssertEqual(ShardDesign.read(try XCTUnwrap(design.wire)), design)
        let cut = try XCTUnwrap(ShardLibrary.shared.personalCut(stillSize: nil, design: design))
        XCTAssertEqual(cut.recipe.shape, "tile")
        XCTAssertEqual(cut.recipe.seam, "#E76F81")
        XCTAssertEqual(cut.pieces.count, 4)
        let next = design.withShape("egg")
        XCTAssertEqual(ShardLibrary.shared.personalCut(stillSize: 24, design: next)?.recipe.shape, "egg")
        XCTAssertEqual(ShardLibrary.shared.personalCut(stillSize: nil, design: design)?.recipe.shape, "tile")
    }

    func testOnlyTheSelfAccountIsWrittenAndARefusalKeepsTheOldDesign() async throws {
        let client = FakeEngineClient(scenario: .idle)
        let model = SettingsModel(client: client, app: .code)
        await model.load()
        XCTAssertTrue(model.canSaveShard)
        XCTAssertFalse(model.appSections.flatMap(\.entries).contains { $0.id == ShardDesign.setting })
        model.selectedEnvironment = "Laptop"
        let design = ShardDesign(seed: "Field notes", shape: "egg", pieces: 5, seam: "#59B98C")
        let accepted = await model.saveShard(design)
        XCTAssertTrue(accepted)
        XCTAssertEqual(model.shardDesign, design)
        let calls = await client.settingsSetCalls
        XCTAssertEqual(calls.count, 1)
        XCTAssertEqual(calls.first?.computer, "Studio")
        XCTAssertEqual(calls.first?.id, "plugin:moss/shell.appearance.shard")
        XCTAssertEqual(calls.first?.value, .text(try XCTUnwrap(design.wire)))
        await client.setNextSettingsRefusal("Not available")
        let refused = await model.saveShard(.standard)
        XCTAssertFalse(refused)
        XCTAssertEqual(model.shardDesign, design)
        let reopened = SettingsModel(client: client, app: .code)
        await reopened.load()
        XCTAssertEqual(reopened.shardDesign, design)
        let bots = SettingsModel(client: client, app: .moss)
        await bots.load()
        XCTAssertFalse(bots.canSaveShard)
        XCTAssertEqual(bots.shardDesign, .standard)
    }
}
