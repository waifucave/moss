import SwiftUI
import XCTest
@testable import MossPhoneKit

@MainActor
final class SideDrawerTests: XCTestCase {
    private typealias Drawer = SideDrawer<EmptyView, EmptyView>

    func testAnOpenPageLeavesRoomForChatOrFillsTheWindow() {
        let page = BotSideStrip.width(.files, letters: .large)
        XCTAssertTrue(BotSideStrip.needsWholeWindow(600))
        XCTAssertTrue(BotSideStrip.needsWholeWindow(page + 359))
        XCTAssertFalse(BotSideStrip.needsWholeWindow(page + 360))
        XCTAssertFalse(BotSideStrip.needsWholeWindow(834))
    }

    func testTheKeyboardCanReachBothPagesEvenAfterUnpinning() {
        for place in [BotPlace.routines, .library] {
            XCTAssertEqual(BotTab.shortcut(place, pinned: [.library, .routines]), .place(place))
            XCTAssertEqual(BotTab.shortcut(place, pinned: [.screen]), .more)
        }
    }

    func testWindowControlsAndLongTableHeadsUseThePageOrigin() {
        XCTAssertEqual(BotTopBar.raised(.zero), 0)
        XCTAssertEqual(BotTopBar.raised(CGSize(width: 96, height: 40)), BotTopBar.buttonTop)
        XCTAssertEqual(BotTable.long, 9)
        XCTAssertEqual(BotTable.top(CGRect(x: 76, y: 32, width: 640, height: 800)), 32 + BotTopBar.faceSize + 24)
    }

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
