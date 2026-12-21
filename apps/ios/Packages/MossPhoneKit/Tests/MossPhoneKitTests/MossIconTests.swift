import SwiftUI
import XCTest
@testable import MossPhoneKit

@MainActor
final class MossIconTests: XCTestCase {
    private struct Art: Decodable {
        let grid: CGFloat
        let stroke: CGFloat
        let paths: [String: String]
    }

    func testEveryDrawingUsesTheKitPathAndFitsItsSquareIncludingTheStroke() throws {
        let source = repoRoot().appendingPathComponent("packages/plugin-sdk/src/ui/icons/icons.json")
        let art = try JSONDecoder().decode(Art.self, from: Data(contentsOf: source))
        XCTAssertEqual(MossIcon.gridSize, art.grid)
        XCTAssertEqual(MossIcon.stroke, art.stroke)
        XCTAssertEqual(Set(MossIcon.allCases.map(\.rawValue)), Set(art.paths.keys))
        for icon in MossIcon.allCases {
            let name = icon.rawValue
            XCTAssertEqual(icon.pathData, art.paths[name], name)
            XCTAssertNoThrow(try SVGPath.parse(icon.pathData), name)
            let ink = icon.outline.cgPath.copy(strokingWithWidth: art.stroke, lineCap: .round, lineJoin: .round, miterLimit: 1)
            let box = ink.boundingBoxOfPath
            XCTAssertFalse(box.isEmpty, name)
            XCTAssertGreaterThanOrEqual(box.minX, 0, name)
            XCTAssertGreaterThanOrEqual(box.minY, 0, name)
            XCTAssertLessThanOrEqual(box.maxX, art.grid, name)
            XCTAssertLessThanOrEqual(box.maxY, art.grid, name)
        }
    }

    func testNativeControlsUseSquareTemplatesAtBothDisplayScales() {
        for scale: CGFloat in [2, 3] {
            for icon: MossIcon in [.sidebar, .browser, .chat, .folder] {
                let image = icon.template(side: 22, scale: scale)
                XCTAssertEqual(image.size, CGSize(width: 22, height: 22))
                XCTAssertEqual(image.scale, scale)
                XCTAssertEqual(image.renderingMode, .alwaysTemplate)
                XCTAssertNotNil(image.cgImage)
            }
        }
    }
}
