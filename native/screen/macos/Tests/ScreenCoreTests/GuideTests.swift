import XCTest
@testable import ScreenCore

final class GuideTests: XCTestCase {
    private func guide(_ facts: GuideFacts, watchOnly: Bool = false, some: Bool = false, picture: Bool = false) -> Guide {
        var g = Guide(); g.facts = facts; g.watchOnly = watchOnly; g.someIsFine = some; g.pictureTaken = picture; return g
    }
    private let old = MacVersion(26, 4), now = MacVersion(27, 2), new = MacVersion(27, 3)

    func testTheScreenComesFirstAndControlOnlyOnceItIsOn() {
        XCTAssertEqual(guide(GuideFacts()).step, .screen)
        XCTAssertEqual(guide(GuideFacts(control: .on)).step, .screen)
        XCTAssertEqual(guide(GuideFacts(screen: true)).step, .control)
        XCTAssertEqual(guide(GuideFacts(screen: true, control: .on)).step, .picture)
        XCTAssertEqual(guide(GuideFacts(screen: true, control: .on), picture: true).step, .done)
    }

    func testWatchingOnlyAsksNothingOfControl() {
        XCTAssertEqual(guide(GuideFacts(screen: true), watchOnly: true).step, .picture)
        XCTAssertEqual(GuideWords.at(guide(GuideFacts(screen: true), watchOnly: true, picture: true), app: "MOSS Screen", on: now).lines, ["This Mac can be watched."])
    }

    func testControlForSomeAppsIsNotTakenForAllOfThem() {
        XCTAssertEqual(guide(GuideFacts(screen: true, control: .some)).step, .control)
        XCTAssertEqual(GuideWords.at(guide(GuideFacts(screen: true, control: .some)), app: "MOSS Screen", on: new).skip, "Keep it so")
        XCTAssertEqual(guide(GuideFacts(screen: true, control: .some), some: true).step, .picture)
    }

    func testTheListsAreNamedAsEachMacOSNamesThem() {
        XCTAssertEqual([old, now, new].map(\.controlList), ["Accessibility", "Device Control and Data Access", "System & App Protection Override"])
        XCTAssertTrue(MacVersion(28, 0).overridePage)
    }

    func testTheIconIsDraggedWhereTheListTakesItAndPlusIsSaidWhereItDoesNot() {
        for step in [GuideFacts(), GuideFacts(screen: true), GuideFacts(older: true)] {
            let before = GuideWords.at(guide(step), app: "MOSS Screen", on: now), after = GuideWords.at(guide(step), app: "MOSS Screen", on: new)
            XCTAssertEqual([before.drag, before.copy], [true, false])
            XCTAssertEqual([after.drag, after.copy], [false, true])
            XCTAssertTrue((after.lines + [after.hint ?? ""]).joined().contains("Press + and choose MOSS Screen") || after.lines.joined().contains("press + and choose MOSS Screen"))
        }
    }

    func testAnOlderCopyIsSaidAsThat() {
        XCTAssertEqual(GuideWords.at(guide(GuideFacts(older: true)), app: "MOSS Screen", on: now).lines, ["macOS remembers an older MOSS Screen. Select it in the list and press −.", "Then drag this icon into the list."])
    }
}
