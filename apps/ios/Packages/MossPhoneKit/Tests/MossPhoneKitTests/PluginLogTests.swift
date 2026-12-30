import XCTest
@testable import MossPhoneKit

final class PluginLogTests: XCTestCase {
    func testOnlyTheLogAsksForLinesAndEachLinePassesThroughVisibleText() throws {
        let request = HostRequest.pluginLog("weather")
        XCTAssertEqual(request.method, "plugin.get")
        let params = try JSONSerialization.jsonObject(with: Data(request.params.utf8)) as? [String: Any]
        XCTAssertEqual(params?["id"] as? String, "weather")
        XCTAssertEqual(params?["logTail"] as? Bool, true)
        XCTAssertFalse(HostRequest.pluginDetails("weather").params.contains("logTail"))
        let json = #"{"plugin":{"id":"weather","logTail":["One","Two"]}}"#
        XCTAssertEqual(try request.answer(json) { _ in "visible" }, ["visible", "visible"])
        XCTAssertThrowsError(try HostRequest.pluginLog("other").answer(json) { $0 })
        XCTAssertThrowsError(try request.answer(#"{"plugin":{"id":"weather"}}"#) { $0 })
        XCTAssertEqual(try request.answer(#"{"plugin":{"id":"weather","logTail":[]}}"#) { $0 }, [])
    }
}
