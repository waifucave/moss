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
        let (model, client, switched) = await opened("Notebook", .codeLayout)
        guard case .unpaired = model.step else { return XCTFail("not to pairing") }
        XCTAssertEqual(switched.hosts, [])
        let active = await client.hosts().first(where: \.isActive)?.name
        XCTAssertEqual(active, "Studio")
        model.paired(PairedComputer(id: "n", name: "Notebook", deviceName: "Phone"))
        guard case .displays = model.step else { return XCTFail("its screen did not open") }
        XCTAssertEqual(switched.hosts, ["Notebook"])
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
