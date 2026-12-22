import AppKit
import XCTest
@testable import ScreenCore

/// On a clipboard of the test's own, never the person's.
final class ClipboardTests: XCTestCase {
    private var board: NSPasteboard!
    override func setUp() { board = NSPasteboard.withUniqueName() }
    override func tearDown() { board.releaseGlobally() }

    func testWhatIsPastedIsThereAndIsNoChangeOfSomeoneElses() {
        let c = Clipboard(board)
        XCTAssertTrue(c.write(.text("žluťoučký 🐎")))
        XCTAssertFalse(c.changed())
        XCTAssertEqual(c.read(), .text("žluťoučký 🐎"))
        board.clearContents(); board.setString("theirs", forType: .string)
        XCTAssertTrue(c.changed())
        XCTAssertFalse(c.changed())
    }

    func testAPictureGoesAsPNGWhateverItWasCopiedAs() throws {
        let c = Clipboard(board)
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 3, pixelsHigh: 2, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        board.clearContents(); board.setData(rep.tiffRepresentation!, forType: .tiff)
        guard case .png(let d) = c.read() else { return XCTFail("no picture") }
        XCTAssertEqual(NSBitmapImageRep(data: d)?.pixelsWide, 3)
        XCTAssertTrue(c.write(.png(d)))
        XCTAssertEqual(c.read(), .png(d))
    }

    func testFilesAndNothingAndTooMuchSayWhatTheyAre() {
        let c = Clipboard(board)
        board.clearContents()
        XCTAssertEqual(c.read(), .none("empty"))
        board.writeObjects([URL(fileURLWithPath: "/tmp/a.txt") as NSURL])
        XCTAssertEqual(c.read(), .none("files"))
        board.clearContents(); board.setString(String(repeating: "x", count: Clipboard.most + 1), forType: .string)
        XCTAssertEqual(c.read(), .none("large"))
    }

    func testTheWiresWords() {
        XCTAssertEqual(Clipboard.event(.text("hi"))["data"] as? String, "aGk=")
        XCTAssertEqual(Clipboard.event(.none("files"))["none"] as? String, "files")
        XCTAssertEqual(Clipboard.content(type: "text", data: Data("hi".utf8)), .text("hi"))
        XCTAssertNil(Clipboard.content(type: "html", data: Data()))
        XCTAssertNil(Clipboard.content(type: "text", data: Data(count: Clipboard.most + 1)))
    }
}
