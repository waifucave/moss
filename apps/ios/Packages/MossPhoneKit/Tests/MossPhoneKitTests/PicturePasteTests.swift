import UIKit
import XCTest
@testable import MossPhoneKit

/// What a paste into the message box is taken for, on a clipboard of the test's own.
@MainActor
final class PicturePasteTests: XCTestCase {
    func testAPictureIsAPictureAndWordsAreWords() {
        XCTAssertTrue(PicturePaste.isPicture(["public.png"]))
        XCTAssertTrue(PicturePaste.isPicture(["public.jpeg", "public.url"]), "a picture copied from a page brings its address")
        XCTAssertFalse(PicturePaste.isPicture(["public.utf8-plain-text"]))
        XCTAssertFalse(PicturePaste.isPicture(["public.utf8-plain-text", "public.png"]), "a program that copies both means the words")
        XCTAssertFalse(PicturePaste.isPicture([]))
    }

    func testEveryPictureOnTheClipboardIsTaken() async {
        let board = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: board.name) }
        func picture(_ side: CGFloat) -> UIImage { UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { $0.fill(CGRect(x: 0, y: 0, width: side, height: side)) } }
        XCTAssertFalse(PicturePaste.waits(on: board))
        board.images = [picture(4), picture(8)]
        XCTAssertTrue(PicturePaste.waits(on: board))
        let pastes = PicturePaste(), both = expectation(description: "both")
        both.expectedFulfillmentCount = 2
        pastes.take = { if UIImage(data: $0) != nil { both.fulfill() } }
        pastes.paste(from: board)
        await fulfillment(of: [both], timeout: 10)
    }

    /// Out of a search field straight into the box: the keyboard is the search field's for some frames more.
    func testOnlyTheBoxesOwnFieldIsServed() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800)), pastes = PicturePaste()
        let place = UIView(frame: CGRect(x: 40, y: 700, width: 300, height: 24)), own = UITextView(frame: place.frame), search = UITextField(frame: CGRect(x: 40, y: 60, width: 300, height: 24))
        for view in [search, place, own] { window.addSubview(view) }
        XCTAssertFalse(pastes.isOwn(own), "nothing before the box says where it is")
        pastes.place = place
        XCTAssertTrue(pastes.isOwn(own))
        XCTAssertFalse(pastes.isOwn(search))
        own.removeFromSuperview()
        XCTAssertFalse(pastes.isOwn(own))
    }

    func testTheFieldStaysWhatItWas() {
        let field = UITextView(), pastes = PicturePaste()
        field.text = "Words"
        pastes.serve(field); pastes.serve(field)
        XCTAssertTrue(field.isKind(of: UITextView.self))
        XCTAssertEqual(NSStringFromClass(type(of: field) as AnyClass).components(separatedBy: "MossPastes_").count, 2, "taught once")
        field.selectedRange = NSRange(location: 5, length: 0)
        field.insertText("!")
        XCTAssertEqual(field.text, "Words!")
    }
}
