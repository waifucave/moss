import SwiftUI
import XCTest
@testable import MossPhoneKit

@MainActor
final class SideDrawerTests: XCTestCase {
    private typealias Drawer = SideDrawer<EmptyView, EmptyView>

    func testASwipeOpensOrClosesAllTheWay() {
        XCTAssertTrue(Drawer.swipes(open: false, dx: 20, predicted: 20))
        XCTAssertTrue(Drawer.swipes(open: true, dx: -20, predicted: -20))
        // A quick flick is enough; a small, slow move is nothing.
        XCTAssertTrue(Drawer.swipes(open: false, dx: 8, predicted: 60))
        XCTAssertFalse(Drawer.swipes(open: false, dx: 8, predicted: 12))
    }

    func testTheOtherWayDoesNothing() {
        XCTAssertFalse(Drawer.swipes(open: false, dx: -80, predicted: -200))
        XCTAssertFalse(Drawer.swipes(open: true, dx: 80, predicted: 200))
        // A move that ended the other way than it began.
        XCTAssertFalse(Drawer.swipes(open: false, dx: -6, predicted: 60))
    }

    func testADotSitsOverItsFace() {
        for shape in ["ball", "drop", "dome", "bowl", "pill", "loaf", "tile", "peak", "gem", "cup", nil] {
            let top = HostRail.dot(on: shape, top: true), bottom = HostRail.dot(on: shape, top: false)
            for d in [top, bottom] { XCTAssertLessThanOrEqual(max(abs(d.width), abs(d.height)), 17, shape ?? "none") }
            XCTAssertLessThan(top.height, 0)
            XCTAssertGreaterThan(bottom.height, 0)
        }
    }
}
