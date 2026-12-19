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

    func testNoMaterialDrawsFlat() async throws {
        let face = try JSONDecoder().decode(BotFaceSpec.self, from: Data("{}".utf8))
        XCTAssertNil(FaceGlow(material: face.material, fill: "#E5A72E"))
        XCTAssertNil(FaceGlow(material: "flat", fill: "#E5A72E"))
        XCTAssertEqual(FaceGlow(material: "glow", fill: "rgb(74,156,236)")?.colors, [0x4889D0, 0x4A9CEC, 0x89BFF3])
    }
}
