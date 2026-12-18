import XCTest
@testable import ScreenCore

final class AnnexBTests: XCTestCase {
    let sps: [UInt8] = [0x67, 0x42, 0xc0, 0x28, 0xda]
    let pps: [UInt8] = [0x68, 0xce, 0x3c, 0x80]
    let idr: [UInt8] = [0x65, 0x88, 0x84, 0x00, 0x10]
    let slice: [UInt8] = [0x41, 0x9a, 0x02, 0x01]

    func testSplitWithFourAndThreeByteStartCodes() {
        let data: [UInt8] = [0, 0, 0, 1] + sps + [0, 0, 1] + pps + [0, 0, 0, 1] + idr
        let nals = AnnexB.split(data)
        XCTAssertEqual(nals, [sps, pps, idr])
        XCTAssertEqual(nals.map(AnnexB.nalType), [7, 8, 5])
    }

    func testJoinThenSplitRoundTrips() {
        let nals = [sps, pps, idr, slice]
        let joined = AnnexB.join(nals)
        XCTAssertEqual(Array(joined.prefix(4)), AnnexB.startCode)
        XCTAssertEqual(AnnexB.split(joined), nals)
    }

    func testAVCCRoundTrip() {
        let avcc = AnnexB.toAVCC([idr, slice])
        XCTAssertEqual(AnnexB.fromAVCC(avcc, lengthSize: 4) ?? [], [idr, slice])
    }

    func testMalformedAVCCIsRefused() {
        var avcc = AnnexB.toAVCC([idr])
        avcc.removeLast()
        XCTAssertNil(AnnexB.fromAVCC(avcc, lengthSize: 4))
        XCTAssertNil(AnnexB.fromAVCC([0, 0, 0, 0], lengthSize: 4))
        XCTAssertNil(AnnexB.fromAVCC([0, 0], lengthSize: 4))
        XCTAssertNil(AnnexB.fromAVCC(avcc, lengthSize: 9))
    }

    func testKeyframeCarriesParameterSetsInBand() {
        let wire = AnnexB.frame(nals: [idr], keyframe: true, sps: sps, pps: pps)
        XCTAssertEqual(AnnexB.split(wire).map(AnnexB.nalType), [7, 8, 5])
        XCTAssertTrue(AnnexB.hasKeyframe(AnnexB.split(wire)))
    }

    func testDeltaFrameCarriesNoParameterSets() {
        let wire = AnnexB.frame(nals: [slice], keyframe: false, sps: sps, pps: pps)
        XCTAssertEqual(AnnexB.split(wire).map(AnnexB.nalType), [1])
        XCTAssertFalse(AnnexB.hasKeyframe(AnnexB.split(wire)))
    }

    func testParameterSetsInInputAreNotDuplicated() {
        let wire = AnnexB.frame(nals: [sps, pps, idr], keyframe: true, sps: sps, pps: pps)
        XCTAssertEqual(AnnexB.split(wire).map(AnnexB.nalType), [7, 8, 5])
    }
}
