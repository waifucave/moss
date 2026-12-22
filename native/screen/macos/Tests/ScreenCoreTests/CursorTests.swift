import AppKit
import XCTest
@testable import ScreenCore

final class CursorTests: XCTestCase {
    /// macOS's standard shapes, each with the versions of its picture this system has (an arrow has one ten times its size).
    private lazy var shapes: [(String, NSCursor)] = [
        ("arrow", .arrow), ("iBeam", .iBeam), ("pointingHand", .pointingHand), ("openHand", .openHand), ("closedHand", .closedHand), ("resizeLeftRight", .resizeLeftRight),
        ("resizeUpDown", .resizeUpDown), ("crosshair", .crosshair), ("notAllowed", .operationNotAllowed), ("copy", .dragCopy), ("link", .dragLink), ("menu", .contextualMenu),
    ]
    private func pixels(_ png: [UInt8]) -> [Int] { NSBitmapImageRep(data: Data(png)).map { [$0.pixelsWide, $0.pixelsHigh] } ?? [] }

    func testEveryShapeIsAsLargeAsMacOSDrawsItAndTheSharpOneHasTwicePixels() throws {
        _ = NSApplication.shared
        for (name, c) in shapes {
            let p = try XCTUnwrap(CursorPicture(image: c.image, hotSpot: c.hotSpot), name)
            let size = [Int(c.image.size.width.rounded()), Int(c.image.size.height.rounded())]
            XCTAssertEqual([p.width, p.height], size, name)
            XCTAssertEqual(pixels(p.png), size, name)
            XCTAssertEqual(pixels(p.sharp), size.map { $0 * 2 }, name)
            XCTAssertEqual([p.hotspotX, p.hotspotY], [c.hotSpot.x, c.hotSpot.y], name)
            XCTAssertLessThan(p.width, 100, name)
        }
    }

    func testThePersonsLargerPointerIsLargerWithItsHotSpot() throws {
        _ = NSApplication.shared
        let c = NSCursor.arrow, p = try XCTUnwrap(CursorPicture(image: c.image, hotSpot: c.hotSpot, larger: 2.5))
        XCTAssertEqual(p.width, Int((c.image.size.width * 2.5).rounded()))
        XCTAssertEqual(pixels(p.sharp), [p.width * 2, p.height * 2])
        XCTAssertEqual(p.hotspotX, c.hotSpot.x * 2.5)
        XCTAssertEqual(CursorPicture(image: c.image, hotSpot: c.hotSpot, larger: 900)?.width, Int((c.image.size.width * 4).rounded()))
        XCTAssertEqual(CursorPicture(image: c.image, hotSpot: c.hotSpot, larger: .nan)?.width, p.width * 2 / 5)
    }

    func testAPointerGrownByMacOSIsAnotherShapeOfThatSize() throws {
        // Shaken, or given by a program: the image itself is larger then.
        let grown = NSImage(size: NSSize(width: 90, height: 120))
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 90, pixelsHigh: 120, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        grown.addRepresentation(rep)
        let hot = NSPoint(x: 9, y: 9), p = try XCTUnwrap(CursorPicture(image: grown, hotSpot: hot))
        XCTAssertEqual([p.width, p.height], [90, 120])
        XCTAssertNotEqual(CursorPicture.id(image: grown, hotSpot: hot, larger: 1), CursorPicture.id(image: NSCursor.arrow.image, hotSpot: NSCursor.arrow.hotSpot, larger: 1))
    }

    func testShapesOfOneSizeAndHotSpotKeepTheirOwnPictures() {
        _ = NSApplication.shared
        func id(_ c: NSCursor) -> String { CursorPicture.id(image: c.image, hotSpot: c.hotSpot, larger: 1) }
        XCTAssertNotEqual(id(.openHand), id(.closedHand))
        XCTAssertNotEqual(id(.arrow), id(.operationNotAllowed))
        XCTAssertEqual(id(.openHand), id(.openHand))
        XCTAssertNotEqual(id(.arrow), CursorPicture.id(image: NSCursor.arrow.image, hotSpot: NSCursor.arrow.hotSpot, larger: 2))
        XCTAssertLessThanOrEqual(id(.arrow).utf16.count, 128)
    }

    func testAnImageWithNoSizeOrNoPictureIsNoPointer() {
        XCTAssertNil(CursorPicture(image: NSImage(size: .zero), hotSpot: .zero))
        XCTAssertNil(CursorPicture(image: NSImage(size: NSSize(width: 10, height: 10)), hotSpot: .zero))
    }
}
