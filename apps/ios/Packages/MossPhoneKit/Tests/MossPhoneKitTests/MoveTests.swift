import XCTest
@testable import MossPhoneKit

/// A session or chat goes to another of the person's environments, step by step by their own presses.
@MainActor final class MoveTests: XCTestCase {
    private func moving(_ id: String, _ c: FakeEngineClient) async throws -> MoveModel {
        let rows = try await c.sessions()
        let m = MoveModel(row: try XCTUnwrap(rows.first { $0.id == id }), client: c)
        await m.load()
        return m
    }

    func testAChatIsLookedAtOnThePressAndGoesOnTheNext() async throws {
        let c = FakeEngineClient(scenario: .chatVersions), m = try await moving("chat1", c)
        XCTAssertEqual(m.others.map(\.name), ["Laptop", "Workstation"])
        await m.pick("Laptop")
        var moved = await c.moved
        XCTAssertEqual(moved, [.begin(to: "Laptop", asks: false)])
        XCTAssertEqual(m.stand?.state, .packing)
        await m.read()
        XCTAssertEqual(m.stand?.state, .ready)
        await m.go()
        moved = await c.moved
        XCTAssertEqual(moved.last, .go(take: []))
        XCTAssertEqual(m.stand?.state, .moving)
        await m.read()
        XCTAssertEqual(m.stand?.state, .done)
        let there = try await c.sessions().first { $0.id == "chat1" }
        XCTAssertEqual(there?.computer, "Laptop")
    }

    func testASessionTakesWhatIsTickedAlong() async throws {
        let c = FakeEngineClient(scenario: .chatVersions)
        let m = try await moving(try XCTUnwrap(SampleData.sessions.first { MoveModel.can($0) && $0.computer == "Studio" }).id, c)
        await m.pick("Laptop")
        var moved = await c.moved
        XCTAssertEqual(moved, [], "nothing is asked of it before the person says how")
        await m.begin(asks: true)
        await m.read()
        XCTAssertEqual(m.taken, ["home/Studio/Downloads/brand"])
        XCTAssertEqual(m.stand?.things?.map(\.folded), [false, true])
        m.taken.insert("home/Studio/Desktop/notes.md")
        await m.go()
        moved = await c.moved
        XCTAssertEqual(moved.last, .go(take: ["home/Studio/Downloads/brand", "home/Studio/Desktop/notes.md"]))
    }

    func testAChatWhoseEnvironmentIsOffGoesOnWithACopy() async throws {
        let c = FakeEngineClient(scenario: .chatVersions), m = try await moving("chat2", c)
        XCTAssertTrue(m.isOff)
        let made = await m.copy()
        let row = try await c.sessions().first { $0.id == made }
        XCTAssertEqual(row?.computer, "Studio")
    }

    func testANoIsSaidInTheEnvironmentsWordsAndOneThatGoesOnIsShown() async throws {
        let c = FakeEngineClient(scenario: .chatVersions)
        await c.refuseStarts("Laptop's MOSS is older. Update MOSS there.")
        let m = try await moving("chat1", c)
        await m.pick("Laptop")
        XCTAssertEqual(m.refused, "Laptop's MOSS is older. Update MOSS there.")
        XCTAssertNil(m.stand)
        await c.refuseStarts(nil)
        await c.setMove(MoveStand(.waiting, "Laptop"), session: "chat1")
        let waiting = try await moving("chat1", c)
        XCTAssertEqual(waiting.stand?.state, .waiting)
        await c.setMove(MoveStand(.failed, "Laptop"), session: "chat1")
        let anew = try await moving("chat1", c)
        XCTAssertNil(anew.stand, "what an earlier one ended with isn't this one's")
    }

    /// As the engine says it (`MoveState`).
    func testTheEnginesStatesAreRead() throws {
        func read(_ json: String) throws -> MoveStand? { try JSONDecoder().decode(MoveStand?.self, from: Data(json.utf8)) }
        XCTAssertNil(try read("null"))
        XCTAssertEqual(try read(#"{"state":"packing","computer":"Laptop","asking":true}"#)?.asking, true)
        let ready = try XCTUnwrap(try read(#"{"state":"ready","computer":"Laptop","agent":"silent","place":"home/Laptop/projects/shop","worktree":true,"size":12000,"free":2000000000,"left":["Pictures stay."],"things":[{"id":"home/Studio/a.txt","name":"a.txt","kind":"file","size":3,"by":"guess","ticked":false}]}"#))
        XCTAssertEqual(ready.things?.first?.says, "Only named in the conversation")
        XCTAssertEqual(ready.left, ["Pictures stay."])
        XCTAssertEqual(MoveStand.placeWords(ready.place ?? ""), "projects/shop")
        XCTAssertEqual(try read(#"{"state":"moving","computer":"Laptop","step":"copying","percent":40}"#)?.percent, 40)
        XCTAssertEqual([0, 12_000, 340_000_000, 1_240_000, 2_000_000_000].map(MoveStand.words), ["0 B", "12 KB", "340 MB", "1.2 MB", "2 GB"])
    }
}
