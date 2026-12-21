import XCTest
@testable import MossPhoneKit

final class MossIconChoiceTests: XCTestCase {
    func testEveryPinnedFaceHasItsOwnPermanentAlternate() {
        let names = MossIconChoice.faces.map { MossIconChoice.name(for: $0) }
        XCTAssertEqual(names, ["AppIcon", "AppIcon2", "AppIcon3", "AppIcon4", "AppIcon5", "AppIcon6"])
        XCTAssertFalse(names.contains("MossRelease"))
    }
}
