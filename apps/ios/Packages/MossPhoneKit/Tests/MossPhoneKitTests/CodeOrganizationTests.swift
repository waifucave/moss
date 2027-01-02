import XCTest
@testable import MossPhoneKit

@MainActor
final class CodeOrganizationTests: XCTestCase {
    func testConfirmedEditsShowBeforeTheListEvent() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        let model = SessionsListModel(client: client)
        await model.load()
        try await model.organize("c2", .title("Notes"))
        try await model.organize("c2", .pinned(true))
        let row = try XCTUnwrap(model.sessions.first { $0.id == "c2" })
        XCTAssertEqual(row.title, "Notes")
        XCTAssertEqual(row.pinned, true)
        try await model.organize("c2", .archived(true))
        XCTAssertFalse(model.inLists.contains { $0.id == "c2" })
    }

    func testLabelsCanBeReusedAndChatsKeepTheirTranscriptChoice() async throws {
        let client = FakeEngineClient(scenario: .chats)
        let model = SessionsListModel(client: client)
        for id in ["c1", "c2"] { try await model.organize(id, .label("Review")) }
        await model.load()
        XCTAssertTrue(model.availableLabels.contains("Review"))
        XCTAssertEqual(model.availableLabels.filter { $0 == "Review" }.count, 1)
        try await model.organize("chat1", .label("Review"))
        try await model.organize("chat1", .transcript("all"))
        try await model.organize("chat1", .unread)
        await model.load()
        let row = try XCTUnwrap(model.sessions.first { $0.id == "chat1" })
        XCTAssertEqual(row.label, "Review")
        XCTAssertEqual(row.transcript, "all")
        XCTAssertEqual(row.unread, true)
    }

    func testTheCopiedAddressIsThePullRequestThatOpens() async {
        let address = "https://example.com/pull/42"
        XCTAssertEqual(RepositorySection.pullLink(address)?.absoluteString, address)
        XCTAssertNil(RepositorySection.pullLink("file:///example"))
        XCTAssertNil(RepositorySection.pullLink("https://person@example.com/pull/42"))
    }
}
