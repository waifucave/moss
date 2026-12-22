import XCTest
@testable import MossPhoneKit

final class BasicReplyTests: XCTestCase {
    func testAllFiveSamplesAreBotBlocks() throws {
        for kind in ["choices", "links", "photos", "map", "session"] {
            let text = try XCTUnwrap(BasicReplySamples.messages("basic-" + kind)?.last?.text)
            guard case .visual(let data, _) = Markdown.segments(Markdown.blocks(text)).first else {
                return XCTFail("Missing bot part: \(kind)")
            }
            XCTAssertNotNil(BasicPart.parse(data))
        }
        XCTAssertNil(BasicPart.parse(#"{"type":"chart","items":[1]}"#))
        XCTAssertNil(BasicPart.parse(#"{"type":"photos","items":[{"file":0}]}"#))
    }
    @MainActor func testSessionMustExistOnThisEnvironment() async {
        let client = FakeEngineClient(scenario: .quiet)
        let model = ConversationModel(source: .bot(SampleData.bots[0]), client: client)
        let found = await model.linkedConversation("c2")
        let missing = await model.linkedConversation("no-such-session")
        XCTAssertEqual(found?.kind, .codingSession)
        XCTAssertNil(missing)
    }
}
