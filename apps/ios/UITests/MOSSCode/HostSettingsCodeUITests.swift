import XCTest

/// Settings' own pages of the paired environment (`HostSettingsChecks`).
@MainActor
final class HostSettingsCodeUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.code.ios"

    func testRemovingAPluginAsksOnTheEnginesCard() { HostSettingsChecks.removingAPluginAsksOnTheEnginesCard(bundle) }
    func testOneToolIsSetAlone() { HostSettingsChecks.oneToolIsSetAlone(bundle) }
    func testAConnectorsToolsAreSetOnItsPage() { HostSettingsChecks.aConnectorsToolsAreSetOnItsPage(bundle) }
    func testAPrivatePlaceIsAdded() { HostSettingsChecks.aPrivatePlaceIsAdded(bundle) }
    func testADeviceIsRenamed() { HostSettingsChecks.aDeviceIsRenamed(bundle) }
}
