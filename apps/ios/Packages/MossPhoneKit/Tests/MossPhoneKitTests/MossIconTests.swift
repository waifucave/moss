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
            for icon: MossIcon in [.sidebar, .browser, .chat, .folder, .templates, .mesh, .computerUse, .attach] {
                let image = icon.template(side: 22, scale: scale)
                XCTAssertEqual(image.size, CGSize(width: 22, height: 22))
                XCTAssertEqual(image.scale, scale)
                XCTAssertEqual(image.renderingMode, .alwaysTemplate)
                XCTAssertNotNil(image.cgImage)
            }
        }
    }

    func testTheTabLensCanFillTheSameOutlineWithoutChangingUnselectedButtons() throws {
        for icon: MossIcon in [.chat, .calendar, .folder, .home, .canvas, .monitor] {
            let outline = icon.template(side: 22, scale: 3)
            let filled = icon.template(side: 22, scale: 3, selectedTab: true)
            XCTAssertEqual(filled.size, outline.size)
            XCTAssertEqual(filled.renderingMode, .alwaysTemplate)
            XCTAssertNotEqual(try XCTUnwrap(filled.pngData()), try XCTUnwrap(outline.pngData()), icon.rawValue)
            XCTAssertEqual(icon.template(side: 22, scale: 3).pngData(), outline.pngData())
        }
    }

    func testToolsGroupByPurposeAndMotionChangesOnlyThePartInsideTheScreen() {
        for name in ["Read", "mcp__Read", "Bash", "edit", "git status"] {
            XCTAssertEqual(MossIcon.tool(named: name), .terminal)
        }
        for name in ["Browser", "ComputerV2", "mcp__moss__computer_v2__script", "mcp__opensky__click"] {
            XCTAssertEqual(MossIcon.tool(named: name), .computerUse)
        }
        XCTAssertEqual(MossIcon.tool(named: "attach_environment"), .attach)
        XCTAssertEqual(MossIcon.tool(named: "mcp__moss_core__transfer_files"), .attach)
        XCTAssertEqual(MossIcon.tool(named: "mcp__moss__browser__browser"), .computerUse)
        XCTAssertEqual(MossIcon.tool(named: "mochi_export_movie"), .mochi)
        XCTAssertEqual(MossIcon.tool(named: "Simulator"), .preview)
        XCTAssertEqual(MossIcon.tool(named: "PreviewScreenshot"), .preview)
        XCTAssertEqual(MossIcon.tool(named: "EnterWorktree"), .worktree)
        XCTAssertEqual(MossIcon.tool(named: "mcp__pictures__GenerateImage"), .imageCreate)
        XCTAssertEqual(MossIcon.tool(named: "mcp__notes__Read"), .plugin)
        XCTAssertEqual(ToolPose.sample(MossToolData.terminal, at: 250).y, 0)
        XCTAssertEqual(ToolPose.sample(MossToolData.terminal, at: 700).y, -12, accuracy: 0.001)
        XCTAssertEqual(ToolPose.sample(MossToolData.terminal, at: 1150).y, -Double(MossToolData.terminalAdvance))
        XCTAssertEqual(MossToolData.terminal.last?.ms, Double(MossToolData.terminalDuration))
        XCTAssertEqual(MossToolData.terminalRows.count, 3)
        for line in MossToolData.terminalRows {
            XCTAssertEqual(line.fraction(at: line.start), 0)
            XCTAssertEqual(line.fraction(at: (line.start + line.full) / 2), 0.5)
            XCTAssertEqual(line.fraction(at: line.full), 1)
            XCTAssertEqual(line.fraction(at: line.end), 0)
        }
        XCTAssertLessThan(ToolPose.sample(MossToolData.pointer, at: 700).x, -2)
        XCTAssertEqual(ToolPose.sample(MossToolData.pointer, at: Double(MossToolData.pointerDuration)).y, 0)
    }

    func testTheRunningMarkReturnsToIdenticalPixelsAtBothPhoneScales() throws {
        let terminal = try XCTUnwrap(ToolLayers.terminal)
        let pointer = try XCTUnwrap(ToolLayers.pointer)
        for scale: CGFloat in [2, 3] {
            func frame(_ layers: ToolLayers, _ ms: Double) throws -> Data {
                let view = layers.mark(side: 18, at: ms).foregroundStyle(Color.black).background(Color.white)
                let renderer = ImageRenderer(content: view)
                renderer.scale = scale
                let image = try XCTUnwrap(renderer.uiImage)
                XCTAssertEqual(image.size, CGSize(width: 18, height: 18))
                return try XCTUnwrap(image.pngData())
            }
            let start = try frame(terminal, 0)
            let first = try frame(terminal, 480)
            let second = try frame(terminal, 720)
            XCTAssertNotEqual(first, start)
            XCTAssertNotEqual(second, first)
            XCTAssertNotEqual(second, start)
            XCTAssertEqual(try frame(terminal, 1120), start)
            XCTAssertEqual(try frame(terminal, Double(MossToolData.terminalDuration)), start)
            let home = try frame(pointer, 0)
            XCTAssertNotEqual(try frame(pointer, 900), home)
            XCTAssertEqual(try frame(pointer, Double(MossToolData.pointerDuration)), home)
        }
    }

    func testOnlyLiveToolActivityChangesTheSingleTurnIndicator() {
        let session = SampleData.sessions[0]
        let model = ConversationModel(source: .session(session), client: FakeEngineClient(scenario: .idle))
        func activity(_ id: String, _ icon: MossIcon?) {
            model.apply(.toolActivity(subject: session.id, callId: id, icon: icon))
        }
        activity("past", .terminal)
        XCTAssertNil(model.activeTool)
        model.apply(.statusLine(subject: session.id, line: "Working"))
        activity("one", .terminal)
        activity("two", .computerUse)
        model.apply(.toolActivity(subject: "another", callId: "two", icon: nil))
        XCTAssertEqual(model.activeTool, .computerUse)
        activity("two", nil)
        XCTAssertEqual(model.activeTool, .terminal)
        activity("three", .attach)
        activity("one", nil)
        XCTAssertEqual(model.activeTool, .attach)
        model.apply(.statusLine(subject: session.id, line: nil))
        XCTAssertNil(model.activeTool)
        XCTAssertTrue(model.messages.isEmpty)
    }
}
