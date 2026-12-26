import XCTest
@testable import MossPhoneKit

/// The card that asks to unlock an environment's screen (engine: approvals/unlock-card.ts). The passwords are made up.
@MainActor
final class UnlockCardTests: XCTestCase {
    private let password = "made up for a test"

    private func shown(_ scenario: FakeEngineClient.Scenario = .unlockScreen) async throws -> (FakeEngineClient, CardsModel, Card) {
        let fake = FakeEngineClient(scenario: scenario)
        let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        let card = try XCTUnwrap(model.cards.first)
        await model.unlocks.want(card)
        model.seenOnScreen(card)
        return (fake, model, card)
    }

    func testTheCardSaysWhoNeedsWhichScreenAndHasItsLock() throws {
        let about = try XCTUnwrap(SampleData.unlockCard.about)
        XCTAssertEqual(about.question, "Unlock Delta?")
        XCTAssertEqual(about.does, "Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done.")
        XCTAssertEqual(about.mark, .lock)
    }

    func testAWrongPasswordIsSaidOnTheCardAndTheRightOneLetsTheAnswerGo() async throws {
        let (fake, model, card) = try await shown()
        await fake.setUnlock(card.id, SampleData.unlockAbout, password: password)
        let unlock = card.options[0]
        await model.answer(card, with: unlock, password: "another", keep: true)
        XCTAssertEqual(model.unlocks.said[card.id], "That isn't Delta's password. Nothing was typed.")
        var answers = await fake.answered.count
        XCTAssertEqual(answers, 0)
        await model.answer(card, with: unlock, password: password, keep: false)
        answers = await fake.answered.count
        XCTAssertEqual(answers, 1)
        let sent = await fake.unlockEntries.map(\.keep)
        XCTAssertEqual(sent, [true, false])
        XCTAssertTrue(model.cards.isEmpty)
    }

    func testUnlockWithoutAPasswordAnswersNothingAndNotNowNeedsNone() async throws {
        let (fake, model, card) = try await shown()
        await model.answer(card, with: card.options[0])
        var answers = await fake.answered.map(\.option)
        XCTAssertEqual(answers, [])
        await model.answer(card, with: card.options[1])
        answers = await fake.answered.map(\.option)
        XCTAssertEqual(answers, ["no"])
    }

    func testWithAPasswordKeptItIsTheQuestionAlone() async throws {
        let (fake, model, card) = try await shown(.unlockKept)
        XCTAssertEqual(model.unlocks.about[card.id]?.field, false)
        await model.answer(card, with: card.options[0])
        let answers = await fake.answered.map(\.option), entered = await fake.unlockEntries.count
        XCTAssertEqual(answers, ["unlock"]); XCTAssertEqual(entered, 0)
    }
}
