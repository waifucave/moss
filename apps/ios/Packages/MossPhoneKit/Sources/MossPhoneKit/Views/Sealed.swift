import Foundation

/// What a card draws: the sealed text with control characters and bidirectional marks made visible as escapes
/// (`\u{202E}`), so what the person approves is what runs; and a field too long for its space is cut openly, never silently.
public enum Sealed {
    public static func visible(_ s: String) -> String {
        var out = ""
        for scalar in s.unicodeScalars {
            let v = scalar.value
            let isBidi = (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v) || v == 0x200E || v == 0x200F || v == 0x061C
            let isControl = (v < 0x20 && v != 0x0A && v != 0x09) || (0x7F...0x9F).contains(v) || v == 0x200B || v == 0xFEFF
            // Marks and blanks that draw nothing at all (a soft hyphen, word joiners, fillers, tag characters).
            let isBlank = v == 0xAD || v == 0x180E || (0x2060...0x2064).contains(v) || v == 0x3164 || v == 0x115F || v == 0x1160 || (0xE0000...0xE007F).contains(v)
            if isBidi || isControl || isBlank { out += "\\u{" + String(v, radix: 16, uppercase: true) + "}" } else { out.unicodeScalars.append(scalar) }
        }
        return out
    }

    /// Before Show all, a long row still identifies both ends of a value.
    static func rowPreview(_ s: String, limit: Int) -> String {
        let v = visible(s)
        guard v.count > limit else { return v }
        let more = phoneText("{0} more characters", v.count - limit)
        return "\(v.prefix(limit / 2))\n[\(more)]\n\(v.suffix(limit - limit / 2))"
    }

    public struct Cut: Equatable, Sendable {
        public var shown: String
        public var hiddenCount: Int
    }
    /// The first `limit` characters (escaped), and how many were left out.
    public static func cut(_ s: String, limit: Int) -> Cut {
        let v = visible(s)
        guard v.count > limit else { return Cut(shown: v, hiddenCount: 0) }
        return Cut(shown: String(v.prefix(limit)), hiddenCount: v.count - limit)
    }
}
