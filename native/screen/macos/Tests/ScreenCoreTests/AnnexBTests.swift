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

    // HEVC, as the low-latency encoder gave it on GitHub's Macs (a display of 1024 x 768, Main; run 53308834308).
    let vps: [UInt8] = [0x40, 0x01, 0x0c, 0x03, 0xff, 0xff, 0x01, 0x60, 0x00, 0x00, 0x03, 0x00, 0xb0, 0x00, 0x00, 0x03, 0x00, 0x00, 0x03, 0x00, 0x78, 0x00, 0x00, 0x0c, 0xc0, 0x90]
    let hevcSps: [UInt8] = [0x42, 0x01, 0x03, 0x01, 0x60, 0x00, 0x00, 0x03, 0x00, 0xb0, 0x00, 0x00, 0x03, 0x00, 0x00, 0x03, 0x00, 0x78, 0x00, 0x00, 0xa0, 0x02, 0x00, 0x80, 0x30, 0x16, 0x20, 0x33, 0xb9, 0x14, 0x86, 0x2e, 0x7e, 0x13, 0xd0, 0xbe, 0xa1, 0xbd, 0x50, 0xfe, 0xaa, 0x08, 0xf5, 0x54, 0x13, 0xea, 0xaa, 0x0a, 0xf5, 0x55, 0x41, 0x7e, 0xaa, 0xaa, 0x0c, 0xf5, 0x55, 0x54, 0xa6, 0xa0, 0x40, 0x40, 0x40, 0x7f, 0x08, 0x04, 0x10]
    let hevcPps: [UInt8] = [0x44, 0x01, 0xc0, 0x72, 0xf0, 0x5b, 0x24]
    /// The first byte of a keyframe's picture (type 20, 0x28) reads as a PPS in H.264.
    let hevcKey: [UInt8] = [0x28, 0x01, 0xaf, 0x1d]

    func testAnHevcKeyframeCarriesItsParameterSetsAndItsPicture() {
        let wire = AnnexB.frame(nals: [hevcKey], keyframe: true, sets: [vps, hevcSps, hevcPps], codec: .hevc)
        XCTAssertEqual(AnnexB.split(wire), [vps, hevcSps, hevcPps, hevcKey])
        XCTAssertEqual(AnnexB.split(wire).map(VideoCodec.hevcType), [32, 33, 34, 20])
        XCTAssertEqual(AnnexB.split(AnnexB.frame(nals: [vps, hevcSps, hevcPps, hevcKey], keyframe: false, sets: [vps], codec: .hevc)), [hevcKey])
    }

    func testTheCodecStrings() {
        XCTAssertEqual(VideoCodec.hevc.codecString([vps, hevcSps, hevcPps]), "hev1.1.6.L120.B0")
        XCTAssertEqual(VideoCodec.h264.codecString([sps, pps]), "avc1.42C028")
        XCTAssertEqual(VideoCodec.high.codecString([[0x27, 0x64, 0x00, 0x34], pps]), "avc1.640034")
        XCTAssertNil(VideoCodec.hevc.codecString([vps, [0x42, 0x01, 0x03]]))
        XCTAssertNil(VideoCodec.h264.codecString([]))
    }

    func testAnH264FrameIsAsItWas() {
        for codec in [VideoCodec.h264, .high] {
            XCTAssertEqual(AnnexB.frame(nals: [sps, pps, idr], keyframe: true, sets: [sps, pps], codec: codec), AnnexB.frame(nals: [idr], keyframe: true, sps: sps, pps: pps))
            XCTAssertEqual(AnnexB.frame(nals: [slice], keyframe: false, sets: [sps, pps], codec: codec), AnnexB.frame(nals: [slice], keyframe: false, sps: sps, pps: pps))
        }
        XCTAssertEqual(StreamFrame.config(width: 8, height: 4, codecString: "avc1.420034", codec: VideoCodec.h264.stream), StreamFrame.config(width: 8, height: 4, codecString: "avc1.420034"))
    }
}
