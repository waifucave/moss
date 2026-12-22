import XCTest
@testable import ScreenCore

final class PacerTests: XCTestCase {
    func testNothingIsDroppedBeforeTheFirstAck() {
        let p = Pacer(window: 2, maxKbps: 6000)
        for i in 0..<6 {
            let a = p.onFrame(timestampUs: Int64(i), key: i == 0, nowMs: Double(i) * 16)
            XCTAssertTrue(a.send)
        }
        XCTAssertEqual(p.dropped, 0)
    }

    func testAFullWindowDropsAndAsksForAKeyframe() {
        let p = Pacer(window: 2, maxKbps: 6000)
        XCTAssertTrue(p.onFrame(timestampUs: 1, key: true, nowMs: 0).send)
        XCTAssertTrue(p.onFrame(timestampUs: 2, key: false, nowMs: 16).send)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 20)
        XCTAssertTrue(p.onFrame(timestampUs: 3, key: false, nowMs: 33).send)
        let a = p.onFrame(timestampUs: 4, key: false, nowMs: 50)
        XCTAssertFalse(a.send)
        XCTAssertTrue(a.requestKeyframe)
        XCTAssertEqual(p.dropped, 1)
    }

    func testDeltasWaitForAKeyframeAfterADrop() {
        let p = Pacer(window: 2, maxKbps: 6000)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 5)
        _ = p.onFrame(timestampUs: 2, key: false, nowMs: 10)
        _ = p.onFrame(timestampUs: 3, key: false, nowMs: 20)
        XCTAssertFalse(p.onFrame(timestampUs: 4, key: false, nowMs: 30).send)
        _ = p.onAck(timestampUs: 2, needKeyframe: false, nowMs: 40)
        let caughtUp = p.onAck(timestampUs: 3, needKeyframe: false, nowMs: 41)
        XCTAssertTrue(caughtUp.requestKeyframe)
        XCTAssertFalse(p.onFrame(timestampUs: 5, key: false, nowMs: 50).send)
        XCTAssertTrue(p.onFrame(timestampUs: 6, key: true, nowMs: 60).send)
        XCTAssertTrue(p.onFrame(timestampUs: 7, key: false, nowMs: 70).send)
    }

    func testAWindowFullForMoreThanARoundTripLowersTheBitrateOnce() {
        let p = Pacer(window: 2, maxKbps: 6000)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 10)
        _ = p.onFrame(timestampUs: 2, key: false, nowMs: 20)
        _ = p.onFrame(timestampUs: 3, key: false, nowMs: 30)
        XCTAssertNil(p.onFrame(timestampUs: 4, key: false, nowMs: 60).newKbps)
        let a = p.onFrame(timestampUs: 5, key: false, nowMs: 200)
        XCTAssertEqual(a.newKbps, 4200)
        XCTAssertNil(p.onFrame(timestampUs: 6, key: false, nowMs: 210).newKbps)
        XCTAssertEqual(p.lowered, 1)
    }

    func testTheBitrateNeverGoesBelowTheFloor() {
        let p = Pacer(window: 1, maxKbps: 1000, minKbps: 800)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 10)
        _ = p.onFrame(timestampUs: 2, key: false, nowMs: 20)
        var t = 200.0
        for i in 3..<40 { _ = p.onFrame(timestampUs: Int64(i), key: false, nowMs: t); t += 500 }
        XCTAssertEqual(p.kbps, 800)
    }

    func testACalmStretchRaisesItSlowlyUpToTheCeiling() {
        let p = Pacer(window: 2, maxKbps: 6000, startKbps: 3000)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 5)
        XCTAssertNil(p.onFrame(timestampUs: 2, key: false, nowMs: 1000).newKbps)
        _ = p.onAck(timestampUs: 2, needKeyframe: false, nowMs: 1001)
        XCTAssertEqual(p.onFrame(timestampUs: 3, key: false, nowMs: 3500).newKbps, 3450)
        _ = p.onAck(timestampUs: 3, needKeyframe: false, nowMs: 3501)
        XCTAssertNil(p.onFrame(timestampUs: 4, key: false, nowMs: 3600).newKbps)
        var last = p.kbps
        var t = 3600.0
        for i in 5..<200 {
            _ = p.onAck(timestampUs: Int64(i - 1), needKeyframe: false, nowMs: t)
            _ = p.onFrame(timestampUs: Int64(i), key: false, nowMs: t + 1100)
            t += 1200
            XCTAssertGreaterThanOrEqual(p.kbps, last)
            last = p.kbps
        }
        XCTAssertEqual(p.kbps, 6000)
    }

    func testAcksThatStopLetTheStreamGoOnFromAKeyframe() {
        let p = Pacer(window: 2, maxKbps: 6000)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 10)
        _ = p.onFrame(timestampUs: 2, key: false, nowMs: 20)
        _ = p.onFrame(timestampUs: 3, key: false, nowMs: 30)
        let a = p.onFrame(timestampUs: 4, key: false, nowMs: 6000)
        XCTAssertFalse(a.send)
        XCTAssertTrue(a.requestKeyframe)
        XCTAssertTrue(p.onFrame(timestampUs: 5, key: true, nowMs: 6016).send)
    }

    func testAViewerCanAskForAKeyframe() {
        let p = Pacer(window: 2, maxKbps: 6000)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        let a = p.onAck(timestampUs: 1, needKeyframe: true, nowMs: 5)
        XCTAssertTrue(a.requestKeyframe)
        XCTAssertFalse(p.onFrame(timestampUs: 2, key: false, nowMs: 20).send)
        XCTAssertTrue(p.onFrame(timestampUs: 3, key: true, nowMs: 40).send)
    }

    func testTheWindowIsClampedAndTheCeilingCanBeLowered() {
        XCTAssertEqual(Pacer(window: 99, maxKbps: 1000).window, 8)
        XCTAssertEqual(Pacer(window: 0, maxKbps: 1000).window, 1)
        let p = Pacer(window: 2, maxKbps: 6000)
        XCTAssertEqual(p.setMax(kbps: 2000).newKbps, 2000)
        XCTAssertEqual(p.kbps, 2000)
    }

    func testAPictureIsHeldBeforeItIsEncodedAndNothingIsThrownAway() {
        let p = Pacer(window: 8, maxKbps: 6000)
        XCTAssertTrue(p.gate(nowMs: 0).send)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 10)
        XCTAssertTrue(p.gate(nowMs: 16).send)
        _ = p.onFrame(timestampUs: 2, key: false, nowMs: 16)
        XCTAssertTrue(p.gate(nowMs: 20).send)
        XCTAssertFalse(p.gate(inEncoder: 1, nowMs: 20).send)
        _ = p.onFrame(timestampUs: 3, key: false, nowMs: 32)
        XCTAssertFalse(p.gate(nowMs: 33).send)
        _ = p.onAck(timestampUs: 2, needKeyframe: false, nowMs: 34)
        XCTAssertTrue(p.gate(nowMs: 34).send)
        XCTAssertTrue(p.onFrame(timestampUs: 4, key: false, nowMs: 34).send)
        XCTAssertEqual(p.dropped, 0)
    }

    func testMoreGoOutAtOnceWhileTheAcksStayQuickAndFewerWhenTheyComeLate() {
        let p = Pacer(window: 8, maxKbps: 6000)
        _ = p.onFrame(timestampUs: 0, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 0, needKeyframe: false, nowMs: 100)
        // A link with a round trip of 100 ms and room: every picture the screen has is offered, and held while the limit is reached.
        var out: [(ts: Int64, ms: Double)] = []
        var t = 100.0
        var ts: Int64 = 1
        while t < 2000 {
            while let f = out.first, t - f.ms >= 100 { _ = p.onAck(timestampUs: f.ts, needKeyframe: false, nowMs: t); out.removeFirst() }
            if p.gate(nowMs: t).send { XCTAssertTrue(p.onFrame(timestampUs: ts, key: false, nowMs: t).send); out.append((ts, t)); ts += 1 }
            t += 16
        }
        XCTAssertGreaterThanOrEqual(p.limit, 6)
        XCTAssertEqual(p.lowered, 0)
        let wide = p.limit
        // The same link with a queue on it: the acks take 300 ms.
        while t < 4000 {
            while let f = out.first, t - f.ms >= 300 { _ = p.onAck(timestampUs: f.ts, needKeyframe: false, nowMs: t); out.removeFirst() }
            if p.gate(nowMs: t).send { _ = p.onFrame(timestampUs: ts, key: false, nowMs: t); out.append((ts, t)); ts += 1 }
            t += 16
        }
        XCTAssertLessThan(p.limit, wide)
        XCTAssertLessThan(p.kbps, 6000)
        XCTAssertEqual(p.dropped, 0)
    }

    func testAKeyframesSlowAckIsNoQueue() {
        let p = Pacer(window: 8, maxKbps: 6000)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 10)
        _ = p.onFrame(timestampUs: 2, key: false, nowMs: 20)
        _ = p.onAck(timestampUs: 2, needKeyframe: false, nowMs: 30)
        _ = p.onFrame(timestampUs: 3, key: true, nowMs: 40)
        _ = p.onFrame(timestampUs: 4, key: false, nowMs: 56)
        _ = p.onAck(timestampUs: 3, needKeyframe: false, nowMs: 240)
        _ = p.onAck(timestampUs: 4, needKeyframe: false, nowMs: 245)
        XCTAssertEqual(p.lowered, 0)
    }

    func testAHeldPictureGoesOnFromAKeyframeWhenTheAcksStop() {
        let p = Pacer(window: 2, maxKbps: 6000)
        _ = p.onFrame(timestampUs: 1, key: true, nowMs: 0)
        _ = p.onAck(timestampUs: 1, needKeyframe: false, nowMs: 10)
        _ = p.onFrame(timestampUs: 2, key: false, nowMs: 20)
        _ = p.onFrame(timestampUs: 3, key: false, nowMs: 30)
        XCTAssertFalse(p.gate(nowMs: 1000).send)
        let a = p.gate(nowMs: 6000)
        XCTAssertTrue(a.send)
        XCTAssertTrue(a.requestKeyframe)
        XCTAssertTrue(p.onFrame(timestampUs: 4, key: true, nowMs: 6001).send)
    }

    func testABitrateThatIsNotUsedIsNotRaised() {
        let p = Pacer(window: 2, maxKbps: 6000, startKbps: 3000)
        var t = 0.0
        for i in 0..<100 {
            p.onBytes(1000, nowMs: t)
            _ = p.onFrame(timestampUs: Int64(i), key: i == 0, nowMs: t)
            _ = p.onAck(timestampUs: Int64(i), needKeyframe: false, nowMs: t + 5)
            t += 100
        }
        XCTAssertEqual(p.kbps, 3000)
        for i in 100..<200 {
            p.onBytes(30_000, nowMs: t)
            _ = p.onFrame(timestampUs: Int64(i), key: false, nowMs: t)
            _ = p.onAck(timestampUs: Int64(i), needKeyframe: false, nowMs: t + 5)
            t += 100
        }
        XCTAssertGreaterThan(p.kbps, 3000)
    }
}
