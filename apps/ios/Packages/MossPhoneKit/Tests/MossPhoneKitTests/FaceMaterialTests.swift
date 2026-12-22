import XCTest
@testable import MossPhoneKit

@MainActor
final class FaceMaterialTests: XCTestCase {
    func testGoldGlowUsesTheIconStops() async throws {
        let face = try JSONDecoder().decode(BotFaceSpec.self, from: Data(#"{"color":"gold","material":"glow"}"#.utf8))
        let engine = FaceEngine.shared
        engine.make(key: "gold-glow", name: "Pip", face: face, mood: "idle")
        defer { engine.drop(key: "gold-glow") }
        let pose = try XCTUnwrap(engine.pose(key: "gold-glow", dt: 0, px: 40, dark: false))
        let glow = try XCTUnwrap(FaceGlow(material: face.material, fill: pose.fill))
        XCTAssertEqual(glow.colors, [0xDF8210, 0xF6A217, 0xFFCF55])
        XCTAssertEqual(glow.locations, [0, 0.58, 1])
        XCTAssertEqual(glow.center, CGPoint(x: 0.57, y: 0.38))
        XCTAssertEqual(glow.radius, 0.61)
    }

    /// Black with light eyes in light mode, white with the usual dark eyes in dark, the same bot flipped in place.
    func testTheNeutralBotFlipsWithTheAppearance() async throws {
        let engine = FaceEngine.shared
        engine.make(key: "neutral", name: "Fern", face: BotFaceSpec(color: "ink"), mood: "idle")
        defer { engine.drop(key: "neutral") }
        let light = try XCTUnwrap(engine.pose(key: "neutral", dt: 0, px: 40, dark: false))
        let dark = try XCTUnwrap(engine.pose(key: "neutral", dt: 0, px: 40, dark: true))
        XCTAssertEqual([light.fill, light.eye], ["#141414", "#F6F4EE"])
        XCTAssertEqual([dark.fill, dark.eye], ["#FAFAFA", "#1B1D2B"])
        XCTAssertEqual(light.eyes, dark.eyes)
        engine.make(key: "neutral", name: "Fern", face: BotFaceSpec(color: "coral"), mood: "idle")
        XCTAssertEqual(try XCTUnwrap(engine.pose(key: "neutral", dt: 0, px: 40, dark: false)).eye, "#1B1D2B")
    }

    func testNoMaterialDrawsFlat() async throws {
        let face = try JSONDecoder().decode(BotFaceSpec.self, from: Data("{}".utf8))
        XCTAssertNil(FaceGlow(material: face.material, fill: "#E5A72E"))
        XCTAssertNil(FaceGlow(material: "flat", fill: "#E5A72E"))
        XCTAssertEqual(FaceGlow(material: "glow", fill: "rgb(74,156,236)")?.colors, [0x4889D0, 0x4A9CEC, 0x89BFF3])
    }
}
