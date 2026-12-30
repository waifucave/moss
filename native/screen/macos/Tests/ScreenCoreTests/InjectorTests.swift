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
        XCTAssertNil(inj.handle(["kind": "keyDown", "code": 0, "flags": ["shift"]]))
        XCTAssertNil(inj.handle(["kind": "keyDown", "code": 8]))
        XCTAssertNil(inj.handle(["kind": "keyUp", "code": 8]))
        XCTAssertEqual(inj.held().buttons, ["left"])
        XCTAssertEqual(inj.held().keys, [0])
        seen.removeAll()
        keyUps.removeAll()
        XCTAssertEqual(inj.releaseAll(), [])
        XCTAssertTrue(seen.contains(.leftMouseUp))
        XCTAssertTrue(seen.contains(.keyUp))
        XCTAssertEqual(keyUps.map { $0.code }, [0])
        XCTAssertTrue(keyUps.first?.flags.contains(.maskShift) == true)
        XCTAssertEqual(inj.held().buttons, [])
        XCTAssertEqual(inj.held().keys, [])
        // Nothing is held now: a second release posts nothing.
        seen.removeAll()
        XCTAssertEqual(inj.releaseAll(), [])
        XCTAssertEqual(seen, [])
    }

    func testAHeldModifierKeyIsLetGoOfToo() {
        // A modifier's own key code (55 is Command) may be made as a flags-changed event rather than a key-up; either is its release.
        let inj = InputInjector()
        var seen: [CGEventType] = []
        inj.sink = { e in seen.append(e.type) }
        XCTAssertNil(inj.handle(["kind": "keyDown", "code": 55, "flags": ["command"]]))
        XCTAssertEqual(inj.held().keys, [55])
        seen.removeAll()
        XCTAssertEqual(inj.releaseAll(), [])
        XCTAssertEqual(inj.held().keys, [])
        XCTAssertEqual(seen.count, 1, "its release was handed on once")
        XCTAssertTrue(seen[0] == .keyUp || seen[0] == .flagsChanged)
    }

    func testAClickAfterAShortcutIsAPlainClick() {
        // "All windows" is Control-Up, Paste is Command-V: neither modifier's own key is sent.
        for (code, name, mask) in [(126, "control", CGEventFlags.maskControl), (9, "command", .maskCommand)] {
            let inj = InputInjector()
            var seen: [(type: CGEventType, flags: CGEventFlags)] = []
            inj.sink = { e in seen.append((e.type, e.flags)) }
            XCTAssertNil(inj.handle(["kind": "keyDown", "code": code, "flags": [name]]))
            XCTAssertTrue(seen.last?.flags.contains(mask) == true)
            XCTAssertNil(inj.handle(["kind": "keyUp", "code": code, "flags": [name]]))
            XCTAssertEqual(seen.last?.type, .flagsChanged)
            XCTAssertFalse(seen.last?.flags.contains(mask) == true, "\(name) is let go of with its key")
            seen.removeAll()
            XCTAssertNil(inj.handle(["kind": "down", "button": "left", "x": 10.0, "y": 20.0]))
            XCTAssertNil(inj.handle(["kind": "up", "button": "left", "x": 10.0, "y": 20.0]))
            XCTAssertEqual(seen.map { $0.type }, [.leftMouseDown, .leftMouseUp])
            XCTAssertFalse(seen.contains { $0.flags.contains(mask) })
        }
    }

    func testAClickWithAHeldModifierKeyHasIt() {
        let inj = InputInjector()
        var clicks: [CGEventFlags] = []
        inj.sink = { e in if e.type == .leftMouseDown { clicks.append(e.flags) } }
        func click() { for kind in ["down", "up"] { XCTAssertNil(inj.handle(["kind": kind, "button": "left", "x": 10.0, "y": 20.0])) } }
        XCTAssertNil(inj.handle(["kind": "keyDown", "code": 55, "flags": ["command"]]))
        click()
        // A shortcut in between leaves the key that is down alone.
        XCTAssertNil(inj.handle(["kind": "keyDown", "code": 9, "flags": ["command"]]))
        XCTAssertNil(inj.handle(["kind": "keyUp", "code": 9, "flags": ["command"]]))
        click()
        // Its own key goes up with the flag still in the message.
        XCTAssertNil(inj.handle(["kind": "keyUp", "code": 55, "flags": ["command"]]))
        click()
        XCTAssertEqual(clicks.map { $0.contains(.maskCommand) }, [true, true, false])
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

    func testAStopSignalRunsTheHandlerOffTheMainQueueAndSchedulesTheBackstop() {
        let handled = expectation(description: "the handler ran")
        let backstopped = expectation(description: "the backstop ran")
        var onMain = true
        // SIGUSR1 stands in for SIGTERM, and the backstop is a flag: the real one exits the process, which a test must never do.
        let sources = ShutdownSignals.install([SIGUSR1], backstopMs: 50, backstop: { backstopped.fulfill() }) { sig in
            XCTAssertEqual(sig, SIGUSR1)
            onMain = Thread.isMainThread
            handled.fulfill()
        }
        // Sent to the process, as the engine does: `raise` aims at the calling thread, which a signal source does not hear.
        kill(getpid(), SIGUSR1)
        wait(for: [handled, backstopped], timeout: 5)
        XCTAssertFalse(onMain, "the stop is not queued behind the main queue")
        XCTAssertEqual(sources.count, 1)
        sources.forEach { $0.cancel() }
    }

    func testTheBackstopRunsEvenWhenTheHandlerNeverReturns() {
        let backstopped = expectation(description: "the backstop ran")
        let release = DispatchSemaphore(value: 0)
        let sources = ShutdownSignals.install([SIGUSR2], backstopMs: 50, backstop: { backstopped.fulfill() }) { _ in
            release.wait() // a handler stuck behind something it cannot finish
        }
        kill(getpid(), SIGUSR2)
        wait(for: [backstopped], timeout: 5)
        release.signal()
        sources.forEach { $0.cancel() }
    }

    func testTheBackstopRunsAtItsTimeAndOnlyThen() {
        let backstopped = expectation(description: "the backstop ran")
        let t0 = Date()
        var ranAfter = 0.0
        ExitBackstop.schedule(afterMs: 150) {
            ranAfter = Date().timeIntervalSince(t0)
            backstopped.fulfill()
        }
        // Scheduled, not run at once: the helper's `shutdown` schedules it first and goes on to let go and exit by itself.
        XCTAssertEqual(ranAfter, 0)
        wait(for: [backstopped], timeout: 5)
        XCTAssertGreaterThanOrEqual(ranAfter, 0.14)
        XCTAssertEqual(ExitBackstop.afterMs, 1000)
        XCTAssertEqual(ShutdownSignals.backstopMs, ExitBackstop.afterMs)
    }
}
