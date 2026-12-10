import Foundation

/// H.264 framing. A NAL unit is a byte array without its start code. The wire form is Annex B
/// (4-byte start codes, SPS and PPS in band before each keyframe), the same as the `h264`
/// codec of the browser stream; the encoder's own form is AVCC (length-prefixed).
public enum AnnexB {
    public static let startCode: [UInt8] = [0, 0, 0, 1]

    public static func nalType(_ nal: [UInt8]) -> UInt8 { (nal.first ?? 0) & 0x1f }

    /// Splits an Annex B stream into NAL units. Accepts 3- and 4-byte start codes.
    public static func split(_ b: [UInt8]) -> [[UInt8]] {
        var starts: [(pos: Int, len: Int)] = []
        var i = 0
        while i + 2 < b.count {
            if b[i] == 0 && b[i + 1] == 0 {
                if b[i + 2] == 1 { starts.append((i, 3)); i += 3; continue }
                if b[i + 2] == 0 && i + 3 < b.count && b[i + 3] == 1 { starts.append((i, 4)); i += 4; continue }
            }
            i += 1
        }
        var out: [[UInt8]] = []
        for (k, s) in starts.enumerated() {
            let begin = s.pos + s.len
            let end = k + 1 < starts.count ? starts[k + 1].pos : b.count
            if end > begin { out.append(Array(b[begin..<end])) }
        }
        return out
    }

    /// Joins NAL units with 4-byte start codes.
    public static func join(_ nals: [[UInt8]]) -> [UInt8] {
        var out: [UInt8] = []
        for n in nals { out += startCode; out += n }
        return out
    }

    /// Splits length-prefixed (AVCC) data into NAL units; nil when the lengths do not add up.
    public static func fromAVCC(_ b: [UInt8], lengthSize: Int) -> [[UInt8]]? {
        guard (1...4).contains(lengthSize) else { return nil }
        var out: [[UInt8]] = []
        var i = 0
        while i < b.count {
            guard i + lengthSize <= b.count else { return nil }
            var n = 0
            for k in 0..<lengthSize { n = (n << 8) | Int(b[i + k]) }
            i += lengthSize
            guard n > 0, i + n <= b.count else { return nil }
            out.append(Array(b[i..<(i + n)]))
            i += n
        }
        return out
    }

    /// Length-prefixes NAL units with 4-byte big-endian lengths.
    public static func toAVCC(_ nals: [[UInt8]]) -> [UInt8] {
        var out: [UInt8] = []
        for n in nals {
            let c = UInt32(n.count)
            out += [UInt8(c >> 24), UInt8((c >> 16) & 0xff), UInt8((c >> 8) & 0xff), UInt8(c & 0xff)]
            out += n
        }
        return out
    }

    /// One wire frame: a keyframe gets SPS and PPS in band in front of its slices.
    public static func frame(nals: [[UInt8]], keyframe: Bool, sps: [UInt8]?, pps: [UInt8]?) -> [UInt8] {
        var all: [[UInt8]] = []
        let slices = nals.filter { let t = nalType($0); return t != 7 && t != 8 }
        if keyframe, let s = sps, let p = pps { all = [s, p] }
        all += slices
        return join(all)
    }

    public static func hasKeyframe(_ nals: [[UInt8]]) -> Bool { nals.contains { nalType($0) == 5 } }
}

public enum Clock {
    /// Monotonic nanoseconds; every stage in the harness reads this one clock.
    public static func nowNs() -> UInt64 { DispatchTime.now().uptimeNanoseconds }
}

public enum Stats {
    public static func percentile(_ xs: [Double], _ q: Double) -> Double {
        if xs.isEmpty { return 0 }
        let s = xs.sorted()
        return s[min(s.count - 1, Int(Double(s.count) * q))]
    }
    public static func fmt(_ x: Double) -> String { String(format: "%.1f", x) }
}
