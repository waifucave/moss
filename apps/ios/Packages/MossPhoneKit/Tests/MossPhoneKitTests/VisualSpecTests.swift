import Foundation
import OpenUI
import OpenUILang
import XCTest
@testable import MossPhoneKit

/// The phone's OpenUI library against the desktop's catalogue (plugins/moss/plugins/conversation/openui-spec.json,
/// written from catalog.ts's `catalog.toSpec()`): the same component names in the same order, the same root and groups,
/// each component's props by name in positional order with the same required set, the same descriptions, and the same
/// signatures apart from the slots the phone takes wider (`allowedWider`). Each test prints a `VISUAL …` line.
final class VisualSpecTests: XCTestCase {
    /// Props whose signature the phone prints wider than the desktop: a card's and a stack's children take any
    /// component (a typed native slot would drop one the desktop draws), a table's cells any value.
    static let allowedWider: Set<String> = ["Card", "Stack", "Table"]

    /// The committed desktop spec, read from the repository (never copied into the package).
    static var specURL: URL {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }  // …/apps/ios/Packages/MossPhoneKit/Tests/MossPhoneKitTests/<file>
        return url.appendingPathComponent("plugins/moss/plugins/conversation/openui-spec.json")
    }

    static func desktopSpecText() throws -> String {
        let url = specURL
        guard FileManager.default.fileExists(atPath: url.path) else {
            XCTFail("VISUAL the desktop spec is missing at \(url.path)")
            throw CocoaError(.fileNoSuchFile)
        }
        return try String(contentsOf: url, encoding: .utf8)
    }

    /// The keys of a spec's `components`, in the order the file lists them.
    static func componentOrder(_ json: String) throws -> [String] {
        let spec = try OpenUIValue(json: json)
        guard let components = spec[key: "components"], case .object(let o) = components.kind else {
            XCTFail("VISUAL a spec without components"); return []
        }
        return o.entries.map(\.key)
    }

    private func dictionary(_ json: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    }

    @MainActor func testTheLibraryBuildsAndItsSpecParses() throws {
        let library = try VisualLibrary.validated()
        let parsed = try OpenUILang.Library(json: LangText(library.specJSON))
        print("VISUAL library: \(library.componentNames.count) components \(library.componentNames), root \(parsed.rootName ?? "nil")")
        XCTAssertEqual(parsed.rootName, "Card")
        XCTAssertEqual(parsed.componentNames, library.componentNames)
        XCTAssertNotNil(VisualLibrary.parser)
    }

    @MainActor func testTheDesktopSpecParsesWithOpenUILang() throws {
        let desktop = try OpenUILang.Library(json: LangText(Self.desktopSpecText()))
        print("VISUAL desktop spec: \(desktop.componentNames.count) components, root \(desktop.rootName ?? "nil"), order \(desktop.componentNames)")
        XCTAssertEqual(desktop.rootName, "Card")
        XCTAssertEqual(desktop.componentNames.count, 24)
        XCTAssertEqual(desktop.params(ofComponent: "Slider").map(\.name), ["name", "min", "max", "step", "value"])
    }

    /// The phone has the desktop's components, in its order, each with its props, required set, description and
    /// signature (apart from `allowedWider`); its groups are the desktop's, and so is its root.
    @MainActor func testThePhoneDrawsTheDesktopCatalogue() throws {
        let text = try Self.desktopSpecText()
        let phoneLibrary = try VisualLibrary.validated()
        let desktop = try OpenUILang.Library(json: LangText(text))
        let phone = try OpenUILang.Library(json: LangText(phoneLibrary.specJSON))
        let desktopJSON = try dictionary(text), phoneJSON = try dictionary(phoneLibrary.specJSON)
        let desktopComponents = try XCTUnwrap(desktopJSON["components"] as? [String: [String: Any]])
        let phoneComponents = try XCTUnwrap(phoneJSON["components"] as? [String: [String: Any]])

        XCTAssertEqual(phone.rootName, desktop.rootName)
        // The same components, in the same order: the order each spec lists them under `components` (catalog.ts's
        // COMPONENTS; the parser's own order follows the schema's references, which differ between the two by design).
        XCTAssertEqual(Set(phone.componentNames).symmetricDifference(desktop.componentNames).sorted(), [])
        let phoneOrder = try Self.componentOrder(phoneLibrary.specJSON), desktopOrder = try Self.componentOrder(text)
        XCTAssertEqual(phoneOrder, desktopOrder)
        print("VISUAL order: phone \(phoneOrder)")
        print("VISUAL order: desktop \(desktopOrder)")

        var differences: [String] = []
        for name in phone.componentNames {
            let mine = phone.params(ofComponent: name), theirs = desktop.params(ofComponent: name)
            if mine.map(\.name) != theirs.map(\.name) { differences.append("\(name) props \(mine.map(\.name)) vs \(theirs.map(\.name))") }
            if mine.map(\.required) != theirs.map(\.required) { differences.append("\(name) required \(mine.map(\.required)) vs \(theirs.map(\.required))") }
            let myDescription = phoneComponents[name]?["description"] as? String
            let theirDescription = desktopComponents[name]?["description"] as? String
            if myDescription != theirDescription { differences.append("\(name) description \(myDescription ?? "nil") vs \(theirDescription ?? "nil")") }
            let mySignature = phoneComponents[name]?["signature"] as? String ?? ""
            let theirSignature = desktopComponents[name]?["signature"] as? String ?? ""
            if mySignature != theirSignature {
                if Self.allowedWider.contains(name) {
                    print("VISUAL wider by design: \(mySignature)  (desktop: \(theirSignature))")
                } else {
                    differences.append("\(name) signature \(mySignature) vs \(theirSignature)")
                }
            }
        }
        // Groups: the desktop's.
        let desktopGroups = try XCTUnwrap(desktopJSON["componentGroups"] as? [[String: Any]])
        let phoneGroups = try XCTUnwrap(phoneJSON["componentGroups"] as? [[String: Any]])
        let have = Set(phone.componentNames)
        let expectedGroups = desktopGroups.compactMap { g -> String? in
            let names = (g["components"] as? [String] ?? []).filter(have.contains)
            return names.isEmpty ? nil : "\(g["name"] as? String ?? ""): \(names)"
        }
        let actualGroups = phoneGroups.map { "\($0["name"] as? String ?? ""): \($0["components"] as? [String] ?? [])" }
        XCTAssertEqual(actualGroups, expectedGroups)
        print("VISUAL parity: \(phone.componentNames.count) of \(desktop.componentNames.count) desktop components checked, \(differences.count) differences")
        XCTAssertEqual(differences, [])
    }
}
