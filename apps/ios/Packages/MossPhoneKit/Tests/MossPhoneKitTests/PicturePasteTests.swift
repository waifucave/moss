import UIKit
import XCTest
@testable import MossPhoneKit

/// What a paste into the message box is taken for.
@MainActor
final class PicturePasteTests: XCTestCase {
    func testAPictureIsAPictureAndWordsAreWords() {
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).image { $0.fill(CGRect(x: 0, y: 0, width: 4, height: 4)) }
        XCTAssertTrue(PicturePaste.isPicture(NSItemProvider(object: picture)))
        XCTAssertFalse(PicturePaste.isPicture(NSItemProvider(object: "Words" as NSString)))
        // A program that copies both means the words.
        let both = NSItemProvider(object: "Words" as NSString)
        both.registerObject(picture, visibility: .all)
        XCTAssertFalse(PicturePaste.isPicture(both))
    }

    func testTheFieldOffersPasteForBothAndKeepsOneTaker() {
        let field = UITextView(), pastes = PicturePaste()
        pastes.serve(field)
        XCTAssertTrue(field.pasteDelegate === pastes)
        let kinds = field.pasteConfiguration?.acceptableTypeIdentifiers ?? []
        XCTAssertTrue(kinds.contains("public.png") && kinds.contains { $0.contains("text") }, "\(kinds)")
    }
}
