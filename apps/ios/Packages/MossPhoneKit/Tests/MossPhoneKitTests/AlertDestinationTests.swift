import XCTest
@testable import MossPhoneKit

/// A notification that was pressed: what it is about opens, or the person is told why it doesn't.
@MainActor
final class AlertDestinationTests: XCTestCase {
    private let alerts = AlertDestination()
    override func setUp() async throws { await MainActor.run { PhoneDoors.shared.note = nil } }
    override func tearDown() async throws { await MainActor.run { PhoneDoors.shared.note = nil } }

    private func bot(_ id: String, _ client: FakeEngineClient) async -> Bot? {
        await alerts.find(for: alerts.route!, client, gone: "That bot isn't there any more.") { try await client.bots().first { $0.id == id } }
    }

    func testTheOneOnAnotherEnvironmentOpensThere() async throws {
        let client = FakeEngineClient(scenario: .multiHost)
        alerts.open(host: SampleData.secondHostID, bot: "cedar", session: nil)
        let host = await alerts.host(of: alerts.route!, client, app: .moss), found = await bot("cedar", client)
        XCTAssertEqual(host?.id, SampleData.secondHostID)
        XCTAssertEqual(found?.id, "cedar")
        XCTAssertNil(PhoneDoors.shared.note)
        alerts.done(alerts.route!)
        XCTAssertNil(alerts.route)
    }

    func testWhatIsGoneIsSaid() async {
        let client = FakeEngineClient(scenario: .multiHost)
        alerts.open(host: "elsewhere", bot: "juniper", session: nil)
        let host = await alerts.host(of: alerts.route!, client, app: .moss)
        XCTAssertNil(host); XCTAssertNil(alerts.route)
        XCTAssertEqual(PhoneDoors.shared.note, "That environment isn't paired with this phone any more.")
        alerts.open(host: "default", bot: "nobody", session: nil)
        let found = await bot("nobody", client)
        XCTAssertNil(found); XCTAssertNil(alerts.route)
        XCTAssertEqual(PhoneDoors.shared.note, "That bot isn't there any more.")
    }

    func testAnEnvironmentThatIsPairedIsNotSaidToBeGone() async {
        let client = FakeEngineClient(scenario: .multiHost)
        await client.setEntryTrouble(.locked)
        alerts.open(host: SampleData.secondHostID, bot: "cedar", session: nil)
        let host = await alerts.host(of: alerts.route!, client, app: .moss)
        XCTAssertNil(host)
        XCTAssertEqual(PhoneDoors.shared.note, "MOSS can’t read its keys yet\nUnlock this phone, then try again.")
        let rail = HostsRailModel(client: client, app: .code)
        await rail.load()
        let next = await rail.switchTo(rail.hosts.first { !$0.isActive }!)
        XCTAssertNil(next)
        XCTAssertEqual(PhoneDoors.shared.note, "MOSS Code can’t read its keys yet\nUnlock this phone, then try again.")
    }

    func testAnEnvironmentsScreenSaysThatThePhoneCantReadItsKeys() async {
        let client = FakeEngineClient(scenario: .multiHost)
        await client.setEntryTrouble(.locked)
        let other = await client.hosts().first { !$0.isActive }!
        let model = EnvironmentScreenModel(name: other.shown, client: client) { _ in XCTFail("switched") }
        await model.start()
        guard case .refused(let words) = model.step else { return XCTFail("no reason") }
        XCTAssertEqual(words, "MOSS can’t read its keys yet\nUnlock this phone, then try again.")
    }

    func testWithoutTheLinkItWaitsAndOpensOnceTheLinkIsBack() async {
        let client = FakeEngineClient(scenario: .quiet)
        await client.dropLink()
        alerts.open(host: "default", bot: "juniper", session: nil)
        let away = await client.connectionState(), before = alerts.look(away), nothing = await bot("juniper", client)
        XCTAssertNil(nothing); XCTAssertNotNil(alerts.route, "the press is kept")
        XCTAssertNil(PhoneDoors.shared.note)
        await client.comeBack()
        let back = await client.connectionState()
        XCTAssertNotEqual(alerts.look(back), before, "it is looked at again")
        let found = await bot("juniper", client)
        XCTAssertEqual(found?.id, "juniper")
    }
}
