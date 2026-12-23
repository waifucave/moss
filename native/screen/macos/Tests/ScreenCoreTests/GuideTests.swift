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

    func testAnAppNoLongerUsedIsSaidAtTheEndOnly() {
        var g = guide(GuideFacts(screen: true, control: .on), picture: true)
        XCTAssertNil(GuideWords.at(g, app: "MOSS Screen", on: now).hint)
        g.before = "OpenSky Helper"
        XCTAssertEqual(GuideWords.at(g, app: "MOSS Screen", on: now).hint, "MOSS doesn't use OpenSky Helper any more. You can remove it from both lists.")
        g.pictureTaken = false
        XCTAssertNil(GuideWords.at(g, app: "MOSS Screen", on: now).hint)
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

    // MARK: the whole way

    private let off = GuideFacts(), watching = GuideFacts(screen: true), both = GuideFacts(screen: true, control: .on)

    func testWithNoEntryMacOSAsksOnceForEachPermissionAndTheGuideWaits() {
        var f = GuideFlow(on: now)
        XCTAssertEqual(f.read(off), [.ask(.screen)])
        XCTAssertEqual(f.read(off), [])
        XCTAssertEqual(f.read(watching), [.ask(.control)])
        XCTAssertEqual(f.read(watching), [])
        XCTAssertEqual(f.read(both), [.picture])
        f.guide.pictureTaken = true
        XCTAssertEqual(f.read(both), [.close])
        XCTAssertEqual(f.read(both), [])
    }

    func testAnOlderCopysEntryIsTakenOutAndMacOSAskedAfresh() {
        var f = GuideFlow(on: now, askedBefore: [.screen, .control])
        XCTAssertEqual(f.read(off, older: [.screen, .control]), [.clear(.screen), .ask(.screen)])
        XCTAssertFalse(f.guide.facts.older, "the person has nothing to do about it")
        XCTAssertEqual(f.read(off), [])
        XCTAssertEqual(f.read(watching, older: [.control]), [.clear(.control), .ask(.control)])
        XCTAssertEqual(f.read(both), [.picture])
    }

    func testAnOlderEntryFoundOnlyAfterTheQuestionIsTakenOutThen() {
        var f = GuideFlow(on: now)
        XCTAssertEqual(f.read(off), [.ask(.screen)])
        XCTAssertEqual(f.read(off, older: [.screen]), [.clear(.screen), .ask(.screen)])
    }

    func testAnOlderEntryThatStaysIsTakenOutOnceAndThenSaid() {
        var f = GuideFlow(on: now)
        _ = f.read(off, older: [.screen])
        XCTAssertEqual(f.read(off, older: [.screen]), [])
        XCTAssertTrue(f.guide.facts.older)
    }

    func testAnEntrySwitchedOffOpensTheListBecauseMacOSAsksNothing() {
        var f = GuideFlow(on: now, askedBefore: [.screen, .control])
        XCTAssertEqual(f.read(off), [.ask(.screen), .openList])
        XCTAssertEqual(f.read(watching), [.ask(.control), .openList])
        XCTAssertEqual(f.read(both), [.picture])
    }

    func testControlFromTwentySevenPointThreeOpensThePageAlways() {
        var f = GuideFlow(on: new)
        XCTAssertEqual(f.read(off), [.ask(.screen)])
        XCTAssertEqual(f.read(watching), [.ask(.control), .openList])
    }

    func testQuitAndReopenOrLaterChangesNothingForTheGuide() {
        // Either button leaves the switch on; until a new process reads it so, the guide keeps its step and asks nothing again.
        var f = GuideFlow(on: now)
        _ = f.read(off)
        XCTAssertEqual(f.read(off), [])
        XCTAssertEqual(f.read(watching), [.ask(.control)])
    }

    func testWithTheListClosedInBetweenTheStepAndItsButtonStay() {
        var f = GuideFlow(on: now)
        _ = f.read(off)
        for _ in 0..<20 { XCTAssertEqual(f.read(off), []) }
        XCTAssertEqual(f.guide.step, .screen)
        XCTAssertNotNil(GuidePages.address(f.guide.step))
    }

    func testAPermissionTakenAwayAgainIsAskedForAgain() {
        var f = GuideFlow(on: now)
        _ = f.read(off); _ = f.read(watching)
        XCTAssertEqual(f.read(off), [.ask(.screen)])
    }

    func testOnlyMossScreensOwnEntryIsEverTakenOut() {
        XCTAssertEqual(Permissions.clearArgs(id: "com.waifucave.moss.screen", .screen), ["reset", "ScreenCapture", "com.waifucave.moss.screen"])
        XCTAssertEqual(Permissions.clearArgs(id: "com.waifucave.moss.screen.dev", .control), ["reset", "Accessibility", "com.waifucave.moss.screen.dev"])
        for other in [nil, "", "com.waifucave.moss", "com.apple.Terminal", "com.waifucave.moss.screenx", "com.waifucave.moss.screen "] { XCTAssertNil(Permissions.clearArgs(id: other, .screen)) }
    }
}
