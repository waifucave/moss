import XCTest
@testable import MossPhoneKit

/// A chat reads as a chat: never as a session in the folder it keeps for itself.
final class ChatRowsTests: XCTestCase {
    @MainActor func testAChatHasNoFolderAndAWordOfItsOwn() {
        let named = SampleData.chats[0], fresh = SampleData.chats[1], c = FakeEngineClient(scenario: .chats)
        XCTAssertEqual(named.project, "")
        XCTAssertEqual(named.place, "Chat")
        let chat = ConversationModel(source: .session(fresh), client: c)
        XCTAssertEqual(chat.title, "New chat")
        XCTAssertEqual(chat.placeholder, "Reply")
        XCTAssertTrue(chat.isChat)
        let session = SampleData.sessions[0]
        XCTAssertEqual(session.place, session.project)
        XCTAssertFalse(ConversationModel(source: .session(session), client: c).isChat)
    }
}
