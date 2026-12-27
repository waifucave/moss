import Foundation
import XCTest
@testable import MossPhoneKit

/// Compare the complete desktop sentence and its slot positions with the actual bundled words.
struct DesktopWords {
    private let en: [String: Any]
    private let ja: [String: Any]

    init(root: URL) throws {
        func read(_ language: String) throws -> [String: Any] {
            let path = root.appendingPathComponent("apps/moss/src/window/locales/\(language).json")
            let table = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any])
            return try XCTUnwrap(table["strings"] as? [String: Any])
        }
        en = try read("en")
        ja = try read("ja")
    }

    func check(_ key: String, _ english: String, file: StaticString = #filePath, line: UInt = #line) throws {
        func slots(_ value: String) -> String {
            value.replacingOccurrences(of: #"\{(?:who|code)?\}"#, with: "{0}", options: .regularExpression)
        }
        XCTAssertEqual(slots(try XCTUnwrap(en[key] as? String)), slots(english), key, file: file, line: line)
        let path = try XCTUnwrap(Bundle.module.url(forResource: "ja", withExtension: "lproj"))
        let bundle = try XCTUnwrap(Bundle(url: path))
        XCTAssertEqual(bundle.localizedString(forKey: slots(english), value: nil, table: nil),
                       slots(try XCTUnwrap(ja[key] as? String)), key, file: file, line: line)
    }
}
