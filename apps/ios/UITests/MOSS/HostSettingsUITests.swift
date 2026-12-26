import XCTest

/// Settings' own pages of the paired environment (`HostSettingsChecks`).
@MainActor
final class HostSettingsUITests: XCTestCase {
    private let bundle = "com.waifucave.moss.ios"

    func testRemovingAPluginAsksOnTheEnginesCard() { HostSettingsChecks.removingAPluginAsksOnTheEnginesCard(bundle) }
    func testOneToolIsSetAlone() { HostSettingsChecks.oneToolIsSetAlone(bundle) }
    func testAConnectorsToolsAreSetOnItsPage() { HostSettingsChecks.aConnectorsToolsAreSetOnItsPage(bundle) }
    func testAPrivatePlaceIsAdded() { HostSettingsChecks.aPrivatePlaceIsAdded(bundle) }
    func testADeviceIsRenamed() { HostSettingsChecks.aDeviceIsRenamed(bundle) }
}
