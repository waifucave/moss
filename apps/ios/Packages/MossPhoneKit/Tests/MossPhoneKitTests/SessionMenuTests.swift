import SwiftUI
import XCTest
@testable import MossPhoneKit

/// The session's menu is as tall as its entries, and no taller than the room there is.
@MainActor
final class SessionMenuTests: XCTestCase {
    private func height(entries: Int, room: CGFloat, letters: DynamicTypeSize = .large) -> CGFloat {
        let names = (0..<entries).map { SessionMenu.Entry(title: "Entry \($0)", icon: .file) {} }
        let menu = SessionMenu(groups: [.init(id: 0, entries: names)], height: room) { _ in }.dynamicTypeSize(letters)
        return UIHostingController(rootView: menu).sizeThatFits(in: CGSize(width: 390, height: 2_000)).height
    }

    func testItGrowsWithItsEntriesUntilTheRoomIsUsed() {
        XCTAssertEqual(height(entries: 3, room: 640), 3 * 42 + 20, accuracy: 1)
        XCTAssertEqual(height(entries: 13, room: 640), 13 * 42 + 20, accuracy: 1)
        XCTAssertEqual(height(entries: 30, room: 640), 640, accuracy: 1)
        XCTAssertEqual(height(entries: 13, room: 640, letters: .accessibility5), 640, accuracy: 1)
    }

    func testEntriesBesideEachOtherTakeOneRowWhereTheLettersLetThem() {
        func height(_ letters: DynamicTypeSize) -> CGFloat {
            func entry(_ title: String) -> SessionMenu.Entry { .init(title: title, icon: .file) {} }
            func menu(_ group: SessionMenu.Group) -> CGFloat {
                UIHostingController(rootView: SessionMenu(groups: [group], height: 4_000) { _ in }.dynamicTypeSize(letters))
                    .sizeThatFits(in: CGSize(width: 390, height: 4_000)).height
            }
            return menu(.init(id: 0, entries: [entry("New session")], beside: [entry("Back"), entry("Forward")])) - menu(.init(id: 0, entries: [entry("New session")]))
        }
        XCTAssertEqual(height(.large), 42, accuracy: 1)
        XCTAssertGreaterThan(height(.accessibility5), 84)
    }

    func testOnlyMoreThanOneEntryIsPutBehindARow() {
        func entry(_ title: String) -> SessionMenu.Entry { .init(title: title, icon: .file) {} }
        XCTAssertEqual(SessionMenu.Entry.folded("More", icon: .more, []).map(\.title), [])
        XCTAssertEqual(SessionMenu.Entry.folded("More", icon: .more, [entry("Screen")]).map(\.title), ["Screen"])
        let both = SessionMenu.Entry.folded("More", icon: .more, [entry("Screen"), entry("Terminal")])
        XCTAssertEqual(both.map(\.title), ["More"])
        XCTAssertEqual(both.first?.inner.map(\.title), ["Screen", "Terminal"])
    }
}
