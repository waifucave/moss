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
}
