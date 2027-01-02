import Foundation
import SwiftUI
import XCTest
@testable import MossPhoneKit

/// Red-first unit tests for the one settings list on iPhone (MOSS and MOSS Code).
@MainActor
final class SettingsTests: XCTestCase {
    private func make(_ scenario: FakeEngineClient.Scenario = .idle, app: PhoneApp = .moss) -> (FakeEngineClient, SettingsModel) {
        let client = FakeEngineClient(scenario: scenario)
        let model = SettingsModel(client: client, app: app, version: "1.0 (1)")
        return (client, model)
    }

    func testTypingWhileSaveIsOnItsWayKeepsTheNewDraft() async throws {
        let (client, model) = make()
        await model.load()
        let field = try XCTUnwrap(model.entry(id: "bot:alpha.name"))
        model.setDraft("Meadow", for: field)
        await client.beforeNextSetting { await model.setDraft("Meadow Lane", for: field) }
        await model.setText(field, text: "Meadow")
        XCTAssertEqual(model.entry(id: field.id)?.value, .text("Meadow"))
        XCTAssertEqual(model.draft(for: field), "Meadow Lane")
    }

    func testSectionsOrderAppFilteringAndUnknownKindSkipped() async {
        let (_, moss) = make(app: .moss)
        await moss.load()
        XCTAssertFalse(moss.olderMoss)
        XCTAssertEqual(moss.selectedEnvironment, "Studio")
        XCTAssertEqual(moss.sections.map(\.id), ["account", "keys", "devices", "appearance", "notifications", "tools", "opensky", "telemetry", "levels", "plugin:weather", "plugin:moss/voice", "bot:alpha"])
        let mossIds = moss.sections.flatMap(\.entries).map(\.id)
        XCTAssertTrue(mossIds.contains("bot:alpha.name"))
        XCTAssertTrue(mossIds.contains("bot:alpha.visualAnswers"))
        XCTAssertFalse(mossIds.contains("plugin:moss/settings.appearance.textSize"), "moss-code only")
        XCTAssertFalse(mossIds.contains("computers.mode"), "moss-code only")
        XCTAssertFalse(mossIds.contains("future.widget"), "unknown kind must be skipped")

        let (_, code) = make(app: .code)
        await code.load()
        XCTAssertEqual(code.sections.map(\.id), ["account", "keys", "devices", "appearance", "notifications", "tools", "opensky", "telemetry", "levels", "plugin:weather", "plugin:moss/voice"])
        let codeIds = code.sections.flatMap(\.entries).map(\.id)
        XCTAssertTrue(codeIds.contains("plugin:moss/settings.appearance.textSize"))
        XCTAssertTrue(codeIds.contains("computers.mode"))
        XCTAssertFalse(mossIds.contains("coding.startLevel"))
        XCTAssertTrue(codeIds.contains("coding.startLevel"))
        XCTAssertEqual(code.entry(id: "coding.startLevel")?.choices?.count, 5)
        XCTAssertFalse(codeIds.contains("bot:alpha.name"), "moss only")
        XCTAssertFalse(codeIds.contains("future.widget"), "unknown kind must be skipped")
    }

    func testMaterialUsesTheBotsSettingsChoice() async throws {
        let (client, moss) = make()
        await moss.load()
        let entry = try XCTUnwrap(moss.entry(id: "bot:alpha.material"))
        XCTAssertEqual(moss.choices(for: entry).map(\.title), ["Flat", "Glow", "Clay", "Glass", "Fold"])
        await moss.choose(entry, value: .text("glow"))
        let calls = await client.settingsSetCalls
        XCTAssertEqual(calls.map(\.id), ["bot:alpha.material"])
        XCTAssertEqual(moss.entry(id: entry.id)?.value, .text("glow"))
    }

    func testEachEditableKindSendsTheRightSettingsSet() async throws {
        // Toggle + text + choice + choicesFrom + secret in MOSS
        let (client, moss) = make(app: .moss)
        await moss.load()

        let toggle = try XCTUnwrap(moss.entry(id: "plugin:moss/notifications.needsYou"))
        await moss.setToggle(toggle, to: false)
        XCTAssertEqual(moss.entry(id: "plugin:moss/notifications.needsYou")?.value, .bool(false))

        let appearance = try XCTUnwrap(moss.entry(id: "ui.appearance"))
        await moss.choose(appearance, value: .text("dark"))
        XCTAssertEqual(moss.entry(id: "ui.appearance")?.value, .text("dark"))

        let modelEntry = try XCTUnwrap(moss.entry(id: "model.default"))
        await moss.loadChoices(for: modelEntry)
        let choicesCalls = await client.settingsChoicesCalls
        XCTAssertEqual(choicesCalls.count, 1)
        XCTAssertEqual(choicesCalls[0].computer, "Studio")
        XCTAssertEqual(choicesCalls[0].list, "models")
        XCTAssertEqual(moss.choices(for: modelEntry).map(\.value), [.text("fireworks/kimi-k3"), .text("anthropic/claude-sonnet"), .text("openai/gpt-5")])
        await moss.choose(modelEntry, value: .text("anthropic/claude-sonnet"))
        XCTAssertEqual(moss.entry(id: "model.default")?.value, .text("anthropic/claude-sonnet"))

        // Only beside a list that isn't all there is can another value be typed.
        XCTAssertNil(moss.typedChoice("my own", for: modelEntry))
        await client.setSettingsChoices("models", moss.choices(for: modelEntry), more: true)
        await moss.loadChoices(for: modelEntry)
        XCTAssertEqual(moss.typedChoice("  声-9 ", for: modelEntry), "声-9")
        XCTAssertNil(moss.typedChoice("   ", for: modelEntry))
        XCTAssertNil(moss.typedChoice("openai/gpt-5", for: modelEntry))

        let reset = SettingChoice(value: .null, title: "Default")
        var field = modelEntry
        field.value = .text("default")
        XCTAssertFalse(moss.isCurrent(reset, for: field))
        field.value = .null
        XCTAssertTrue(moss.isCurrent(reset, for: field))
        field.value = nil
        XCTAssertTrue(moss.isCurrent(reset, for: field))

        let botName = try XCTUnwrap(moss.entry(id: "bot:alpha.name"))
        await moss.setText(botName, text: "Alpha Prime")
        XCTAssertEqual(moss.entry(id: "bot:alpha.name")?.value, .text("Alpha Prime"))

        // Secret: sent to engine, never kept in model after sending; null removes it.
        let secret = try XCTUnwrap(moss.entry(id: "key:anthropic#0"))
        XCTAssertEqual(secret.set, false)
        let secretValue = "sk-ant-never-keep-on-phone-999"
        await moss.setSecret(secret, value: secretValue)
        let updatedSecret = try XCTUnwrap(moss.entry(id: "key:anthropic#0"))
        XCTAssertEqual(updatedSecret.set, true)
        XCTAssertNil(updatedSecret.value)
        // Inspect every stored property on SettingsModel to ensure the secret is never retained.
        let modelDump = String(describing: moss.environments) + String(describing: moss.drafts) + String(describing: moss.rowErrors)
        XCTAssertFalse(modelDump.contains(secretValue), "secret must never be kept in the model after sending")

        await moss.setSecret(updatedSecret, value: nil)
        XCTAssertEqual(moss.entry(id: "key:anthropic#0")?.set, false)

        let calls = await client.settingsSetCalls
        XCTAssertEqual(calls.map(\.id), [
            "plugin:moss/notifications.needsYou",
            "ui.appearance",
            "model.default",
            "bot:alpha.name",
        ], "a key goes its own way, never by the plain call")
        XCTAssertEqual(calls[0].value, .bool(false))
        XCTAssertEqual(calls[1].value, .text("dark"))
        XCTAssertEqual(calls[2].value, .text("anthropic/claude-sonnet"))
        XCTAssertEqual(calls[3].value, .text("Alpha Prime"))
        let typed = await client.typedValuesTaken
        XCTAssertEqual(typed, 1)
        XCTAssertTrue(calls.allSatisfy { !$0.confirmed })

        // Number in MOSS Code
        let (codeClient, code) = make(app: .code)
        await code.load()
        let textSize = try XCTUnwrap(code.entry(id: "plugin:moss/settings.appearance.textSize"))
        await code.setNumber(textSize, text: "16")
        XCTAssertEqual(code.entry(id: "plugin:moss/settings.appearance.textSize")?.value, .number(16))
        await code.setNumber(textSize, text: "not-a-number")
        XCTAssertNotNil(code.error(for: textSize))
        let codeCalls = await codeClient.settingsSetCalls
        XCTAssertEqual(codeCalls.count, 1)
        XCTAssertEqual(codeCalls[0].value, .number(16))
    }

    func testDownloadWaitsForThePersonAndShowsTheSizeFromTheEnvironment() async throws {
        let (client, model) = make(app: .code)
        await model.load()
        let choice = SettingChoice(value: .text("on"), title: "Download now")
        let entry = SettingsEntry(id: "model.localFiles", section: "models", title: "Local model download", kind: "choice", choices: [choice], value: .text("waiting"), downloadBytes: 12345)
        await model.choose(entry, value: choice.value, choice: choice)
        XCTAssertEqual(model.pendingConfirmation?.entry.downloadBytes, 12345)
        model.cancelConfirmation()
        let calls = await client.settingsSetCalls
        XCTAssertTrue(calls.isEmpty)
    }

    func testConfirmOptionSendsNothingUntilConfirmed() async throws {
        let (client, model) = make(app: .moss)
        await model.load()
        let level = try XCTUnwrap(model.entry(id: "computer.level"))
        XCTAssertEqual(level.change, .confirm)
        XCTAssertEqual(level.choices?.map(\.title), ["Ask if risky", "Fully automatic"])

        var old = level
        old.value = .text("read-only")
        old.choices?.append(SettingChoice(value: .text("read-only"), title: "Read only"))
        XCTAssertEqual(old.forBotSettings.value, .text("read-only"))
        XCTAssertFalse(old.forBotSettings.helpInline)
        var current = level
        current.value = .text("ask-risky")
        current.help = SettingsEntry.previousBotLevel
        XCTAssertTrue(current.forBotSettings.helpInline)

        // Lowering to a non-confirm option sends immediately without confirmation.
        await model.choose(level, value: .text("ask-risky"))
        XCTAssertNil(model.pendingConfirmation)
        var calls = await client.settingsSetCalls
        XCTAssertEqual(calls.count, 1)
        XCTAssertEqual(calls[0].value, .text("ask-risky"))
        XCTAssertFalse(calls[0].confirmed)

        // Choosing a confirm option sends NOTHING until confirmed.
        let afterLower = try XCTUnwrap(model.entry(id: "computer.level"))
        await model.choose(afterLower, value: .text("automatic"))
        XCTAssertNotNil(model.pendingConfirmation)
        XCTAssertEqual(model.pendingConfirmation?.choice.title, "Fully automatic")
        calls = await client.settingsSetCalls
        XCTAssertEqual(calls.count, 1, "confirm option must send nothing before confirmation")
        XCTAssertEqual(model.entry(id: "computer.level")?.value, .text("ask-risky"))

        // Cancelling clears confirmation and still sends nothing.
        model.cancelConfirmation()
        XCTAssertNil(model.pendingConfirmation)
        calls = await client.settingsSetCalls
        XCTAssertEqual(calls.count, 1)

        // Confirming sends with confirmed: true.
        await model.choose(afterLower, value: .text("automatic"))
        let asked = try XCTUnwrap(model.pendingConfirmation)
        // The question is gone before its button's task runs, as iOS does it.
        model.cancelConfirmation()
        await model.confirm(asked)
        XCTAssertNil(model.pendingConfirmation)
        calls = await client.settingsSetCalls
        XCTAssertEqual(calls.count, 2)
        XCTAssertEqual(calls[1].value, .text("automatic"))
        XCTAssertTrue(calls[1].confirmed)
        XCTAssertEqual(model.entry(id: "computer.level")?.value, .text("automatic"))
    }

    func testHereAndNoSendNothing() async throws {
        let (client, model) = make(app: .moss)
        await model.load()

        let here = try XCTUnwrap(model.entry(id: "screen.permissions"))
        XCTAssertEqual(here.change, .here)
        XCTAssertEqual(here.hereLine, "Do this on Studio")
        XCTAssertFalse(model.canEdit(here))
        await model.setText(here, text: "x")
        await model.choose(here, value: .text("x"))
        await model.setToggle(here, to: true)

        let readonly = try XCTUnwrap(model.entry(id: "devices.main"))
        XCTAssertEqual(readonly.change, .no)
        XCTAssertFalse(model.canEdit(readonly))
        await model.setText(readonly, text: "Laptop")
        await model.choose(readonly, value: .text("Laptop"))

        let calls = await client.settingsSetCalls
        XCTAssertTrue(calls.isEmpty, "here and no entries must send nothing")
    }

    func testEngineRefusalIsShownAsIsUnderTheRow() async throws {
        let (client, model) = make(app: .moss)
        await model.load()
        let sounds = try XCTUnwrap(model.entry(id: "plugin:moss/notifications.sounds"))
        await client.setNextSettingsRefusal("Sounds can't be changed right now on Studio")
        await model.setToggle(sounds, to: true)
        XCTAssertEqual(model.error(for: sounds), "Sounds can't be changed right now on Studio")

        // A later successful change clears that row's refusal.
        await model.setToggle(sounds, to: true)
        XCTAssertNil(model.error(for: sounds))
    }

    func testOfflineEnvironmentShowsAsOfAndSendsNothing() async throws {
        let (client, model) = make(app: .moss)
        await model.load()
        model.selectedEnvironment = "Laptop"
        let status = try XCTUnwrap(model.offlineAsOfText(now: SampleData.now))
        XCTAssertTrue(status.contains("as of "), "expected 'as of <time>', got: \(status)")

        let appearance = try XCTUnwrap(model.entry(id: "ui.appearance"))
        XCTAssertFalse(model.canEdit(appearance), "offline environment is read-only")
        await model.choose(appearance, value: .text("light"))
        let calls = await client.settingsSetCalls
        XCTAssertTrue(calls.isEmpty)
    }

    func testOlderMossShowsPlainLineAndKeepsPhoneSettings() async {
        let (client, model) = make(app: .moss)
        await client.setOlderSettings(true)
        await model.load()
        XCTAssertTrue(model.olderMoss)
        XCTAssertTrue(model.environments.isEmpty)
        XCTAssertTrue(model.sections.isEmpty)
        XCTAssertFalse(model.olderMossLine.isEmpty)
        XCTAssertEqual(model.computer?.name, "Studio", "phone's own pairing settings stay")
    }

    func testSettingsChangedEventUpdatesOpenScreen() async {
        let (client, model) = make(app: .moss)
        await model.load()
        XCTAssertEqual(model.entry(id: "ui.appearance")?.value, .text("system"))

        var updated = SampleData.settingsEnvironments
        if let idx = updated[0].entries.firstIndex(where: { $0.id == "ui.appearance" }) {
            updated[0].entries[idx].value = .text("light")
        }
        await client.setSettingsEnvironments(updated)
        model.apply(.settingsChanged(computer: "Studio", ids: ["ui.appearance"]))
        await model.reloadTask?.value
        XCTAssertEqual(model.entry(id: "ui.appearance")?.value, .text("light"))
        XCTAssertEqual(model.selectedEnvironment, "Studio")
    }

    func testAnOlderMossTakesNoKeyFromThePhoneAndThePageSaysToUpdateIt() async throws {
        let (client, model) = make(app: .moss)
        await model.load()
        await client.setTakesKeys(false)
        let entry = try XCTUnwrap(model.entry(id: "key:anthropic#0"))
        let saved = await model.setSecret(entry, value: "made-up-key")
        XCTAssertFalse(saved)
        XCTAssertEqual(model.error(for: entry), "Update MOSS on Studio first: it is too old to take a key from this phone.")
        let typed = await client.typedValuesTaken, plain = await client.settingsSetCalls
        XCTAssertEqual(typed, 0); XCTAssertTrue(plain.isEmpty)
    }

    func testBeforeTheEnvironmentAnswersSettingsSaysThatTheRestIsLoadingOrThatItIsOff() async throws {
        let (_, waiting) = make(.loading)
        XCTAssertEqual(waiting.waiting, .loading)
        XCTAssertEqual(waiting.waitingText, "Loading your environment's settings")
        let load = Task { await waiting.load() }
        while waiting.computer == nil { await Task.yield() }
        XCTAssertEqual(waiting.waitingText, "Loading \(try XCTUnwrap(waiting.computer?.name))'s settings")
        load.cancel()

        let (_, off) = make(.unreachable)
        await off.load()
        XCTAssertEqual(off.waiting, .away)
        XCTAssertEqual(off.waitingText, "\(try XCTUnwrap(off.computer?.name)) is off or can't be reached. Its settings show here once it's back.")

        let (client, model) = make(app: .moss)
        await client.setFail(.init("no answer"))
        await model.load()
        XCTAssertEqual(model.waiting, .failed)
        await model.reloadSettings(); await model.host.refresh()
        XCTAssertNil(model.waiting)
        XCTAssertNil(model.waitingText)
    }

    func testSettingsScreenConstructsForBothAppsAndUsesEnvironmentWord() {
        let (_, mossModel) = make(app: .moss)
        _ = SettingsScreen(model: mossModel, appName: "MOSS", onUnpaired: {}, onDone: {})
        let (_, codeModel) = make(app: .code)
        _ = SettingsScreen(model: codeModel, appName: "MOSS Code", onUnpaired: {}, onDone: {})
        XCTAssertFalse(mossModel.olderMossLine.localizedCaseInsensitiveContains("computer"))
    }

    func testAOneLineSettingTakesReturnAsItsSaveAndNoBreak() {
        XCTAssertNil(SettingEntryRow.oneLine("http://a", "http://ab"))
        for (old, new) in [("http://a:1", "http://a:1\n"), ("http://a:1", "http://a\n:1"), ("", "\n")] {
            let line = SettingEntryRow.oneLine(old, new)
            XCTAssertEqual(line?.words, old); XCTAssertEqual(line?.done, true)
        }
        let pasted = SettingEntryRow.oneLine("", "http://a:1\n")
        XCTAssertEqual(pasted?.words, "http://a:1"); XCTAssertEqual(pasted?.done, false)
        XCTAssertEqual(SettingEntryRow.oneLine("", "one\r\ntwo\n")?.words, "one two")
    }
}
