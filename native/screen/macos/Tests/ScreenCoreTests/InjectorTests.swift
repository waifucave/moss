import XCTest
import CoreGraphics
@testable import ScreenCore

final class InjectorTests: XCTestCase {
    func testReleaseAllLetsGoOfAHeldButtonAndKeyAndPostsTheirUps() {
        let inj = InputInjector()
        var seen: [CGEventType] = []
        var keyUps: [(code: Int64, flags: CGEventFlags)] = []
        inj.sink = { e in
            seen.append(e.type)
            if e.type == .keyUp { keyUps.append((e.getIntegerValueField(.keyboardEventKeycode), e.flags)) }
        }
        XCTAssertNil(inj.handle(["kind": "down", "button": "left", "x": 10.0, "y": 20.0]))
        XCTAssertNil(inj.handle(["kind": "keyDown", "code": 55, "flags": ["command"]]))
        XCTAssertNil(inj.handle(["kind": "keyDown", "code": 8]))
        XCTAssertNil(inj.handle(["kind": "keyUp", "code": 8]))
        XCTAssertEqual(inj.held().buttons, ["left"])
        XCTAssertEqual(inj.held().keys, [55])
        seen.removeAll()
        inj.releaseAll()
        XCTAssertTrue(seen.contains(.leftMouseUp))
        XCTAssertTrue(seen.contains(.keyUp))
        XCTAssertEqual(keyUps.map { $0.code }, [55])
        XCTAssertTrue(keyUps[0].flags.contains(.maskCommand))
        XCTAssertEqual(inj.held().buttons, [])
        XCTAssertEqual(inj.held().keys, [])
        // Nothing is held now: a second release posts nothing.
        seen.removeAll()
        inj.releaseAll()
        XCTAssertEqual(seen, [])
    }

    func testARightButtonIsReleasedWhereItWasPressed() {
        let inj = InputInjector()
        var ups: [CGPoint] = []
        inj.sink = { e in if e.type == .rightMouseUp { ups.append(e.location) } }
        XCTAssertNil(inj.handle(["kind": "down", "button": "right", "x": 33.0, "y": 44.0]))
        inj.releaseAll()
        XCTAssertEqual(ups.count, 1)
        XCTAssertEqual(ups[0].x, 33, accuracy: 0.5)
        XCTAssertEqual(ups[0].y, 44, accuracy: 0.5)
    }

    func testAStopSignalRunsTheHandlerWithoutKillingTheProcess() {
        let got = expectation(description: "the handler ran")
        let q = DispatchQueue(label: "test.signals")
        // SIGUSR1 stands in for SIGTERM: the same source, and a test that ends is still a test.
        let sources = ShutdownSignals.install([SIGUSR1], queue: q) { sig in
            XCTAssertEqual(sig, SIGUSR1)
            got.fulfill()
        }
        raise(SIGUSR1)
        wait(for: [got], timeout: 5)
        XCTAssertEqual(sources.count, 1)
        sources.forEach { $0.cancel() }
    }
}
