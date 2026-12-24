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

    func testARowSaysNothingOfChatsUnlessItIsOne() throws {
        let session = try JSONEncoder().encode(SampleData.sessions[0]), chat = try JSONEncoder().encode(SampleData.chats[0])
        XCTAssertFalse(String(decoding: session, as: UTF8.self).contains("chatMark"))
        XCTAssertFalse(try JSONDecoder().decode(SessionRow.self, from: session).chat)
        XCTAssertTrue(try JSONDecoder().decode(SessionRow.self, from: chat).chat)
    }
}
