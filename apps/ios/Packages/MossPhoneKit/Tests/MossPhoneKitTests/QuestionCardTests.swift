import XCTest
@testable import MossPhoneKit

/// The card about a question of macOS that a bot needs answered (engine: approvals/question-card.ts).
@MainActor
final class QuestionCardTests: XCTestCase {
    private func japanese() {
        let was = PhoneWords.current.choice
        addTeardownBlock { @MainActor in PhoneWords.current.choose(was) }
        PhoneWords.current.choose("ja")
    }

    func testTheBotsWordsAndMacOSsStandApartAndAllItsAnswersAreInView() throws {
        let card = SampleData.questionCard, about = try XCTUnwrap(card.about)
        XCTAssertEqual(about.question, "Answer macOS on Studio?")
        XCTAssertEqual(about.does, "Alpha wants the answer “Open”.")
        XCTAssertEqual(about.open, ["Alpha: “I need it to run the tests you asked for.”"])
        XCTAssertEqual(about.asks, "“claude” is an app downloaded from the Internet. Are you sure you want to open it?")
        XCTAssertEqual(about.reach, "Always allow counts for Alpha on Studio. MOSS can then open programs and give them access to this Mac without asking you.")
        XCTAssertTrue(about.lines.isEmpty)
        XCTAssertEqual(about.mark, .question)
        XCTAssertEqual(card.options.map { card.phoneLabel(of: $0) }, ["Cancel", "Open", "Always allow", "Not now"])
        XCTAssertEqual(card.options.filter(card.ofMacOS).map(\.id), ["b0", "b1"], "only macOS's own buttons are filled")
    }

    func testTheCardAfterwardsHasOnlyItsOK() throws {
        let card = SampleData.questionStaysCard, about = try XCTUnwrap(card.about)
        XCTAssertEqual(about.does, "macOS wants this pressed at the Mac itself. The question is still on Studio's screen.")
        XCTAssertNil(about.reach)
        XCTAssertEqual(card.options.map(\.id), ["ok"])
    }

    func testATappedButtonIsTheAnswer() async throws {
        let fake = FakeEngineClient(scenario: .macosAsks)
        let model = CardsModel(client: fake, app: .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        let card = try XCTUnwrap(model.cards.first)
        model.seenOnScreen(card)
        await model.answer(card, with: card.options[1])
        let answers = await fake.answered.map(\.option)
        XCTAssertEqual(answers, ["b1"])
    }

    func testMOSSsLinesAreJapaneseAndMacOSsButtonsStayAsTheyAre() {
        japanese()
        let card = SampleData.questionCard
        XCTAssertEqual(unlockWords("Answer macOS on Studio?"), "StudioでmacOSの質問に答えますか？")
        XCTAssertEqual(unlockWords("Alpha wants the answer “Open”."), "Alphaは「Open」という答えを希望しています。")
        XCTAssertEqual(unlockWords(card.say?.always ?? ""), "「常に許可」はStudioでのAlphaだけに適用されます。以後MOSSは、確認なしでアプリを開いたり、このMacへのアクセスを許可したりできます。")
        XCTAssertEqual(unlockWords("Always allow counts for Alpha on Delta."), "「常に許可」はDeltaでのAlphaだけに適用されます。")
        XCTAssertEqual(unlockWords("macOS wants this pressed at the Mac itself. The question is still on Studio's screen."), "この質問にはMac本体で答える必要があります。質問はStudioの画面に表示されたままです。")
        XCTAssertEqual(unlockWords("macOS's question on Studio changed in the meantime."), "StudioでのmacOSの質問は、その間に変わりました。")
        XCTAssertEqual(card.options.map { card.phoneLabel(of: $0) }, ["Cancel", "Open", "常に許可", "今はしない"])
        XCTAssertEqual(choiceWords("opensky:question.who", "Remove Kept"), "Keptを外す")
    }
}
