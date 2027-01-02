import XCTest
@testable import MossPhoneKit

/// Settings on the phone as a first page of tabs: the engine's sections in its order under the desktop's names, each setting
/// under exactly one tab, a search that names each setting's tab, and a change from a tab's page that reaches the engine.
@MainActor
final class SettingsTabsTests: XCTestCase {
    private func make(app: PhoneApp) async -> (FakeEngineClient, SettingsModel) {
        let client = FakeEngineClient(scenario: .idle)
        let model = SettingsModel(client: client, app: app, version: "1.0 (1)")
        await model.load()
        return (client, model)
    }

    func testEveryTabIsInTheEnginesOrderUnderTheDesktopsName() async {
        let (_, moss) = await make(app: .moss)
        XCTAssertEqual(moss.sections.map(\.title), ["Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Tools", "OpenSky", "Telemetry", "Approval level", "Weather", "Voice", "Alpha"])
        let (_, code) = await make(app: .code)
        XCTAssertEqual(code.sections.map(\.title), ["Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Tools", "OpenSky", "Telemetry", "Approval level", "Weather", "Voice"])
        XCTAssertEqual(code.sections.map { SettingsModel.tabSymbol(for: $0.id) },
                       [.account, .key, .devices, .palette, .bell, .tools, .computerUse, .chart, .shield, .plugin, .microphone])
    }

    func testEachSettingIsUnderExactlyOneTabTheSectionItNames() async {
        for app in [PhoneApp.moss, .code] {
            let (_, model) = await make(app: app)
            let ids = model.sections.flatMap(\.entries).map(\.id)
            XCTAssertEqual(ids.count, Set(ids).count, "no setting is in two tabs")
            for section in model.sections {
                XCTAssertTrue(section.entries.allSatisfy { $0.section == section.id }, "\(section.id) holds only its own entries")
            }
            let shown = model.selectedList!.entries.filter { $0.shown(in: app) && $0.knownKind != nil }.map(\.id)
            XCTAssertEqual(Set(ids), Set(shown), "every setting the app shows has a tab")
        }
    }

    func testATabsLineShowsItsValueOrWhatIsInIt() async {
        let (_, moss) = await make(app: .moss)
        let account = moss.sections.first { $0.id == "account" }!
        XCTAssertTrue(moss.tabLine(account).hasPrefix("Main environment: "), moss.tabLine(account))
        let keys = moss.sections.first { $0.id == "keys" }!
        XCTAssertEqual(moss.tabLine(keys), "Default model, Fireworks, Anthropic")
        let bot = moss.sections.first { $0.id == "bot:alpha" }!
        XCTAssertEqual(moss.tabLine(bot), "Name, Shape, Colour, Eyes, Temper, Speed, Effort, Material, Visual answers, Sets routines by itself, Local network", "a bot's tab doesn't repeat the bot's name")
        XCTAssertEqual(moss.phoneLine, "Paired with Studio")
        let (_, pairedCode) = await make(app: .code)
        XCTAssertEqual(pairedCode.phoneLine, "Paired with Studio")
    }

    func testASearchFindsASettingAndNamesItsTab() async {
        let (_, code) = await make(app: .code)
        let hits = code.search("relay")
        XCTAssertEqual(hits.map(\.title), ["Relay", "Relay server's address"])
        XCTAssertEqual(hits.first?.tabTitle, "Devices")
        XCTAssertEqual(hits.first?.page, .tab("devices", focus: "links.relay"), "the hit opens its tab at the setting")
        let sound = code.search("SOUND")
        XCTAssertEqual(sound.first?.tabTitle, "Notifications", "case does not matter")
        let byTab = code.search("Appearance").map(\.tabID)
        XCTAssertTrue(byTab.allSatisfy { $0 == "appearance" } && !byTab.isEmpty, "a tab's name finds everything in it")
        let own = code.search("add an env")
        XCTAssertTrue(own.contains { $0.page == .phone && $0.title == "Add an environment" }, "this phone's own rows are found too")
        XCTAssertTrue(code.search("zzzz").isEmpty)
        XCTAssertTrue(code.search("  ").isEmpty)
    }

    func testArchiveAndBringBackKeepTheSameBot() async throws {
        let (client, model) = await make(app: .moss)
        let before = try await client.bots()
        let bot = try XCTUnwrap(before.first)
        let done = await model.host.archive(bot)
        XCTAssertTrue(done)
        await model.host.refresh()
        let archived = try XCTUnwrap(model.host.archivedBots.first { $0.id == bot.id })
        XCTAssertEqual(archived.name, bot.name)
        await model.host.restore(archived)
        let after = try await client.bots()
        XCTAssertTrue(after.contains { $0.id == bot.id })
        XCTAssertTrue(model.host.archivedBots.isEmpty)
    }

    func testBotSettingsBelongOnlyToThatBot() async {
        let (_, model) = await make(app: .moss)
        XCTAssertFalse(model.appSections.contains { $0.id.hasPrefix("bot:") })
        XCTAssertFalse(model.search("visual").contains { $0.tabID.hasPrefix("bot:") })
        XCTAssertEqual(model.botTabs("alpha").map(\.id), ["look", "conversation"])
        XCTAssertEqual(model.botTabs("alpha").flatMap(\.entries).map(\.id), ["bot:alpha.name", "bot:alpha.shape", "bot:alpha.color", "bot:alpha.eyes", "bot:alpha.temper", "bot:alpha.material", "bot:alpha.speed", "bot:alpha.effort", "bot:alpha.visualAnswers", "bot:alpha.ownWork", "bot:alpha.lan"])
        XCTAssertTrue(model.botTabs("luna").flatMap(\.entries).isEmpty)
    }

    func testLookWritesThroughSettingsKeepsSeedAndRestoresRejectedChanges() async throws {
        let (client, model) = await make(app: .moss)
        let before = try await client.bots().first { $0.id == "alpha" }
        for (key, value) in [("material", "glow"), ("shape", "cup"), ("eyes", "calm"), ("temper", "slow"), ("color", "mint"), ("name", "Meadow")] {
            let accepted = await model.saveLook(bot: "alpha", key: key, value: value)
            XCTAssertTrue(accepted)
        }
        let current = try await client.bots().first { $0.id == "alpha" }
        XCTAssertEqual(current?.name, "Meadow")
        XCTAssertEqual(current?.face, BotFaceSpec(shape: "cup", color: "mint", eyes: "calm", temper: "slow", seed: before?.face?.seed, material: "glow"))
        let reopened = SettingsModel(client: client)
        await reopened.load()
        XCTAssertEqual(reopened.entry(id: "bot:alpha.color")?.value, .text("mint"))
        await client.setNextSettingsRefusal("Change refused")
        let refused = await reopened.saveLook(bot: "alpha", key: "color", value: "gold")
        XCTAssertFalse(refused)
        XCTAssertEqual(reopened.error(for: try XCTUnwrap(reopened.entry(id: "bot:alpha.color"))), "Change refused")
        XCTAssertEqual(reopened.entry(id: "bot:alpha.color")?.value, .text("mint"))
        for (key, value) in [("color", "#000000"), ("material", "unknown"), ("seed", "1"), ("name", String(repeating: "a", count: 81))] {
            let accepted = await reopened.saveLook(bot: "alpha", key: key, value: value)
            XCTAssertFalse(accepted)
        }
        let calls = await client.settingsSetCalls
        XCTAssertEqual(calls.count, 6)
    }

    func testAChangeOnATabsPageReachesTheEngine() async throws {
        let (client, code) = await make(app: .code)
        let entry = code.sections.first { $0.id == "appearance" }!.entries.first { $0.id == "ui.appearance" }!
        let dark = code.choices(for: entry).first { $0.value == .text("dark") }!
        await code.choose(entry, value: dark.value, choice: dark)
        let sets = await client.settingsSetCalls
        XCTAssertEqual(sets.last?.id, "ui.appearance")
        XCTAssertEqual(sets.last?.value, .text("dark"))
    }
}
