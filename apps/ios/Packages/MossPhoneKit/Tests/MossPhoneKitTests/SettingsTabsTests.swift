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
        XCTAssertEqual(moss.tabLine(bot), "Name, Shape, Colour, Eyes, Temper, Speed, Effort, Material, Visual answers, Starts things by itself, Local network", "a bot's tab doesn't repeat the bot's name")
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

    func testWhatABotDidByItselfIsAListWithTheQuietLooksFolded() async throws {
        let (_, model) = await make(app: .moss)
        let alpha = SampleData.bots.first { $0.id == "alpha" }!
        let listing = await model.looks(of: alpha)
        let lines = try XCTUnwrap(listing?.lines)
        XCTAssertEqual(Self.shown(lines), ["failed", "did", "Looked once more, nothing to do", "did", "Looked 9 more times, nothing to do"])
        guard case .look(let last) = lines[0], case .look(let lisbon) = lines[1], case .look(let notes) = lines[3] else { return XCTFail("not the rows") }
        XCTAssertEqual(last.line, "Didn't finish"); XCTAssertNil(last.under)
        XCTAssertEqual(lisbon.line, "Three routes to Lisbon for March"); XCTAssertEqual(lisbon.under, "Wrote: I looked at March: three ways to Lisbon.")
        XCTAssertEqual(notes.under, "Done, without a message to you")
        let other = await model.looks(of: SampleData.bots.first { $0.id != "alpha" }!)
        XCTAssertEqual(other, OwnWorkListing(looks: []))
        let wire = #"{"looks":[{"at":5,"endedAt":9,"outcome":"did","found":"x","said":"y"}],"next":12}"#
        XCTAssertEqual(try JSONDecoder().decode(OwnWorkListing.self, from: Data(wire.utf8)), OwnWorkListing(looks: [OwnWorkLook(at: 5, outcome: "did", found: "x", said: "y")], next: 12))
    }
    private static func shown(_ lines: [OwnWorkListing.Line]) -> [String] { lines.map { switch $0 { case .look(let l): l.outcome; case .quiet(_, let words): words } } }

    /// The Mac and Android have the same rows.
    func testWhatIsFoldedWhatStandsByItselfAndItsDays() {
        func shown(_ looks: OwnWorkLook...) -> [String] { Self.shown(OwnWorkListing(looks: looks).lines) }
        func at(_ outcome: String, _ found: String? = nil, _ said: String? = nil) -> OwnWorkLook { OwnWorkLook(at: 1, outcome: outcome, found: found, said: said) }
        XCTAssertEqual(shown(), [])
        XCTAssertEqual(shown(at("nothing"), at("stopped"), at("failed")), ["Looked 3 times, nothing to do"])
        XCTAssertEqual(shown(at("nothing")), ["Looked once, nothing to do"])
        XCTAssertEqual(shown(at("running"), at("failed"), at("did")), ["running", "Looked once more, nothing to do", "did"])
        XCTAssertEqual(shown(at("stopped"), at("nothing"), at("later")), ["stopped", "Looked 2 times, nothing to do"])
        XCTAssertEqual(shown(at("did"), at("failed", "x", "y"), at("failed", "x")), ["did", "failed", "Looked once more, nothing to do"])
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone(identifier: "UTC")!
        let us = Locale(identifier: "en_US"), h: Int64 = 3_600_000, now: Int64 = 1_798_131_600_000 // 24 December 2026, 17:00 UTC
        func day(_ ago: Int64) -> String { OwnWorkLook(at: now - ago, outcome: "did").day(now: now, calendar: calendar, locale: us).replacingOccurrences(of: "\u{202F}", with: " ") }
        XCTAssertEqual([day(h / 2), day(24 * h), day(6 * 24 * h)], ["Today 4:30 PM", "Wed", "Dec 18"])
        func next(_ ahead: Int64) -> String { OwnWorkListing.nextWords(now + ahead, now: now, calendar: calendar, locale: us).replacingOccurrences(of: "\u{202F}", with: " ") }
        XCTAssertEqual([next(h * 11 / 10), next(16 * h), next(40 * h)], ["Next look around 6 PM", "Next look tomorrow around 9 AM", "Next look Sat around 9 AM"])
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
