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
        XCTAssertEqual(moss.sections.map(\.title), ["Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Tools", "OpenSky", "Approval level", "Weather", "Voice", "Alpha"])
        let (_, code) = await make(app: .code)
        XCTAssertEqual(code.sections.map(\.title), ["Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Tools", "OpenSky", "Approval level", "Weather", "Voice"])
        XCTAssertEqual(code.sections.map { SettingsModel.tabSymbol(for: $0.id) },
                       [.account, .key, .devices, .palette, .bell, .tools, .computerUse, .shield, .plugin, .microphone])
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
        XCTAssertEqual(moss.tabLine(bot), "Name, Shape, Colour, Eyes, Temper, Material, Visual answers", "a bot's tab doesn't repeat the bot's name")
        XCTAssertEqual(moss.phoneLine, moss.computer?.name)
    }

    func testASearchFindsASettingAndNamesItsTab() async {
        let (_, code) = await make(app: .code)
        let hits = code.search("relay")
        XCTAssertEqual(hits.map(\.title), ["Relay"])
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

    func testBotSettingsBelongOnlyToThatBot() async {
        let (_, model) = await make(app: .moss)
        XCTAssertFalse(model.appSections.contains { $0.id.hasPrefix("bot:") })
        XCTAssertFalse(model.search("visual").contains { $0.tabID.hasPrefix("bot:") })
        XCTAssertEqual(model.botTabs("alpha").map(\.id), ["look", "conversation"])
        XCTAssertEqual(model.botTabs("alpha").flatMap(\.entries).map(\.id), ["bot:alpha.name", "bot:alpha.shape", "bot:alpha.color", "bot:alpha.eyes", "bot:alpha.temper", "bot:alpha.material", "bot:alpha.visualAnswers", "bot:alpha.ownWork"])
        XCTAssertTrue(model.botTabs("luna").flatMap(\.entries).isEmpty)
    }

    func testABotsLooksSayWhatCameOfThemAndAnotherBotHasNone() async throws {
        let (_, model) = await make(app: .moss)
        let alpha = SampleData.bots.first { $0.id == "alpha" }!
        let listing = await model.looks(of: alpha)
        let looks = try XCTUnwrap(listing?.looks)
        XCTAssertEqual(Set(looks.map(\.outcome)), ["running", "did", "nothing", "stopped", "failed"])
        XCTAssertEqual(looks[0].line, "Looking now"); XCTAssertNil(looks[0].under)
        XCTAssertEqual(looks[1].line, "Three routes to Lisbon for March"); XCTAssertEqual(looks[1].under, "Wrote: I looked at March: three ways to Lisbon.")
        XCTAssertEqual(looks[2].line, "Nothing to do"); XCTAssertNil(looks[2].under)
        XCTAssertEqual(OwnWorkLook(at: 1, outcome: "did", found: "Tidy the notes").under, "Done, without a message to you")
        XCTAssertEqual(OwnWorkLook(at: 1, outcome: "failed", found: "Tidy the notes").under, "Didn't finish")
        XCTAssertEqual(OwnWorkLook(at: 1, outcome: "later").line, "Nothing to do")
        let other = await model.looks(of: SampleData.bots.first { $0.id != "alpha" }!)
        XCTAssertEqual(other?.looks, [])
        let wire = #"{"looks":[{"at":5,"endedAt":9,"outcome":"did","found":"x","said":"y"}],"next":12}"#
        XCTAssertEqual(try JSONDecoder().decode(OwnWorkListing.self, from: Data(wire.utf8)).looks, [OwnWorkLook(at: 5, outcome: "did", found: "x", said: "y")])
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
