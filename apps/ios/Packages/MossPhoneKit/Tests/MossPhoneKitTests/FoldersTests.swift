import XCTest
@testable import MossPhoneKit

/// The folders of a chat or session beside its own: given and taken back by the person's press, on the environment it runs on.
@MainActor final class FoldersTests: XCTestCase {
    private func folders(_ id: String, _ c: FakeEngineClient) async throws -> FoldersModel {
        let rows = try await c.sessions()
        let m = FoldersModel(row: try XCTUnwrap(rows.first { $0.id == id }), client: c)
        await m.load()
        return m
    }

    func testTheNameOfAnAbsoluteFolderStaysWhole() {
        XCTAssertEqual(FoldersModel.words("/tmp/notes"), "/tmp/notes")
        XCTAssertEqual(FoldersModel.words("home/Studio/notes"), "notes")
    }

    func testAFolderIsGivenAndTakenBack() async throws {
        let c = FakeEngineClient(scenario: .chatVersions), m = try await folders("chat1", c)
        XCTAssertEqual(m.given, [])
        let first = try XCTUnwrap(m.offered.first)
        XCTAssertTrue(m.offered.allSatisfy { $0.hasPrefix("home/Studio/") })
        await m.add(first)
        XCTAssertEqual(m.given, [first])
        XCTAssertFalse(m.offered.contains(first), "one it has isn't offered again")
        m.typed = " Documents/taxes "
        await m.addTyped()
        XCTAssertEqual(m.given, [first, "home/Studio/Documents/taxes"])
        XCTAssertEqual(m.typed, "")
        await m.remove(first)
        XCTAssertEqual(m.given, ["home/Studio/Documents/taxes"])
        let acts = await c.acts
        XCTAssertEqual(acts, [.folder(first, on: true), .folder("home/Studio/Documents/taxes", on: true), .folder(first, on: false)])
    }

    func testARefusalIsSaidInTheEnvironmentsWords() async throws {
        let c = FakeEngineClient(scenario: .chatVersions), m = try await folders("chat1", c)
        await c.refuseStarts("home/Studio/nowhere isn't there")
        m.typed = "nowhere"
        await m.addTyped()
        XCTAssertEqual(m.refused, "home/Studio/nowhere isn't there")
        XCTAssertEqual(m.typed, "nowhere", "what was typed stays, to be corrected")
        XCTAssertEqual(m.given, [])
    }
}
