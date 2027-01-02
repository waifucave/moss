import XCTest
import UIKit
@testable import MossPhoneKit

@MainActor
final class PrivateEntryTests: XCTestCase {
    func testClearingTheFieldDoesNotAnswerTheRequest() async throws {
        let client = FakeEngineClient(scenario: .privateEntry)
        let cards = CardsModel(client: client, app: .moss)
        await cards.privateEntries.load()
        let prompt = try XCTUnwrap(cards.privateEntries.prompts.first)
        XCTAssertEqual(prompt.bot, "alpha")
        let input = PrivateInput()
        let field = PrivateEntryField(input: input).makeField()
        XCTAssertTrue(field.isSecureTextEntry)
        XCTAssertNil(field.undoManager)
        field.text = UUID().uuidString
        input.clear()
        XCTAssertTrue(field.text?.isEmpty != false)
        let pending = try await client.secretPending()
        XCTAssertEqual(pending, [prompt])
        await client.setPrivatePrompts([])
        await cards.apply(.secretPromptsChanged)
        for _ in 0..<100 where !cards.privateEntries.prompts.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(cards.privateEntries.prompts.isEmpty)
        await client.setPrivatePrompts([prompt])
        await cards.apply(.secretPromptsChanged)
        for _ in 0..<100 where cards.privateEntries.prompts.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(cards.privateEntries.prompts, [prompt])
        // Another environment's requests are not this one's.
        await cards.apply(.hostChanged(nil))
        XCTAssertTrue(cards.privateEntries.prompts.isEmpty)
        let code = CardsModel(client: client, app: .code)
        await code.apply(.secretPromptsChanged)
        XCTAssertTrue(code.privateEntries.prompts.isEmpty)
    }

    /// The link goes while the person types: the card stays, sends nothing, and takes the answer once the link is back. One that is over by then goes.
    func testARequestStaysWhileTheLinkIsDown() async throws {
        let client = FakeEngineClient(scenario: .privateEntry)
        let cards = CardsModel(client: client, app: .moss)
        let entries = cards.privateEntries
        func settle(_ done: () -> Bool) async throws { for _ in 0..<300 where !done() { try await Task.sleep(for: .milliseconds(10)) } }
        await entries.load()
        let prompt = try XCTUnwrap(entries.prompts.first)
        XCTAssertTrue(entries.reached)
        await client.setConnection(.unreachable(since: nil))
        await cards.apply(.connection(.unreachable(since: nil)))
        XCTAssertFalse(entries.reached)
        XCTAssertEqual(entries.prompts, [prompt])
        let value = UUID().uuidString
        await entries.submit(prompt, value: value)
        await entries.refuse(prompt)
        XCTAssertEqual(entries.prompts, [prompt], "nothing was answered")
        XCTAssertTrue(entries.failed.isEmpty)
        // Asked again meanwhile, nobody answers: it stays.
        await entries.load()
        XCTAssertEqual(entries.prompts, [prompt])
        await client.setConnection(.connected)
        await cards.apply(.connection(.connected))
        try await settle { entries.reached }
        XCTAssertEqual(entries.prompts, [prompt])
        await entries.submit(prompt, value: value)
        XCTAssertTrue(entries.prompts.isEmpty)
        let page = try await client.conversation(bot: prompt.bot, before: nil, limit: 20)
        XCTAssertEqual(page.messages.compactMap(\.savedSecret), ["CALENDAR_KEY", prompt.name])
        XCTAssertFalse(page.messages.contains { $0.text.contains(value) })

        let next = PrivatePrompt(request: "next", bot: prompt.bot, name: "Forecast", purpose: "Weather", replacing: false)
        await client.setPrivatePrompts([next])
        await entries.load()
        XCTAssertEqual(entries.prompts, [next])
        await client.setConnection(.unreachable(since: nil))
        await cards.apply(.connection(.unreachable(since: nil)))
        await client.setPrivatePrompts([])
        XCTAssertEqual(entries.prompts, [next])
        await client.setConnection(.connected)
        await cards.apply(.connection(.connected))
        try await settle { entries.prompts.isEmpty }
        XCTAssertTrue(entries.prompts.isEmpty)
    }

    func testNotNowEndsTheRequestEverywhereWithoutAReceipt() async throws {
        let client = FakeEngineClient(scenario: .privateEntry)
        let here = PrivateEntries(client: client), there = PrivateEntries(client: client)
        await here.load()
        await there.load()
        let p = try XCTUnwrap(here.prompts.first)
        XCTAssertEqual(there.prompts, [p])
        await here.refuse(p)
        await there.load()
        XCTAssertTrue(here.prompts.isEmpty && there.prompts.isEmpty)
        let page = try await client.conversation(bot: p.bot, before: nil, limit: 20)
        XCTAssertEqual(page.messages.compactMap(\.savedSecret), ["CALENDAR_KEY"])
    }

    func testTheValueIsNotInTheSavedState() async throws {
        let client = FakeEngineClient(scenario: .privateEntry)
        let entries = PrivateEntries(client: client)
        await entries.load()
        let prompt = try XCTUnwrap(entries.prompts.first)
        let drafts = HostDraftStore()
        let bot = try XCTUnwrap(SampleData.bots.first { $0.id == prompt.bot })
        let conversation = ConversationModel(source: .bot(bot), client: client, draftStore: drafts)
        conversation.draft = "Keep this draft"
        let input = PrivateInput()
        let field = PrivateEntryField(input: input).makeField()
        XCTAssertTrue(field.isSecureTextEntry)
        XCTAssertNil(field.undoManager)
        let sample = UUID().uuidString
        field.text = sample
        let value = try XCTUnwrap(input.take())
        XCTAssertTrue(field.text?.isEmpty != false)
        await entries.submit(prompt, value: value)
        XCTAssertTrue(entries.prompts.isEmpty)
        XCTAssertTrue(entries.prompts.isEmpty && entries.sending.isEmpty && entries.failed.isEmpty)
        XCTAssertTrue(Mirror(reflecting: entries).children.allSatisfy { !String(reflecting: $0.value).contains(sample) })
        XCTAssertEqual(drafts.draft(host: "default", session: bot.mainSession), "Keep this draft")
        XCTAssertEqual(conversation.draft, "Keep this draft")
        let sent = await client.sent
        let settings = await client.settingsSetCalls
        let page = try await client.conversation(bot: bot.id, before: nil, limit: 60)
        XCTAssertTrue(sent.isEmpty && settings.isEmpty)
        XCTAssertFalse(page.messages.contains { $0.text.contains(sample) })
        XCTAssertEqual(page.messages.compactMap(\.savedSecret), ["CALENDAR_KEY", prompt.name])
        let pending = try await client.secretPending()
        XCTAssertTrue(pending.isEmpty)
    }

    /// SwiftUI takes the field down while it changes its own views: what asks for the first responder then goes up through views that are half gone, and iOS
    /// ends the app (a key saved on an iPhone, 29 December). Nothing is asked of the field until that is over; then it is emptied.
    func testAFieldThatIsTakenDownIsAskedNothingAndEmptiedOnceItIsGone() async {
        final class Watched: UITextField {
            var asked = 0
            override func resignFirstResponder() -> Bool { asked += 1; return super.resignFirstResponder() }
            override var isFirstResponder: Bool { asked += 1; return super.isFirstResponder }
        }
        let field = Watched()
        let input = PrivateInput()
        input.field = field
        for takeDown in [{ PrivateEntryField.dismantleUIView(field, coordinator: ()) }, { input.forget() }] {
            field.text = UUID().uuidString
            field.asked = 0
            takeDown()
            XCTAssertEqual(field.asked, 0)
            for _ in 0..<100 where field.text?.isEmpty == false { await Task.yield() }
            XCTAssertTrue(field.text?.isEmpty != false)
        }
    }
}
