import Foundation
import XCTest
@testable import MossPhoneKit

/// The one link rule on every surface, row by row: plugins/moss/plugins/conversation/link-cases.json holds the desktop's own
/// outcome for each link (`safeLink`, `targetOf`, `wordsShowTarget`). The phone gives the same answer for every row, and
/// may refuse only a row marked `phonesStricter`. Read from the repository, never copied into the package.
final class VisualLinkCasesTests: XCTestCase {
    struct Row: Decodable {
        let href: String
        let words: String
        let opens: Bool
        let target: String?
        let showsTarget: Bool
        let phonesStricter: Bool?
    }

    static var casesURL: URL {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }  // …/apps/ios/Packages/MossPhoneKit/Tests/MossPhoneKitTests/<file>
        return url.appendingPathComponent("plugins/moss/plugins/conversation/link-cases.json")
    }

    func testEveryRowOfTheSharedTable() throws {
        let data = try Data(contentsOf: Self.casesURL)
        let rows = try JSONDecoder().decode([Row].self, from: data)
        XCTAssertGreaterThan(rows.count, 50)
        var refusedAsStricter = 0
        var failing: [String] = []
        for row in rows {
            let link = VisualLinks.safe(row.href)
            if !row.opens {
                if link != nil { failing.append("opens, should be refused: \(row.href.debugDescription)") }
                continue
            }
            guard let link else {
                if row.phonesStricter == true { refusedAsStricter += 1 } else { failing.append("refused, should open: \(row.href.debugDescription)") }
                continue
            }
            let target = VisualLinks.target(of: link)
            if target != row.target { failing.append("target of \(row.href.debugDescription) is \(String(describing: target)), should be \(String(describing: row.target))") }
            if VisualLinks.wordsShowTarget(row.words, link) != row.showsTarget {
                failing.append("words \(row.words.debugDescription) over \(row.href.debugDescription) show the target: should be \(row.showsTarget)")
            }
        }
        print("VISUAL link cases: \(rows.count) rows, \(refusedAsStricter) refused as phonesStricter, \(failing.count) failing")
        for line in failing { print("VISUAL link case FAIL \(line)") }
        XCTAssertEqual(failing, [], "rows where the phone differs from the desktop")
    }
}
