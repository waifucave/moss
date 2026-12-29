import XCTest
@testable import MossPhoneKit

@MainActor
final class CodingProjectTests: XCTestCase {
    func testRolesStayTogetherAcrossFoldersAndEqualNamesStaySeparate() {
        let rows = SampleData.projectSessions
        let group = CodingProject.groups(rows)
        XCTAssertEqual(group.count, 1)
        XCTAssertEqual(group.first?.rows.map(\.id), ["c5", "c1", "c2", "c3"])
        XCTAssertTrue(group.first?.lead?.isProjectLead == true)
        XCTAssertEqual(rows.first { $0.id == "c2" }?.projectState(hasCard: false), "Approval needed")
        XCTAssertEqual(rows.first { $0.id == "c1" }?.projectState(hasCard: false), "Working")
        XCTAssertEqual(rows.first { $0.id == "c3" }?.projectState(hasCard: false), "Done")
        var copy = rows[0]
        copy.id = "second"
        copy.codingProject = CodingProject(id: "second", name: "Settings refresh")
        XCTAssertEqual(CodingProject.groups([copy] + rows).map(\.id), ["second", "c5"])
        XCTAssertEqual(SessionsSidebar.filter([SessionGroup(project: "moss", sessions: rows)], "settings refresh").first?.sessions.count, 4)
    }
}

extension CodingProjectTests {
    func testProjectUsesTheChosenEnvironmentForItsFolderAndStart() async throws {
        let client = FakeEngineClient(scenario: .projects)
        let draft = NewSessionModel(client: client, computer: "Studio", creatingProject: true)
        await draft.open()
        draft.projectName = "Store"
        draft.typedFolder = "old"
        await draft.move(to: "Laptop")
        XCTAssertTrue(draft.folders.allSatisfy { $0.hasPrefix("home/Laptop/") })
        XCTAssertTrue(draft.typedFolder.isEmpty)
        draft.typedFolder = "~/Shop"
        _ = await draft.start()
        let starts = await client.started
        let request = try XCTUnwrap(starts.last)
        XCTAssertEqual(request.computer, "Laptop")
        XCTAssertEqual(request.root, "home/Laptop/Shop")
        XCTAssertEqual(request.projectName, "Store")
    }

    func testNamedProjectUsesItsOwnDraftAndTheSelectedLeadAndFolder() async throws {
        let client = FakeEngineClient(scenario: .projects)
        let question = try await client.pendingQuestion(session: "c5")
        XCTAssertNil(question)
        let draft = NewSessionModel(client: client, computer: "Studio", creatingProject: true)
        await draft.open()
        XCTAssertFalse(draft.canStart)
        XCTAssertTrue(draft.leadHint.contains("asked to hand out the work"))
        draft.typedFolder = "website"
        draft.projectName = "  Shopping cart  "
        XCTAssertTrue(draft.canStart)
        let started = await draft.start()
        let id = try XCTUnwrap(started)
        let requests = await client.started
        let request = try XCTUnwrap(requests.last)
        XCTAssertEqual(request.projectName, "Shopping cart")
        XCTAssertEqual(request.root, "home/Studio/website")
        XCTAssertEqual(request.computer, "Studio")
        XCTAssertEqual(request.backend, "claude-code")
        XCTAssertEqual(request.model, "claude-sonnet")
        let sessions = SessionsListModel(client: client)
        await sessions.load()
        XCTAssertTrue(sessions.sessions.contains { $0.id == id && $0.isProjectLead })
        try await sessions.finishProject("c5")
        XCTAssertEqual(sessions.sessions.first { $0.id == "c5" }?.status, .stopped)
        XCTAssertEqual(sessions.sessions.first { $0.id == "c1" }?.status, .prompting)
        XCTAssertNil(sessions.sessions.first { $0.id == "c1" }?.codingProject)
        XCTAssertTrue(sessions.sessions.contains { $0.id == id && $0.isProjectLead })
        draft.backend = "moss-code"
        XCTAssertTrue(draft.leadHint.contains("hands out the work"))
    }
}
