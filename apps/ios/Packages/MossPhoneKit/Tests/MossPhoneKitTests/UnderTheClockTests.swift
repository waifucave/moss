import XCTest
@testable import MossPhoneKit

/// The room a conversation's bar leaves for the clock.
final class UnderTheClockTests: XCTestCase {
    private let safe = CGRect(x: 0, y: 20, width: 375, height: 647)

    func testItBeginsUnderTheClock() {
        XCTAssertEqual(UnderTheClock.clearance(top: 0, safe: safe), 20, "the page goes up behind the clock")
        XCTAssertEqual(UnderTheClock.clearance(top: 20, safe: safe), 0, "the page begins under it by itself")
        XCTAssertEqual(UnderTheClock.clearance(top: 300, safe: safe), 0)
        XCTAssertEqual(UnderTheClock.clearance(top: 0, safe: .zero), 0, "not measured yet")
    }
    /// A page that holds more than it has room for is pushed up, and comes to rest: the room for the clock doesn't grow with it.
    func testAPageThatIsPushedUpComesToRest() {
        var clearance: CGFloat = 0, last: CGFloat = -1, turns = 0
        while clearance != last, turns < 50 {
            last = clearance; turns += 1
            clearance = UnderTheClock.clearance(top: -(60 + clearance), safe: safe)
        }
        XCTAssertEqual(clearance, 20)
        XCTAssertLessThan(turns, 5)
    }
    /// The photos go by the message box's height, and the box stands on them: measured from another place it is a part of a pixel higher or lower, and that ends there.
    func testTheBoxOverThePhotosComesToRest() {
        var box: CGFloat = 0
        func measured(_ natural: CGFloat) -> CGFloat {
            // The box stands on photos that take what it leaves; its ends stand on half points, as on the smallest iPhone.
            let top = 647 - (647 - 128.5 - 36 - box) - natural, place = (top * 2).rounded() / 2
            return ((top + natural) * 2).rounded() / 2 - place
        }
        for natural: CGFloat in [341.624, 141.467, 300.25, 299.99] {
            var turns = 0, last: CGFloat = -1
            while box != last, turns < 50 { last = box; turns += 1; box.grows(to: measured(natural)) }
            XCTAssertLessThan(turns, 5)
            XCTAssertEqual(box, natural, accuracy: 1)
        }
    }
}
