import XCTest
@testable import MossPhoneKit

/// Settings' own pages of the paired environment: what a person holding only the phone can find and change there, in both apps.
@MainActor
final class HostSettingsTests: XCTestCase {
    private func make(_ app: PhoneApp = .moss) async -> (FakeEngineClient, SettingsModel) {
        let client = FakeEngineClient(scenario: .quiet)
        let model = SettingsModel(client: client, app: app, version: "1.0 (1)")
        await model.load()
        await model.host.refresh()
        return (client, model)
    }
    private func answer(_ client: FakeEngineClient, _ kind: CardOption.Kind) async throws {
        let card = try await client.cards().last!
        try await client.answer(card: card, option: card.options.first { $0.kind == kind }!, children: [])
    }

    func testTheTabsAreTheDesktopsWithPluginFieldsUnderPlugins() async {
        for app in [PhoneApp.moss, .code] {
            let (_, model) = await make(app)
            XCTAssertEqual(model.tabs.map(\.title), ["Account", "Keys and sign-ins", "Devices", "Appearance", "Notifications", "Plugins", "Tools", "OpenSky", "Private files", "Telemetry", "Approval level", "Voice"])
            XCTAssertEqual(model.fields(ofPlugin: "weather").map { SettingsModel.nameInTab($0) }, ["Units", "Home town", "Severe weather only"])
            let ids = model.tabs.flatMap(\.entries).map(\.id)
            XCTAssertEqual(ids.count, Set(ids).count, "each setting is under one tab")
            XCTAssertTrue(model.tabs.allSatisfy { !model.tabLine($0).isEmpty }, "every tab says a line")
        }
    }

    func testTheListIsReadAsAnOpenPageOnlyWhileOneIs() async {
        let client = FakeEngineClient()
        let model = SettingsModel(client: client, app: .code, version: "1.0 (1)")
        await model.load()
        var looks = await client.settingsLooks
        XCTAssertEqual(looks, 0)
        model.openPages += 1
        await model.reloadSettings()
        model.openPages -= 1
        await model.reloadSettings()
        looks = await client.settingsLooks
        XCTAssertEqual(looks, 1)
        XCTAssertFalse(model.environments.isEmpty)
    }
    func testAnOlderMossAndAnotherEnvironmentKeepTheListsOwnTabs() async {
        let (client, model) = await make()
        model.selectedEnvironment = "Laptop"
        XCTAssertFalse(model.hostHere)
        XCTAssertEqual(model.tabs.map(\.id), ["appearance", "levels"])
        await client.setHostPagesOffered(false)
        let older = SettingsModel(client: client)
        await older.load(); await older.host.refresh()
        XCTAssertTrue(older.tabsReady)
        XCTAssertEqual(older.tabs, older.appSections)
    }

    func testPagesThatWereNeverReadAreSaidToBeMissingUntilTheyAre() async {
        let client = FakeEngineClient(scenario: .quiet)
        let model = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await model.load()
        XCTAssertFalse(model.pagesMissing, "nothing is said before they were asked for")
        await client.setFail(.init("no answer"))
        await model.host.refresh()
        XCTAssertTrue(model.pagesMissing)
        XCTAssertFalse(model.tabs.contains { $0.id == "privacy" })
        await model.host.refresh()
        XCTAssertFalse(model.pagesMissing)
        XCTAssertTrue(model.tabs.contains { $0.id == "privacy" })
        // Read once, they stay through a later failure, and so does nothing to say.
        await client.setFail(.init("no answer"))
        await model.host.refresh()
        XCTAssertFalse(model.pagesMissing)
        XCTAssertTrue(model.hostHere)
        // Too old for them: nothing a second try could bring.
        await client.setHostPagesOffered(false)
        let older = SettingsModel(client: client)
        await older.load(); await older.host.refresh()
        XCTAssertFalse(older.pagesMissing)
    }

    func testAPluginIsSwitchedMutedAndRemovedWithTheEnginesOneCard() async throws {
        let (client, model) = await make()
        let host = model.host
        let weather = try XCTUnwrap(host.plugins.first { $0.id == "weather" })
        await host.setPlugin(weather, enabled: false)
        XCTAssertEqual(host.plugins.first { $0.id == "weather" }?.stateWords, "Off")
        await host.loadMuted()
        await host.setMuted(weather, true)
        XCTAssertEqual(host.muted, ["weather"])
        await host.setMuted(weather, false)
        XCTAssertEqual(host.muted, [])
        XCTAssertFalse(try XCTUnwrap(host.plugins.first { $0.id == "moss/web" }).removable, "what came with MOSS is switched off, never removed")

        await host.remove(weather)
        XCTAssertEqual(host.notes["remove:weather"], HostSettingsModel.cardNote)
        let cards = try await client.cards()
        XCTAssertEqual(cards.map(\.id), [host.raisedCard], "one card, the engine's own")
        XCTAssertNotNil(host.plugins.first { $0.id == "weather" }, "nothing goes before the answer")
        try await answer(client, .approve)
        await model.cardSettled(); await host.refresh()
        XCTAssertNil(host.plugins.first { $0.id == "weather" })
        XCTAssertNil(host.raisedCard); XCTAssertTrue(host.notes.isEmpty)
    }

    func testAPluginsOwnFieldsChangeAndTheOneThatAsksRaisesItsCard() async throws {
        let (client, model) = await make()
        let units = try XCTUnwrap(model.entry(id: "plugin:weather.units"))
        await model.choose(units, value: .text("imperial"))
        let sets = await client.settingsSetCalls
        XCTAssertEqual(sets.map(\.id), ["plugin:weather.units"])
        let severe = try XCTUnwrap(model.entry(id: "plugin:weather.severeOnly"))
        XCTAssertTrue(model.canEdit(severe))
        await model.setToggle(severe, to: true)
        XCTAssertEqual(model.error(for: severe), HostSettingsModel.cardNote)
        let last = await client.hostCalls.last { $0.method == "plugin.settings.set" }
        XCTAssertEqual(last?.params, #"{"id":"weather","key":"severeOnly","noSecret":true,"value":true}"#)
        let speak = try XCTUnwrap(model.entry(id: "plugin:moss/voice.speakReplies"))
        await model.setToggle(speak, to: true)
        XCTAssertEqual(model.entry(id: speak.id)?.value, .bool(true), "Speak replies is MOSS's too")
    }

    func testOneToolAtATimeAndEveryToolOfAPlugin() async throws {
        let (_, model) = await make()
        let host = model.host
        await host.loadTools()
        func web() -> HostToolGroup { host.tools!.first { $0.server == "web" }! }
        XCTAssertNil(web().permission, "set apart")
        await host.setTool(server: "web", tool: "WebFetch", permission: .deny)
        XCTAssertEqual(web().tools.map(\.permission), [.allow, .deny])
        await host.setTool(server: "web", tool: nil, permission: .ask)
        XCTAssertEqual(web().permission, .ask)
        await host.setTool(server: "web", tool: "WebSearch", availability: .off)
        XCTAssertEqual(web().tools.first?.availability, .off)
        XCTAssertEqual(host.botName(web().tools[1].rules[0].bot), "Alpha")
        await host.takeBack(server: "web", tool: "WebFetch", bot: "alpha")
        XCTAssertTrue(web().tools[1].rules.isEmpty)
    }

    /// A list asked for before a change and answered after it doesn't put the old choice back.
    func testAnAnswerThatComesLateDoesntUndoAChoice() async throws {
        let (client, model) = await make()
        let host = model.host
        await host.loadTools()
        await client.lateAnswer(to: "tool.permissions")
        let early = Task { await host.loadTools() }
        while !(await client.holdsAnswer()) { try await Task.sleep(for: .milliseconds(10)) }
        await host.setTool(server: "web", tool: "WebFetch", permission: .deny)
        await client.lateAnswer(to: nil)
        await early.value
        XCTAssertEqual(host.tools?.first { $0.server == "web" }?.tools.map(\.permission), [.allow, .deny])
    }

    func testAConnectorsToolsStandInTheEnginesTwoGroupsAndAGroupIsSetAtOnce() async throws {
        let (client, model) = await make()
        let host = model.host
        await host.loadTools()
        func notes() -> HostToolGroup { host.tools!.first { $0.server == "notes" }! }
        XCTAssertEqual(notes().parts.map(\.title), ["Read only", "Can change things"])
        XCTAssertEqual(notes().parts.map(\.tools.count), [11, 14])
        XCTAssertEqual(host.waitingTools.map(\.plugin), ["moss/slack"], "a connector that isn't connected yet has no tools to show")
        // One that marks none of its tools: one group, all at Ask, and a line that says why.
        let billing = try XCTUnwrap(host.tools?.first { $0.server == "billing" })
        XCTAssertEqual(billing.parts.map(\.title), ["Can change things"])
        XCTAssertEqual(billing.permission, .ask)
        XCTAssertEqual(billing.unmarkedLine, "Billing doesn't say which of its tools only read, so all of them start at Ask.")
        XCTAssertNil(notes().unmarkedLine)
        await host.setTools(server: "notes", part: notes().parts[1], permission: .deny)
        XCTAssertEqual(notes().parts[1].permission, .deny)
        XCTAssertNil(notes().parts[0].permission, "the other group stays as it was")
        let last = await client.hostCalls.last { $0.method == "tool.setPermission" }
        XCTAssertTrue(last?.params.contains(#""tools":["create_page","#) == true, "each tool by its name: \(last?.params ?? "")")
        // What a card kept for the coding sessions is on its tool's row, and is taken back there.
        let kept = try XCTUnwrap(notes().tools.first { $0.name == "add_row" }?.rules.first)
        XCTAssertEqual(host.botName(kept.bot), "Coding sessions")
        await host.takeBack(server: "notes", tool: "add_row", bot: kept.bot)
        XCTAssertEqual(notes().tools.first { $0.name == "add_row" }?.rules, [])
    }

    func testPrivateFilesAreAddedAndRemoved() async {
        let (_, model) = await make()
        let host = model.host
        XCTAssertEqual(host.rules.map(\.place), ["~/Private", "~/Documents/taxes.pdf"])
        let added = await host.addPrivate(" ~/Journal ")
        XCTAssertTrue(added)
        XCTAssertEqual(host.rules.last?.place, "~/Journal")
        await host.removePrivate(host.rules[0])
        XCTAssertEqual(host.rules.map(\.place), ["~/Documents/taxes.pdf", "~/Journal"])
        let bad = await host.addPrivate("Journal")
        XCTAssertFalse(bad)
        XCTAssertEqual(host.notes["reads.add"], "Type a folder or file, like ~/Private.")
    }

    func testASavedSecretAndAProvidersFirstKeyAreSentOnceAndKeptNowhereHere() async throws {
        let (client, model) = await make()
        let host = model.host
        let value = UUID().uuidString
        await host.loadSecrets()
        let kept = await host.saveSecret(name: "mail", purpose: "Send the digest", value: value)
        XCTAssertTrue(kept)
        XCTAssertEqual(host.secrets?.map(\.name), ["calendar", "home-hub", "mail"])
        let gone = await host.removeSecret("mail")
        XCTAssertTrue(gone)
        XCTAssertEqual(host.secrets?.count, 2)
        await host.loadProviders()
        XCTAssertEqual(host.providers?.map(\.name), ["Groq", "Mistral", "xAI"], "the one with a key isn't offered")
        let taken = await host.saveKey(host.providers![0], key: value)
        XCTAssertTrue(taken)
        XCTAssertEqual(host.providers?.map(\.name), ["Mistral", "xAI"])
        let count = await client.typedValuesTaken
        XCTAssertEqual(count, 2)
        let calls = await client.hostCalls
        XCTAssertFalse(calls.contains { $0.params.contains(value) }, "a typed value never goes by the plain call")
        XCTAssertFalse(host.notes.values.contains { $0.contains(value) })
        await client.setHostPagesOffered(false)
        let refused = await host.saveSecret(name: "mail", purpose: "Send", value: value)
        XCTAssertFalse(refused)
        XCTAssertEqual(host.notes["secret"], "The secret may not have been saved. Look before you try again.")
        let (_, code) = await make(.code)
        await code.host.loadSecrets()
        XCTAssertNil(code.host.secrets, "the bots' secrets are MOSS's")
    }

    func testAConnectorSetUpByHandIsFilledInAndSwitchedOnFromThePhone() async throws {
        let client = FakeEngineClient(scenario: .connectToken)
        let model = SettingsModel(client: client, version: "1.0 (1)")
        let host = model.host
        await model.load()
        await host.refresh()
        func github() throws -> HostPlugin { try XCTUnwrap(host.plugins.first { $0.id == "moss/github" }) }
        let up = try XCTUnwrap(github().setUp)
        XCTAssertEqual([up.steps.count, up.steps.filter { $0.page != nil }.count], [4, 1])
        XCTAssertEqual(up.steps[0].page?.host, "github.com"); XCTAssertEqual(up.connector, "github"); XCTAssertFalse(up.signIn)
        await host.setPlugin(try github(), enabled: true)
        XCTAssertEqual(host.notes["plugin:moss/github"], "Fill in Token first: the steps on GitHub's page say where it comes from.")
        XCTAssertEqual(model.fields(ofPlugin: "moss/github").map(\.title), ["Token"])
        let value = UUID().uuidString
        let kept = await model.setSecret(model.fields(ofPlugin: "moss/github")[0], value: value)
        XCTAssertTrue(kept)
        XCTAssertEqual(model.fields(ofPlugin: "moss/github")[0].set, true)
        XCTAssertNil(model.fields(ofPlugin: "moss/github")[0].value)
        await host.setPlugin(try github(), enabled: true)
        XCTAssertTrue(try github().enabled)
        let calls = await client.hostCalls, plain = await client.settingsSetCalls
        XCTAssertFalse(calls.contains { $0.params.contains(value) }); XCTAssertTrue(plain.isEmpty)
        // Meta's one field is a plain one: it takes what is typed, and shows it.
        let id = try XCTUnwrap(model.fields(ofPlugin: "moss/meta").first)
        XCTAssertEqual(id.value, .text(""))
        await model.setText(id, text: "made-up-id")
        XCTAssertEqual(model.fields(ofPlugin: "moss/meta").map(\.value), [.text("made-up-id")])
        // A connector whose sign-in ends on the environment says how that stands.
        await host.loadSignIns("moss/slack")
        XCTAssertEqual(host.signIns["moss/slack"], [ServiceSignIn(id: 0, name: "Slack", signedIn: false, words: "Signed out")])
        XCTAssertTrue(try XCTUnwrap(host.plugins.first { $0.id == "moss/mac-calendar" }).macAsks)
    }

    /// The page of a connector on another environment: what is entered and switched goes there, and to no other.
    func testAConnectorOfAnotherEnvironmentIsFilledInAndSwitchedOnThere() async throws {
        let client = FakeEngineClient(scenario: .connectThere)
        let model = SettingsModel(client: client, version: "1.0 (1)", there: "Laptop")
        let host = model.host
        await model.load()
        await host.refresh()
        XCTAssertEqual([model.named, model.place], ["Laptop", "On Laptop"])
        func github() throws -> HostPlugin { try XCTUnwrap(host.plugins.first { $0.id == "moss/github" }) }
        let value = UUID().uuidString
        let kept = await model.setSecret(try XCTUnwrap(model.fields(ofPlugin: "moss/github").first), value: value)
        XCTAssertTrue(kept)
        await host.setPlugin(try github(), enabled: true)
        XCTAssertTrue(try github().enabled)
        let all = try await client.settingsList(computer: nil)
        XCTAssertEqual(all.filter { $0.entries.contains { $0.id == "plugin:moss/github.token" && $0.set == true } }.map(\.computer), ["Laptop"])
        let here = try await client.host(HostRequest.plugins)
        XCTAssertFalse(here.contains { $0.id == "moss/github" })
        let calls = await client.hostCalls
        XCTAssertTrue(calls.allSatisfy { !$0.params.contains(value) })
        XCTAssertEqual(calls.filter { $0.method == "plugin.setEnabled" }.map { $0.params.contains(#""computer":"Laptop""#) }, [true])
        // It goes away: nothing of another environment stands in its place.
        await client.setSettingsEnvironments(all.filter { $0.computer != "Laptop" })
        await model.reloadSettings()
        XCTAssertNil(model.selectedList)
        XCTAssertTrue(model.fields(ofPlugin: "moss/github").isEmpty)
    }

    /// Claude on Google Cloud: a key the environment has for Gemini is taken over with one press, without coming here; a model its place doesn't have is shown and
    /// can't be chosen.
    func testClaudeOnGoogleTakesOverTheKeyKeptForGeminiAndShowsWhatItsPlaceHasNot() async throws {
        let client = FakeEngineClient(scenario: .claudeOnGoogle)
        let model = SettingsModel(client: client, version: "1.0 (1)")
        let host = model.host
        await model.load()
        await host.refresh()
        await host.loadProviders()
        let provider = try XCTUnwrap(host.providers?.first { $0.plugin == "moss/model-vertex-anthropic" })
        XCTAssertEqual([provider.name, provider.saved.map(String.init) ?? ""], ["Claude on Google Cloud", "1"])
        XCTAssertNil(host.providers?.first { $0.name == "Mistral" }?.saved)
        XCTAssertEqual(host.plugins.first { $0.id == provider.plugin }?.setUp?.steps.count, 4)
        XCTAssertEqual(model.fields(ofPlugin: provider.plugin).map(\.title), ["Project ID", "Where Claude runs"])
        let taken = await host.useSavedKey(provider)
        XCTAssertTrue(taken)
        XCTAssertFalse(host.providers?.contains(provider) ?? true)
        let typed = await client.typedValuesTaken
        XCTAssertEqual(typed, 0)
        let entry = try XCTUnwrap(model.entry(id: "model.default"))
        await model.loadChoices(for: entry)
        let off = try XCTUnwrap(model.choices(for: entry).first { $0.off != nil }), on = try XCTUnwrap(model.choices(for: entry).first { $0.detail != nil })
        await model.choose(entry, value: off.value, choice: off)
        XCTAssertNotEqual(model.entry(id: "model.default")?.value, off.value)
        await model.choose(entry, value: on.value, choice: on)
        XCTAssertEqual(model.entry(id: "model.default")?.value, on.value)
    }

    func testAStepsPageIsAWebAddressOrNothing() throws {
        let row = #"{"id":"a","name":"A","state":"off","enabled":false,"source":"index","setUp":{"connector":"a","steps":[{"text":"One","url":"file:///tmp/x"},{"text":"Two","url":"https://example.com/new"},{"text":3}]}}"#
        let read = try HostRequest.plugins.answer(#"{"plugins":[\#(row)]}"#, visible: { $0 })
        XCTAssertEqual(read[0].setUp?.steps, [.init(text: "One"), .init(text: "Two", page: URL(string: "https://example.com/new"))])
    }

    func testADeviceIsRenamedMadeMainAndRemoved() async throws {
        let (client, model) = await make(.code)
        let host = model.host
        let laptop = try XCTUnwrap(host.devices.first { $0.name == "Laptop" })
        let renamed = await host.rename(laptop, to: "Travel laptop")
        XCTAssertTrue(renamed)
        XCTAssertEqual(host.devices[1].name, "Travel laptop")
        await host.makeMain(host.devices[1])
        XCTAssertEqual(host.notes["device:" + laptop.id], HostSettingsModel.cardNote)
        XCTAssertTrue(host.devices[0].isMain, "the card is not answered yet")
        try await answer(client, .approve)
        await host.refresh()
        XCTAssertEqual(host.devices.map(\.isMain), [false, true, false])
        await host.remove(host.devices[2])
        let cards = try await client.cards()
        XCTAssertEqual(cards.count, 1)
        try await answer(client, .deny)
        await host.refresh()
        XCTAssertEqual(host.devices.count, 3, "a no changes nothing")
    }

    func testEachDevicesPageOffersWhatThatDeviceCanDo() async throws {
        let main = HostDevice(id: "a", name: "Studio", isMain: true, online: true), here = HostDevice(id: "b", name: "Laptop", isSelf: true, online: true)
        let other = HostDevice(id: "c", name: "Server"), phone = HostDevice(id: "p", name: "Phone", kind: .phone, isCaller: true), old = HostDevice(id: "p", name: "Phone", kind: .phone)
        let group = [main, here, other, phone]
        XCTAssertEqual(group.map { $0.offers(in: group) }, [[.transferMain], [], [.remove], [.leave]])
        // An environment from before the group doesn't say which row is this phone's.
        let before = [main, here, other, old]
        XCTAssertEqual(before.map { $0.offers(in: before) }, [[.remove], [.makeMain], [.makeMain, .remove], [.remove]])
    }

    func testADeviceTheEnvironmentNeverConfirmedIsSaidApartAndCanOnlyBeRemoved() throws {
        let row = #"{"id":"laptop0000000002","name":"Laptop","kind":"desktop","runsCore":true,"isThis":true,"isMain":true,"online":true}"#
        let odd = #"{"id":"other00000000009","name":"Unknown","kind":"desktop","runsCore":false,"isThis":false,"isMain":false,"online":false}"#
        let devices = try HostRequest.devices.answer("{\"devices\":[\(row)],\"unconfirmed\":[\(odd)]}", visible: { $0 })
        XCTAssertEqual(devices.map(\.isUnconfirmed), [false, true])
        XCTAssertEqual(devices[1].offers(in: devices), [.remove])
        XCTAssertEqual(DevicesTab.line(devices[1], now: 0), "Environment · Not confirmed, so it isn't let in")
        XCTAssertEqual(try HostRequest.devices.answer("{\"devices\":[\(row)]}", visible: { $0 }).count, 1)
    }

    func testThisPhoneLeavesOnItsOwnRowOnceTheCardIsAnswered() async throws {
        let (client, model) = await make(.code)
        let host = model.host
        let phone = try XCTUnwrap(host.devices.first(where: \.isCaller))
        await host.leave(phone)
        XCTAssertEqual(host.notes["device:" + phone.id], HostSettingsModel.cardNote)
        XCTAssertEqual(host.devices.count, 3, "the card is not answered yet")
        try await answer(client, .approve)
        await host.refresh()
        XCTAssertFalse(host.devices.contains(where: \.isCaller))
    }

    func testASearchFindsTheEnvironmentsOwnRows() async {
        let (_, model) = await make()
        XCTAssertTrue(model.search("saved secrets").contains { $0.tabTitle == "Keys and sign-ins" })
        XCTAssertEqual(model.search("add a provider").first?.page, .provider(nil))
        XCTAssertEqual(model.search("weather").first { $0.title == "Weather" }?.page, .plugin("weather", focus: nil))
        XCTAssertEqual(model.search("private files").first?.page, .tab("privacy", focus: nil))
        XCTAssertEqual(model.search("severe").first?.page, .plugin("weather", focus: "plugin:weather.severeOnly"))
        XCTAssertEqual(model.search("laptop").first?.page, .device("laptop0000000002"))
    }

    func testTheEnginesTwoAnswersToAChange() throws {
        for json in [#"{"applied":true}"#, #"{"ok":true}"#] { XCTAssertEqual(try HostRequest.removePlugin("weather").answer(json, visible: { $0 }), .applied) }
        XCTAssertEqual(try HostRequest.removePlugin("weather").answer(#"{"applied":false,"card":"card_0a1b2c3d"}"#, visible: { $0 }), .card("card_0a1b2c3d"))
        XCTAssertThrowsError(try HostRequest.removePlugin("weather").answer("{}", visible: { $0 }))
        XCTAssertEqual(SecretPage.fitted(" " + String(repeating: "x", count: 600)).utf16.count, 500)
    }

    func testAReadRuleReadsAsItsPlaceAndUnreadableRowsAreLeftOut() throws {
        XCTAssertEqual(["Read(~/Private/**)", "Read(//opt/keys/**)", "Read(//C:/Keys/**)", "Read", #"Read(~/a\[1\].txt)"#].map(ReadRule.place(of:)),
                       ["~/Private", "/opt/keys", "C:/Keys", "Every file", "~/a[1].txt"])
        let rows = try HostRequest.plugins.answer(#"{"plugins":[{"id":"a"},{"id":"b","name":"B","state":"found","enabled":false,"source":"npm"}]}"#, visible: { $0 })
        XCTAssertEqual(rows.map(\.stateWords), ["Waits for your OK"])
    }

    func testWhatABotShouldDoIsReadThenChangedAndSavedWhole() async throws {
        let (client, model) = await make()
        let m = model.instructions(of: "alpha")
        XCTAssertFalse(m.changed, "nothing to save before the text there was read")
        await m.load()
        let there = try XCTUnwrap(m.saved)
        XCTAssertEqual(m.draft, there); XCTAssertFalse(there.isEmpty)
        m.draft = there + "\nAsk before you buy anything."
        XCTAssertTrue(m.changed)
        let saved = await m.save()
        XCTAssertTrue(saved); XCTAssertFalse(m.changed)
        let now = try await client.host(HostRequest.instructions("alpha"))
        XCTAssertEqual(now, there + "\nAsk before you buy anything.")
    }

    func testAnOlderMossShowsABotsInstructionsAndSaysWhyItCannotChangeThem() async {
        let (client, model) = await make()
        await client.keepInstructions()
        let m = model.instructions(of: "alpha")
        await m.load()
        m.draft = "Something else"
        let saved = await m.save()
        XCTAssertFalse(saved)
        XCTAssertEqual(m.note, "Update MOSS on this environment to change this here.")
        XCTAssertEqual(m.draft, "Something else", "the words stay")
    }

    /// The list says what a device is and whether it is on, short enough beside "This device"; its own page names its apps too.
    func testADevicesLineSaysWhetherItIsOn() {
        let phone = HostDevice(id: "p", name: "My phone", kind: .phone, apps: [.moss, .code], online: true, isCaller: true)
        XCTAssertEqual(DevicesTab.line(phone, now: 0, apps: false), "Phone · Online now")
        XCTAssertEqual(DevicesTab.line(phone, now: 0), "Phone · MOSS · MOSS Code · Online now")
        // Two of one name are told apart by when each was paired.
        var before = phone
        before.id = "q"; before.isCaller = false; before.online = false; before.added = 1_797_000_000_000
        XCTAssertFalse(phone.isTwin(in: [phone])); XCTAssertTrue(before.isTwin(in: [phone, before]))
        let line = DevicesTab.line(before, now: 0, apps: false, paired: true)
        XCTAssertTrue(line.hasPrefix("Phone · Paired ") && line.hasSuffix(" · Not seen yet") && line.contains("2026"), line)
    }
}
