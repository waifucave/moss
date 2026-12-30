import XCTest
@testable import MossPhoneKit

/// What a person types and saves, with the ordinary mishaps: a second press, a lost connection, a slow one, and another language.
@MainActor
final class TypedPlacesTests: XCTestCase {
    private let bot = SampleData.bots.first { $0.id == "alpha" }!

    private func settings() async -> (FakeEngineClient, SettingsModel) {
        let client = FakeEngineClient(scenario: .quiet)
        let model = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await model.load()
        await model.host.refresh()
        return (client, model)
    }
    private func japanese() {
        let before = PhoneWords.current.choice
        addTeardownBlock { @MainActor in PhoneWords.current.choose(before) }
        PhoneWords.current.choose("ja")
    }

    // MARK: Private files

    func testAddPressedTwiceKeepsThePlaceAndSaysNothingAgainstIt() async {
        let (client, model) = await settings()
        let host = model.host
        await client.holdHost(true)
        let first = Task { await host.addPrivate("~/Journal") }
        while !host.busy.contains("reads.add") { await Task.yield() }
        let second = await host.addPrivate("~/Journal")
        XCTAssertFalse(second, "one is on its way already")
        await client.holdHost(false)
        let kept = await first.value
        XCTAssertTrue(kept)
        XCTAssertTrue(host.rules.contains { $0.rule.contains("Journal") })
        XCTAssertNil(host.notes["reads.add"], "nothing was wrong with what was typed")
    }

    func testAPlaceThatCouldNotBeSentIsNotBlamedOnWhatWasTyped() async {
        let (client, model) = await settings()
        await client.setFail(FakeEngineClient.Failure("lost"))
        let kept = await model.host.addPrivate("~/Journal")
        XCTAssertFalse(kept)
        XCTAssertEqual(model.host.notes["reads.add"], "Private files may not have been changed. Look before you try again.")
        let again = await model.host.addPrivate("Journal")
        XCTAssertFalse(again)
        XCTAssertEqual(model.host.notes["reads.add"], "Type a folder or file, like ~/Private.", "a place the environment can't take is still said as that")
    }

    /// A lost link, or a time out, has no words of its own: the row says it plainly.
    func testASettingThatCouldNotBeSentSaysSoInPlainWords() async throws {
        let (client, model) = await settings()
        let units = try XCTUnwrap(model.entry(id: "plugin:weather.units"))
        await client.setFail(FakeEngineClient.Failure("The operation couldn’t be completed. (error 5.)"))
        await model.choose(units, value: .text("imperial"))
        XCTAssertEqual(model.error(for: units), "That may not have been saved. Look before you try again.")
    }

    // MARK: Japanese

    func testTheLinesUnderSettingsRowsAreSaidInJapanese() async throws {
        let (client, model) = await settings()
        japanese()
        let weather = try XCTUnwrap(model.host.plugins.first { $0.id == "weather" })
        await client.setFail(FakeEngineClient.Failure("lost"))
        await model.host.setPlugin(weather, enabled: false)
        XCTAssertEqual(model.host.notes["plugin:weather"], "Weatherを変更できていない可能性があります。結果を確認してから、もう一度お試しください。")
        await model.host.remove(weather)
        XCTAssertEqual(model.host.notes["remove:weather"], "カードで確認してください。")
        PhoneWords.current.choose("en")
        await model.cardSettled()
        XCTAssertNil(model.host.notes["remove:weather"], "an answered card takes its line away, also after the language changed")
    }

    func testACardsOwnLinesAreSaidInJapanese() {
        japanese()
        XCTAssertEqual(CardNote.refused("No.").text, "環境がその回答を受け付けませんでした：No.")
    }

    /// The environment says it in English alone, with the field's and the plugin's names in it.
    func testWhyAPluginCantBeTurnedOnIsSaidInJapanese() async throws {
        let model = SettingsModel(client: FakeEngineClient(scenario: .connectToken), app: .moss, version: "1.0 (1)")
        await model.load()
        await model.host.refresh()
        japanese()
        let github = try XCTUnwrap(model.host.plugins.first { $0.id == "moss/github" })
        await model.host.setPlugin(github, enabled: true)
        XCTAssertEqual(model.host.notes["plugin:moss/github"], "先にTokenを入力してください。取得方法はGitHubのページの手順にあります。")
    }

    /// The environment's sentences are read from where it says them: one that is reworded there fails here.
    func testTheEnginesOwnSentencesAreTheOnesThePhoneKnows() throws {
        func source(_ path: String) throws -> String { try String(contentsOf: repoRoot().appendingPathComponent("packages/core/src/" + path), encoding: .utf8) }
        let methods = try source("plugin-host/registry-methods.ts")
        let said = try XCTUnwrap(methods.split(separator: "`").first { $0.hasPrefix("Fill in ${") && $0.contains(" first: ") })
        let lacking = String(said).replacing(#/\$\{held\.name\}/#, with: "GitHub").replacing(#/\$\{[^}]*\}/#, with: "Token")
        let badPlace = "Type a folder or file, like ~/Private"
        let reads = try source("settings-list/reads.ts")
        XCTAssertTrue(reads.contains("\"" + badPlace + "\""))
        japanese()
        XCTAssertEqual(engineWords(lacking), "先にTokenを入力してください。取得方法はGitHubのページの手順にあります。")
        XCTAssertEqual(engineWords(badPlace), "~/Privateのようにフォルダやファイルを入力してください。")
    }

    /// The card's line stands on the row too, where the setting was changed; both go with its answer.
    func testAnAnsweredCardTakesItsLineFromTheSettingsRow() async throws {
        let (_, model) = await settings()
        let severe = try XCTUnwrap(model.entry(id: "plugin:weather.severeOnly"))
        await model.setToggle(severe, to: true)
        XCTAssertEqual(model.error(for: severe), "Look for the card to confirm.")
        await model.cardSettled()
        XCTAssertNil(model.error(for: severe))
    }

    /// A time-out comes after the key may have been kept: no line says it wasn't.
    func testAKeyThatCouldNotBeConfirmedIsNotSaidToBeUnsaved() async throws {
        let client = FakeEngineClient(scenario: .connectToken)
        let model = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await model.load()
        await model.host.refresh()
        let token = try XCTUnwrap(model.entry(id: "plugin:moss/github.token"))
        await client.setFail(FakeEngineClient.Failure("timed out"))
        await model.setSecret(token, value: "made-up-token")
        XCTAssertEqual(model.error(for: token), "That may not have been saved. Look before you try again.")
        await model.host.loadProviders()
        let provider = try XCTUnwrap(model.host.providers?.first { !$0.onComputer })
        await client.setHostPagesOffered(false)
        let taken = await model.host.saveKey(provider, key: "made-up-key")
        XCTAssertFalse(taken)
        XCTAssertEqual(model.host.notes["key"], "The key may not have been saved. Look before you try again.")
    }

    func testSaveASecretPressedTwiceSaysNothingAgainstTheOneOnItsWay() async {
        let (client, model) = await settings()
        let host = model.host
        await client.holdHost(true)
        let first = Task { await host.saveSecret(name: "mail", purpose: "Send", value: "made-up-value") }
        while !host.busy.contains("secret") { await Task.yield() }
        let second = await host.saveSecret(name: "mail", purpose: "Send", value: "made-up-value")
        XCTAssertFalse(second)
        XCTAssertNil(host.notes["secret"])
        await client.holdHost(false)
        let kept = await first.value
        XCTAssertTrue(kept)
    }

    // MARK: Lines said outside Settings

    func testPairingDictationSiriAndAFilesSizeAreSaidInJapanese() {
        japanese()
        XCTAssertEqual(PairingError.openInOtherApp(.code).message, "これはMOSS Codeのコードです。この端末でMOSS Codeを開いてペアリングしてください。")
        XCTAssertEqual(PairingError.expired.message, "コードの期限が切れました。環境で新しいコードを表示してください。")
        XCTAssertEqual(DictationRefusal.language("Deutsch").title, "Deutschの音声入力は使えません")
        XCTAssertEqual(DoorRefusal.unreachable("Studio").words, "Studioに接続できません。電源は入っていますか。")
        XCTAssertEqual(PhoneAsk.Outcome.asks.words("Juniper"), "Juniperがあなたを待っています。MOSSを開いてください。")
        XCTAssertTrue(KeptFiles.words(61_000_000, of: 96_000_000).contains(" / "))
    }

    // MARK: Routines

    /// At the largest letters the name wraps, and Return starts a new line in it.
    func testARoutinesNameStaysOneLine() async {
        let m = RoutinesModel(bot: bot, client: FakeEngineClient(scenario: .quiet))
        await m.load()
        let e = RoutineEditModel(m.routines![0], in: m)
        await e.load()
        e.name = "Morning\nmail\n"
        XCTAssertEqual(e.patch.name, "Morning mail")
    }

    func testARoutineAnOlderMossWontTakeSaysToUpdateIt() async {
        let fake = FakeEngineClient(scenario: .quiet)
        let m = RoutinesModel(bot: bot, client: fake)
        await m.load()
        let e = RoutineEditModel(m.routines![0], in: m)
        await e.load()
        e.name = "Tide"
        await fake.setHostPagesOffered(false)
        let kept = await e.save()
        XCTAssertFalse(kept)
        XCTAssertEqual(e.why, "Update MOSS on this environment to change this here.")
    }

    /// Save, then Cancel while the slow link still carries it: what came of it is not dropped.
    func testAChangeThatFailsAfterTheFormIsClosedIsSaidAtItsRoutine() async {
        let fake = FakeEngineClient(scenario: .quiet)
        let m = RoutinesModel(bot: bot, client: fake)
        await m.load()
        let e = RoutineEditModel(m.routines![0], in: m)
        await e.load()
        e.name = "Tide"
        await fake.holdHost(true)
        let saving = Task { await e.save() }
        while !e.saving { await Task.yield() }
        e.close()
        await fake.setFail(FakeEngineClient.Failure("lost"))
        await fake.holdHost(false)
        _ = await saving.value
        XCTAssertEqual(m.notes[m.routines![0].id], "That may not have been saved. Pull down to see how it stands.")
    }
}
