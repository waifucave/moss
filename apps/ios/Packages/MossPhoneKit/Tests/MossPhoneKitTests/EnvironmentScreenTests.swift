import Foundation
import XCTest
@testable import MossPhoneKit

/// An environment's screen, opened where the environments are listed (MOSS Code's Environments, MOSS's Files).
@MainActor
final class EnvironmentScreenTests: XCTestCase {
    private func opened(_ name: String?, _ scenario: FakeEngineClient.Scenario) async -> (EnvironmentScreenModel, FakeEngineClient, Switched) {
        let client = FakeEngineClient(scenario: scenario), switched = Switched()
        let model = EnvironmentScreenModel(name: name, client: client) { switched.hosts.append($0.name) }
        await model.start()
        return (model, client, switched)
    }
    private final class Switched { var hosts: [String] = [] }

    func testTheEnvironmentInUseOpensItsDisplaysWithNoSwitch() async {
        let (model, _, switched) = await opened("Studio", .screenShare)
        guard case .displays(let displays) = model.step else { return XCTFail("not its displays") }
        await displays.load()
        guard case .loaded(let list) = displays.state else { return XCTFail("no displays") }
        XCTAssertFalse(list.isEmpty)
        XCTAssertEqual(switched.hosts, [])
    }

    func testAnotherPairedEnvironmentIsSwitchedToAndItsScreenOpensByItself() async {
        let (model, client, switched) = await opened("Workstation", .multiHost)
        guard case .displays = model.step else { return XCTFail("not its displays") }
        XCTAssertEqual(switched.hosts, ["Workstation"])
        let active = await client.hosts().first(where: \.isActive)?.name
        XCTAssertEqual(active, "Workstation")
    }

    func testOneThisPhoneIsNotPairedWithLeadsToPairingAndThenOpens() async {
        let (model, client, switched) = await opened("Notebook", .quiet)
        guard case .unpaired = model.step else { return XCTFail("not to pairing") }
        XCTAssertEqual(switched.hosts, [])
        let active = await client.hosts().first(where: \.isActive)?.name
        XCTAssertEqual(active, "Studio")
        model.paired(PairedComputer(id: "n", name: "Notebook", deviceName: "Phone"))
        guard case .displays = model.step else { return XCTFail("its screen did not open") }
        XCTAssertEqual(switched.hosts, ["Notebook"])
    }

    /// One of the person's environments this phone isn't connected to: it comes through the one it is, which stays.
    func testAnotherEnvironmentOfThePersonsOpensThroughTheOneThisPhoneIsConnectedTo() async throws {
        let (model, client, switched) = await opened("Notebook", .codeLayout)
        guard case .displays(let displays) = model.step else { return XCTFail("not its displays") }
        XCTAssertEqual(displays.on, "Notebook")
        XCTAssertEqual(switched.hosts, [])
        XCTAssertEqual(displays.watchModel(for: FakeScreenSamples.displays[0]).on, "Notebook")
        let asked = await client.placesAsked
        XCTAssertEqual(asked, ["Notebook"])
    }

    func testOneThatCantBeShownFromHereSaysWhy() async {
        let client = FakeEngineClient(scenario: .codeLayout)
        await client.setOlderPlaces(["Notebook"])
        let model = EnvironmentScreenModel(name: "Notebook", client: client) { _ in XCTFail("switched") }
        await model.start()
        guard case .refused(let words) = model.step else { return XCTFail("no words") }
        XCTAssertEqual(words, "Notebook can't be shown from here. If it is one of your environments, update MOSS on it.")
        await client.setOlderPlaces([])
        await model.retry()
        guard case .displays = model.step else { return XCTFail("it did not open once it could") }
    }

    /// A session's page is asked for where the session is; from an older MOSS there, the list here is read as before.
    func testASessionsPageIsAskedForWhereTheSessionIs() async {
        let client = FakeEngineClient(scenario: .browserTab)
        let model = ConversationModel(source: .session(SessionRow(id: "far", computer: "Notebook", title: "Far", status: .idle, startedAt: 0, updatedAt: 0)), client: client)
        await model.refreshBrowser()
        var asked = await client.placesAsked
        XCTAssertEqual(asked, ["Notebook"])
        await client.setOlderPlaces(["Notebook"])
        await model.refreshBrowser()
        asked = await client.placesAsked
        XCTAssertEqual(asked, ["Notebook", "Notebook", ""])
        XCTAssertNil(model.browserTab, "never another one's page")
    }

    func testFromFilesTheOnlyEnvironmentOpensAndSeveralAreAskedAbout() async {
        let (one, _, _) = await opened(nil, .screenShare)
        guard case .displays = one.step else { return XCTFail("the only one did not open") }
        XCTAssertEqual(one.name, "Studio")
        let (several, _, switched) = await opened(nil, .multiHost)
        guard case .choosing(let names) = several.step else { return XCTFail("not asked which") }
        XCTAssertEqual(names, ["Studio", "Workstation"])
        await several.pick("Workstation")
        XCTAssertEqual(switched.hosts, ["Workstation"])
    }

    func testTheEnvironmentsThisPhoneIsNotPairedWithAreListedToo() async {
        let names = await EnvironmentScreenModel.names(FakeEngineClient(scenario: .codeLayout))
        XCTAssertEqual(names, ["Studio", "Notebook"])
    }
}
