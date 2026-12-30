import XCTest
@testable import MossPhoneKit

/// What the desktop's Settings has beside its lists, from the phone: the account, the guide, the settings file, other agents and the pickers.
@MainActor
final class AccountSettingsTests: XCTestCase {
    private func make() async -> (FakeEngineClient, SettingsModel) {
        let client = FakeEngineClient(scenario: .work)
        let model = SettingsModel(client: client, app: .code, version: "1.0 (1)")
        await model.load()
        await model.host.refresh()
        return (client, model)
    }

    func testTheAccountSignsOutAndInAndTheSignInWaitsForTheBrowserThere() async {
        let (_, model) = await make()
        let host = model.host
        XCTAssertEqual(host.accounts[""], HostAccount(signedIn: true, who: "Sam"))
        XCTAssertEqual(model.tabs.first?.id, "account")
        XCTAssertEqual(model.tabs.first.map { model.tabLine($0) }, "Sam")
        await host.signOut("")
        XCTAssertEqual(host.accounts[""], HostAccount(signedIn: false))
        await host.signIn(.google, "")
        XCTAssertTrue(host.signingIn.contains(""), "the page is open on the environment")
        await host.loadAccount("")
        XCTAssertFalse(host.signingIn.contains(""))
        XCTAssertEqual(host.accounts[""]?.signedIn, true)
    }

    func testAnEnvironmentWithoutThemShowsNoneOfTheNewPages() async {
        let client = FakeEngineClient(scenario: .quiet)
        let model = SettingsModel(client: client, app: .code)
        await model.load(); await model.host.refresh()
        XCTAssertFalse(model.offersAccount)
        XCTAssertNil(model.host.accounts[""])
        XCTAssertTrue(model.search("Settings file").isEmpty)
    }

    func testTheRequestsNameTheEnvironmentOnlyWhereItIsAnotherOne() throws {
        XCTAssertEqual(HostRequest.account(on: nil).params, "{}")
        XCTAssertEqual(HostRequest.signIn(.discord, on: "Laptop").params, #"{"computer":"Laptop","provider":"discord"}"#)
        XCTAssertEqual(try HostRequest.account(on: nil).answer(#"{"signedIn":true,"user":{"id":"1","email":"a@example.com"}}"#) { $0 }, HostAccount(signedIn: true, who: "a@example.com"))
        // An address is never handed to a phone: an answer without `opened` is no sign-in here.
        XCTAssertThrowsError(try HostRequest.signIn(.google, on: nil).answer(#"{"url":"https://example.com"}"#) { $0 })
    }

    func testTheSettingsFileIsSavedKeptThroughAClashAndRefusedWhereItCantBeRead() async {
        let (client, model) = await make()
        let edit = SettingsFileEdit(client: client, environment: model.selectedList!.computer)
        await edit.load()
        XCTAssertTrue(edit.loaded)
        XCTAssertEqual(edit.hidden, 1)
        XCTAssertTrue(edit.text.contains("••••••"), "a key stays on the environment")
        XCTAssertFalse(edit.maySave)
        edit.text = edit.text.replacingOccurrences(of: #""system""#, with: #""dark""#)
        XCTAssertTrue(edit.maySave)
        // The file changed there meanwhile: nothing is written, and the words stay.
        let other = SettingsFileEdit(client: client, environment: model.selectedList!.computer)
        await other.load()
        other.text += "\n"
        let first = await other.save()
        XCTAssertTrue(first)
        let refused = await edit.save()
        XCTAssertFalse(refused)
        XCTAssertTrue(edit.clash)
        XCTAssertTrue(edit.dirty)
        let replaced = await edit.save(replace: true)
        XCTAssertTrue(replaced)
        XCTAssertFalse(edit.dirty)
        edit.text = "{ no"
        let broken = await edit.save()
        XCTAssertFalse(broken)
        XCTAssertEqual(edit.problem, .invalid("Line 3: a comma is missing."))
        XCTAssertEqual(edit.text, "{ no")
        await edit.load()
        XCTAssertTrue(edit.text.contains(#""dark""#), "the environment has what was saved")
    }

    func testOtherAgentsAreLookedAtAndTakenOverOneByOne() async throws {
        let (client, _) = await make()
        let found = try await client.host(.otherAgents)
        XCTAssertEqual(found.map(\.name), ["Claude Code"])
        XCTAssertEqual(found[0].items.map(\.here), [false, false, false, true])
        XCTAssertEqual(found[0].left.map(\.kind), ["deny"])
        XCTAssertEqual(found[0].near, "accept-edits")
        let taken = try await client.host(.takeOver(["o_rules", "o_docs"]))
        XCTAssertEqual(taken.map(\.ok), [true, false])
    }

    func testAPlaceSeveralPluginsCouldFillIsPicked() async throws {
        let (_, model) = await make()
        await model.host.loadOnePicks()
        let pick = try XCTUnwrap(model.host.onePicks?.first)
        XCTAssertEqual(pick.fillers.map(\.name), ["Apple Notes", "Notes"])
        await model.host.choose(pick.fillers[1], for: pick)
        XCTAssertEqual(model.host.onePicks?.first?.active, "mcp-notes#notes")
        XCTAssertThrowsError(try HostRequest.onePicks.answer("{}") { $0 })
        XCTAssertEqual(try HostRequest.onePicks.answer(#"{"points":[{"point":"a","title":"A","fillers":[{"pluginId":"p","entryId":"e","name":"P"}]}]}"#) { $0 }, [], "one filler is no choice")
    }

    func testAFileThePersonPickedForAPluginIsTakenBack() async throws {
        let (client, _) = await make()
        let files = try await client.host(.pickedFiles("weather"))
        XCTAssertEqual(files, [PickedFile(id: "g_1", path: "/Users/me/Documents/forecast.csv", folder: false, writes: false)])
        _ = try await client.host(.takeBack(files[0], from: "weather"))
        let left = try await client.host(.pickedFiles("weather"))
        XCTAssertTrue(left.isEmpty)
    }

    func testARelayServersAddressIsAField() async throws {
        let (_, model) = await make()
        let entry = try XCTUnwrap(model.entry(id: "links.relayAddress"))
        XCTAssertEqual(entry.knownKind, .text)
        XCTAssertTrue(model.canEdit(entry))
    }
}
