import XCTest
import MossPhoneKit
@testable import MossEngineClient

final class ProjectStartTests: XCTestCase {
    func testTimeoutReadbackDistinguishesAProjectFromItsMembersAndOrdinarySessions() {
        let group = CodingProject(id: "lead", name: "Store")
        let plain = SessionRow(id: "plain", computer: "Studio", status: .idle, startedAt: 20, updatedAt: 20,
                               backend: "codex", root: "home/Studio/code")
        var member = plain
        member.id = "api"
        member.codingProject = group
        var lead = member
        lead.id = group.id
        var request = StartRequest(backend: "codex", computer: "Studio", root: "home/Studio/code", projectName: "Store")
        XCTAssertNil(CoreEngineClient.started(request, in: [member, plain], before: [], since: 10))
        XCTAssertEqual(CoreEngineClient.started(request, in: [member, plain, lead], before: [], since: 10), "lead")
        request.projectName = nil
        XCTAssertEqual(CoreEngineClient.started(request, in: [member, lead, plain], before: [], since: 10), "plain")
    }
}
