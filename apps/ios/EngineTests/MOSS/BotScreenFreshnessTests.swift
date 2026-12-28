import XCTest
@testable import MossPhoneKit

final class BotScreenFreshnessTests: XCTestCase {
    @MainActor
    func testFreshLookSeesTakeoverAndGiveBackBeforeAnOlderReplyArrives() async throws {
        let client = FakeEngineClient(scenario: .screenShare)
        let bots = try await client.bots()
        let bot = try XCTUnwrap(bots.first)
        let page = BotScreenModel(bot: bot, client: client)
        await client.setBotScreen(BotScreenNow(app: "Notes", number: 7), bot: bot.id)
        await page.look()
        XCTAssertEqual(page.now?.taken, false)

        for taken in [true, false] {
            let captured = expectation(description: "The earlier read captured the old holder")
            let (release, gate) = AsyncStream<Void>.makeStream()
            await client.holdNextScreenReply {
                captured.fulfill()
                for await _ in release { break }
            }
            let old = Task { await page.look() }
            await fulfillment(of: [captured], timeout: 5)

            // Only the holder changes. A picture number cannot tell the two replies apart.
            await client.setBotScreen(BotScreenNow(app: "Notes", number: 7, taken: taken), bot: bot.id)
            await page.look()
            XCTAssertEqual(page.now?.taken, taken, "A fresh look must not return the previous read")
            gate.finish()
            await old.value
            XCTAssertEqual(page.now?.taken, taken, "A late reply must not undo the newer holder")
        }
    }
}
