import XCTest
@testable import MossPhoneKit

/// MOSS Code in Japanese: what a lost link or a plugin's state says, and the names of a session's panels and sections.
@MainActor
final class CodeWordsHuntTests: XCTestCase {
    private func japanese() {
        let before = PhoneWords.current.choice
        addTeardownBlock { @MainActor in PhoneWords.current.choose(before) }
        PhoneWords.current.choose("ja")
    }

    func testRefusalsPanelsSectionsAndPluginStatesAreSaidInJapanese() async throws {
        japanese()
        let client = FakeEngineClient(scenario: .branches)
        let row = try await client.sessions().first { $0.id == "c2" }
        let session = try XCTUnwrap(row)

        let folders = FoldersModel(row: session, client: client)
        await folders.load()
        await client.setFail(FakeEngineClient.Failure("lost"))
        await folders.add("home/\(session.computer)/shop")
        XCTAssertEqual(folders.refused, "うまくいきませんでした。")

        let move = MoveModel(row: session, client: client)
        await client.setFail(FakeEngineClient.Failure("lost"))
        await move.stop()
        XCTAssertEqual(move.refused, "うまくいきませんでした。")

        let ask = SideAsk(session: "c2", about: nil, client: client)
        ask.draft = "Why?"
        await client.setFail(FakeEngineClient.Failure("lost"))
        let begun = await ask.send()
        XCTAssertNil(begun)
        XCTAssertEqual(ask.note, "うまくいきませんでした。もう一度お試しください。")

        XCTAssertEqual([PanelChoice.overview, .files, .tasks].map(\.title), ["概要", "ファイル", "バックグラウンドタスク"])
        XCTAssertEqual(["environment", "outputs", "tasks"].map(OverviewOrder.title), ["環境", "出力", "バックグラウンドタスク"])

        let host = HostSettingsModel(client: FakeEngineClient(scenario: .quiet), app: .code)
        await host.refresh()
        XCTAssertEqual(host.plugins.first { $0.id == "weather" }?.stateWords, "オン")
    }

    func testAPullRequestsStateASessionsStateAndARefusedFolderAreSaidInJapanese() async throws {
        japanese()
        XCTAssertEqual(["open", "merged", "closed"].map(RepositorySection.stateWords), ["オープン", "マージ済み", "閉じています"])
        XCTAssertEqual(["starting", "ready", "prompting", "cancelling", "idle", "stopped", "failed"].map { phoneText($0.capitalized) },
                       ["開始中", "準備完了", "作業中", "停止中", "待機中", "停止済み", "失敗"])

        // A side chat is given none.
        let client = FakeEngineClient(scenario: .sideChats)
        let listed = try await client.sessions().first { $0.id == "side1" }
        let folders = FoldersModel(row: try XCTUnwrap(listed), client: client)
        await folders.load()
        XCTAssertEqual(folders.refused, "このセッションにはフォルダを追加できません。")
    }

    func testARefusedCardAnswerIsSaidInJapaneseWithTheEnvironmentsReason() {
        japanese()
        XCTAssertEqual(CardNote.refused("busy").said, "環境がこの回答を受け付けませんでした：busy")
        XCTAssertEqual(CardNote.expired.said, "回答する前にカードの期限が切れました。")
    }

    func testAStartThatFailedSaysSoInJapanese() async {
        japanese()
        let client = FakeEngineClient(), m = NewSessionModel(client: client, computer: "Studio")
        await m.load()
        await client.setFail(FakeEngineClient.Failure("lost"))
        let id = await m.start()
        XCTAssertNil(id)
        XCTAssertEqual(m.errorText, "Studioに接続できません。何も開始していません。")
    }
}

