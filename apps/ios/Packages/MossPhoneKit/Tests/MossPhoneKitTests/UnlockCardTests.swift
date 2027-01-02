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

    func testItHasItsThreeAnswersInViewAndSaysWhomAlwaysAllowCountsFor() throws {
        let card = SampleData.unlockCard
        XCTAssertEqual(card.options.map(\.label), ["Unlock once", "Always allow", "Not now"])
        XCTAssertTrue(card.options.allSatisfy { !$0.more })
        let about = try XCTUnwrap(card.about)
        XCTAssertEqual(about.open, ["Always allow counts for Alpha on Delta."])
        XCTAssertTrue(about.lines.isEmpty)
    }

    func testAWrongPasswordIsSaidOnTheCardAndTheRightOneLetsTheAnswerGo() async throws {
        for option in 0...1 {
            let (fake, model, card) = try await shown()
            await fake.setUnlock(card.id, SampleData.unlockAbout, password: password)
            await model.answer(card, with: card.options[option], password: "another")
            XCTAssertEqual(model.unlocks.said[card.id], "That isn't Delta's password. Nothing was typed.")
            var answers = await fake.answered.count
            XCTAssertEqual(answers, 0)
            await model.answer(card, with: card.options[option], password: password)
            answers = await fake.answered.count
            XCTAssertEqual(answers, 1)
            let sent = await fake.unlockEntries
            XCTAssertEqual(sent, [card.id, card.id])
            XCTAssertTrue(model.cards.isEmpty)
        }
    }

    func testAYesWithoutAPasswordAnswersNothingAndNotNowNeedsNone() async throws {
        let (fake, model, card) = try await shown()
        await model.answer(card, with: card.options[0])
        await model.answer(card, with: card.options[1])
        var answers = await fake.answered.map(\.option)
        XCTAssertEqual(answers, [])
        await model.answer(card, with: card.options[2])
        answers = await fake.answered.map(\.option)
        XCTAssertEqual(answers, ["no"])
    }

    func testWithAPasswordKeptAlwaysAllowNeedsNoneAndUnlockOnceStillDoes() async throws {
        let (fake, model, card) = try await shown(.unlockKept)
        await model.answer(card, with: card.options[0])
        var answers = await fake.answered.map(\.option)
        XCTAssertEqual(answers, [])
        await model.answer(card, with: card.options[1])
        answers = await fake.answered.map(\.option)
        let entered = await fake.unlockEntries.count
        XCTAssertEqual(answers, ["always"]); XCTAssertEqual(entered, 0)
    }

    func testTheCardOfAnOlderEngineKeepsItsTwoAnswersAndNeedsNothingWhereItKeepsAPassword() {
        let card = SampleData.unlockCard
        let older = UnlockAbout(computer: "Delta", field: false, ask: SampleData.unlockAbout.ask, key: SampleData.unlockAbout.key)
        XCTAssertFalse(older.asks(for: card.options[0]))
        XCTAssertTrue(SampleData.unlockAbout.asks(for: card.options[0]))
        XCTAssertFalse(SampleData.unlockAbout.asks(for: card.options[2]))
    }

    func testTheEnginesLinesAreSaidInJapaneseWithTheNamesAsTheyAre() {
        let was = PhoneWords.current.choice
        defer { PhoneWords.current.choose(was) }
        PhoneWords.current.choose("ja")
        XCTAssertEqual(unlockWords("Always allow counts for Alpha on Delta."), "「常に許可」はDeltaでのAlphaだけに適用されます。")
        XCTAssertEqual(unlockWords("Always allow counts for this session on Delta."), "「常に許可」はDeltaでのこのセッションだけに適用されます。")
        XCTAssertEqual(unlockWords("Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done."),
                       "AlphaがDeltaの画面を使おうとしていますが、ロックされています。MOSSがパスワードを入力し、Alphaの作業が終わるとDeltaをもう一度ロックします。")
        XCTAssertEqual(unlockWords("A line nobody knows"), "A line nobody knows")
        XCTAssertEqual(choiceWords("opensky:unlock.who", "Remove Kept"), "Keptを外す")
        XCTAssertEqual(choiceWords("opensky:unlock.who", "Kept"), "Kept")
    }
}
