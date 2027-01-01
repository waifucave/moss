import XCTest

/// Temporary: which Give back the system's contrast check passes (taken out again).
@MainActor
final class IWGive: XCTestCase {
    private func audit(_ part: String, _ look: String) throws {
        try AuditRunner.run(bundleID: "com.waifucave.moss.code.ios", scene: ("iw\(part)-\(look)", CodePanels.session + ["-iwGive=" + part] + (look == "dark" ? ["-dark"] : [])),
                            size: nil, in: self, opens: { let panels = CodePanels(app: $0); panels.pageAsAPhones(); panels.toTheTop() })
    }
    func testIWGiveNowLight() throws { try audit("-", "light") }
    func testIWGiveNowDark() throws { try audit("-", "dark") }
    func testIWGiveALight() throws { try audit("A", "light") }
    func testIWGiveADark() throws { try audit("A", "dark") }
    func testIWGiveBLight() throws { try audit("B", "light") }
    func testIWGiveBDark() throws { try audit("B", "dark") }
    func testIWGiveCLight() throws { try audit("C", "light") }
    func testIWGiveCDark() throws { try audit("C", "dark") }
    func testIWGiveABLight() throws { try audit("AB", "light") }
    func testIWGiveABDark() throws { try audit("AB", "dark") }
    func testIWGiveACLight() throws { try audit("AC", "light") }
    func testIWGiveACDark() throws { try audit("AC", "dark") }
}
