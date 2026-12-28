import XCTest
@testable import MossPhoneKit

/// The licences in Settings, About (`Licences`): every Swift package the app is built from is there, each part with its text. That the crates
/// and fonts are the build's own is the workflow "phone licences".
final class LicencesTests: XCTestCase {
    private struct Resolved: Decodable {
        struct Pin: Decodable { struct State: Decodable { let version: String? }; let identity: String, state: State }
        let pins: [Pin]
    }

    func testEveryPackageHasItsLicence() throws {
        let all = Licences.kept
        XCTAssertGreaterThan(all.parts.count, 50)
        for part in all.parts { XCTAssertFalse(all.paragraphs(part).isEmpty, part.name) }
        XCTAssertEqual(all.parts.map { $0.name.lowercased() }, all.parts.map { $0.name.lowercased() }.sorted { $0.unicodeScalars.lexicographicallyPrecedes($1.unicodeScalars) }, "by name")
        let pins = try JSONDecoder().decode(Resolved.self, from: Data(contentsOf: repoRoot().appendingPathComponent("apps/ios/Packages/MossPhoneKit/Package.resolved"))).pins
        // It builds OpenUI's macros and is not in the app.
        for pin in pins where pin.identity != "swift-syntax" {
            XCTAssertTrue(all.parts.contains { $0.name.lowercased() == pin.identity && $0.version == pin.state.version }, "\(pin.identity) \(pin.state.version ?? "") has no licence here: run the workflow \"phone licences\"")
        }
    }
}
