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
