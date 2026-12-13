import Foundation
import OpenUI

// Where a control's `@OpenUrl` goes: a port of the desktop's links.ts (`safeLink`, `targetOf`, `wordsShowTarget`) and
// components.tsx's `destination`, one rule on every surface: http and https with a host, and mailto. One press opens
// at most the first link of its plan that may open; the control shows where it goes after its words (a web link's
// host, a mail link's address) unless they already say it. Markdown's links follow the same rule (`Markdown.isOpenable`).
//
// Swift's `URL(string:)` does not parse as the desktop's `new URL()` does, so the rule is written out here, as on Android
// (VisualLinks.kt): the scheme in lower case, a web address is `//` and a host, the host as a browser writes it (percent
// escapes decoded, Unicode labels in punycode, an IPv4 host as four numbers, an IPv6 host in brackets), the scheme's own
// port dropped. plugins/moss/plugins/conversation/link-cases.json is the table every surface keeps: the desktop's outcome
// for each link. The phone is stricter in one way, a row there says `phonesStricter`: a backslash, whitespace or a control
// character anywhere, and an empty mail address are refused.
enum VisualLinks {
    /// A link that may open: its address with the scheme and host as a browser writes them, and where it goes.
    struct Parsed {
        let href: String
        let target: String?
    }

    /// The link's rule, or nil when it may not open: it starts with its scheme, the scheme is http, https or mailto, and
    /// an http or https link has a host (a mailto link needs none, only something after the colon).
    static func parse(_ raw: String?) -> Parsed? {
        guard let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines), let colon = text.firstIndex(of: ":") else { return nil }
        let name = text[..<colon]
        guard let first = name.unicodeScalars.first, first.isASCII, CharacterSet.letters.contains(first),
              name.unicodeScalars.allSatisfy({ $0.isASCII && (CharacterSet.alphanumerics.contains($0) || "+.-".unicodeScalars.contains($0)) })
        else { return nil }
        let scheme = name.lowercased()
        guard scheme == "http" || scheme == "https" || scheme == "mailto" else { return nil }
        let blocked = CharacterSet.whitespacesAndNewlines.union(.controlCharacters)
        if text.unicodeScalars.contains(where: { blocked.contains($0) }) { return nil }
        let rest = String(text[text.index(after: colon)...])
        if scheme == "mailto" {
            if rest.isEmpty { return nil }
            let address = String(rest.prefix { $0 != "?" && $0 != "#" })
            return Parsed(href: "mailto:" + rest, target: address.removingPercentEncoding)
        }
        // A backslash is read as `/` by browsers, so the host it names can't be told.
        guard !text.contains("\\") else { return nil }
        // After `http:` or `https:` any run of slashes, even none, leads to the host, as the desktop's address parser reads it.
        let afterSlashes = String(rest.drop { $0 == "/" })
        let authority = String(afterSlashes.prefix { $0 != "/" && $0 != "?" && $0 != "#" })
        let tail = String(afterSlashes.dropFirst(authority.count))
        let user = authority.contains("@") ? String(authority[...authority.lastIndex(of: "@")!]) : ""
        let hostPort = authority.contains("@") ? String(authority[authority.index(after: authority.lastIndex(of: "@")!)...]) : authority
        let rawHost: String
        let rawPort: String
        if hostPort.hasPrefix("[") {
            guard let close = hostPort.firstIndex(of: "]") else { return nil }
            rawHost = String(hostPort[...close])
            let after = String(hostPort[hostPort.index(after: close)...])
            if !after.isEmpty && !after.hasPrefix(":") { return nil }
            rawPort = String(after.dropFirst())
        } else if let c = hostPort.lastIndex(of: ":") {
            rawHost = String(hostPort[..<c])
            rawPort = String(hostPort[hostPort.index(after: c)...])
            if rawHost.isEmpty { return nil }
        } else {
            rawHost = hostPort
            rawPort = ""
            if rawHost.isEmpty { return nil }
        }
        if rawPort.contains(where: { !("0"..."9").contains($0) }) { return nil }
        var port: Int? = nil
        if !rawPort.isEmpty {
            guard let n = Int(rawPort), n <= 65_535 else { return nil }
            if n != (scheme == "https" ? 443 : 80) { port = n }
        }
        let host: String
        if rawHost.hasPrefix("[") {
            guard let v6 = ipv6(rawHost) else { return nil }
            host = v6
        } else {
            guard let ascii = asciiHost(rawHost), let numbered = ipv4(ascii) else { return nil }
            host = numbered
        }
        let shown = port.map { "\(host):\($0)" } ?? host
        return Parsed(href: scheme + "://" + user + shown + tail, target: shown)
    }

    /// The link's absolute URL when it may open, else nil: the address as `parse` writes it.
    static func safe(_ raw: String?) -> URL? {
        guard let href = parse(raw)?.href else { return nil }
        if let url = URL(string: href) { return url }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "!#$%&'()*+,-./:;=?@[]_~"))
        return href.addingPercentEncoding(withAllowedCharacters: allowed).flatMap { URL(string: $0) }
    }

    /// Where a safe link goes, for the reader: a web link's host (with a port unless it is the scheme's own), a mail link's address.
    static func target(of url: URL) -> String? { parse(url.absoluteString)?.target }

    /// True when the control's words already say where it goes (the URL itself, or just its host).
    static func wordsShowTarget(_ words: String, _ url: URL) -> Bool {
        func bare(_ s: String) -> String {
            var t = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            for prefix in ["https://", "http://", "mailto:"] where t.hasPrefix(prefix) { t.removeFirst(prefix.count); break }
            while t.hasSuffix("/") { t.removeLast() }
            return t
        }
        let plain = bare(words)
        if plain.isEmpty { return false }
        let parsed = parse(url.absoluteString)
        if plain == bare(parsed?.href ?? url.absoluteString) { return true }
        return parsed?.target.map { plain == $0.lowercased() } ?? false
    }

    /// A domain host as a browser names it: percent escapes decoded, in lower case, its Unicode labels in punycode.
    private static func asciiHost(_ raw: String) -> String? {
        let decoded = raw.contains("%") ? raw.removingPercentEncoding : raw
        guard let decoded, !decoded.isEmpty,
              !decoded.unicodeScalars.contains(where: { $0.value <= 0x20 || "#/:<>?@[\\]^|%".unicodeScalars.contains($0) })
        else { return nil }
        // The ideographic and full-width full stops separate labels as the ASCII one does.
        let folded = String(String.UnicodeScalarView(decoded.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars.map {
            $0 == "\u{3002}" || $0 == "\u{FF0E}" || $0 == "\u{FF61}" ? "." : $0
        }))
        var labels: [String] = []
        for label in folded.split(separator: ".", omittingEmptySubsequences: false) {
            if label.unicodeScalars.allSatisfy(\.isASCII) { labels.append(String(label)); continue }
            // The punycode loop below grows with the square of the label; the desktop refuses a label this long too.
            if label.unicodeScalars.count > 1000 { return nil }
            guard let encoded = punycode(String(label)) else { return nil }
            labels.append("xn--" + encoded)
        }
        let ascii = labels.joined(separator: ".")
        return ascii.isEmpty ? nil : ascii
    }

    /// RFC 3492's encoder for one label.
    private static func punycode(_ label: String) -> String? {
        let input = label.unicodeScalars.map { Int($0.value) }
        let base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700
        func digit(_ d: Int) -> Character { Character(UnicodeScalar(UInt8(d < 26 ? 97 + d : 22 + d))) }
        func adapt(_ delta: Int, _ points: Int, _ first: Bool) -> Int {
            var d = first ? delta / damp : delta / 2
            d += d / points
            var k = 0
            while d > ((base - tMin) * tMax) / 2 { d /= base - tMin; k += base }
            return k + (base - tMin + 1) * d / (d + skew)
        }
        var out = ""
        for c in input where c < 128 { out.unicodeScalars.append(Unicode.Scalar(UInt8(c))) }
        let basic = out.count
        if basic > 0 { out += "-" }
        var n = 128, delta = 0, bias = 72, handled = basic
        while handled < input.count {
            guard let m = input.filter({ $0 >= n }).min() else { return nil }
            delta += (m - n) * (handled + 1)
            n = m
            for c in input {
                if c < n { delta += 1 }
                if c == n {
                    var q = delta
                    var k = base
                    while true {
                        let t = k <= bias ? tMin : (k >= bias + tMax ? tMax : k - bias)
                        if q < t { break }
                        out.append(digit(t + (q - t) % (base - t)))
                        q = (q - t) / (base - t)
                        k += base
                    }
                    out.append(digit(q))
                    bias = adapt(delta, handled + 1, handled == basic)
                    delta = 0
                    handled += 1
                }
            }
            delta += 1
            n += 1
        }
        return out
    }

    /// An IPv6 host as the desktop's address parser writes it: eight groups, or `::` once for a run of zero groups, an IPv4
    /// tail allowed, no zone; shown in brackets, lower case, the longest run of two or more zero groups (the first of equals) as `::`.
    private static func ipv6(_ bracketed: String) -> String? {
        guard bracketed.hasPrefix("["), bracketed.hasSuffix("]"), bracketed.count >= 4 else { return nil }
        let body = String(bracketed.dropFirst().dropLast())
        func dotted(_ s: String) -> [Int]? {
            let parts = s.split(separator: ".", omittingEmptySubsequences: false)
            guard parts.count == 4 else { return nil }
            var n: [Int] = []
            for p in parts {
                guard !p.isEmpty, p.count <= 3, p.allSatisfy({ $0.isASCII && $0.isNumber }), p == "0" || !p.hasPrefix("0"), let v = Int(p), v <= 255 else { return nil }
                n.append(v)
            }
            return [n[0] << 8 | n[1], n[2] << 8 | n[3]]
        }
        func groups(_ s: String, tail: Bool) -> [Int]? {
            if s.isEmpty { return [] }
            let parts = s.split(separator: ":", omittingEmptySubsequences: false)
            var out: [Int] = []
            for (i, p) in parts.enumerated() {
                if p.contains(".") {
                    guard tail, i == parts.count - 1, let v4 = dotted(String(p)) else { return nil }
                    out += v4
                } else {
                    guard (1...4).contains(p.count), p.allSatisfy({ $0.isASCII && $0.isHexDigit }), let n = Int(p, radix: 16) else { return nil }
                    out.append(n)
                }
            }
            return out
        }
        var all: [Int]
        if let gap = body.range(of: "::") {
            let rightText = String(body[gap.upperBound...])
            guard !rightText.contains("::"), let l = groups(String(body[..<gap.lowerBound]), tail: false), let r = groups(rightText, tail: true), l.count + r.count <= 7 else { return nil }
            all = l + Array(repeating: 0, count: 8 - l.count - r.count) + r
        } else {
            guard let g = groups(body, tail: true), g.count == 8 else { return nil }
            all = g
        }
        var best = (start: -1, length: 1)
        var i = 0
        while i < 8 {
            guard all[i] == 0 else { i += 1; continue }
            var j = i
            while j < 8 && all[j] == 0 { j += 1 }
            if j - i > best.length { best = (i, j - i) }
            i = j
        }
        func hex(_ range: Range<Int>) -> String { range.map { String(all[$0], radix: 16) }.joined(separator: ":") }
        if best.start < 0 { return "[" + hex(0..<8) + "]" }
        return "[" + hex(0..<best.start) + "::" + hex((best.start + best.length)..<8) + "]"
    }

    /// An IPv4 host as four decimal numbers (`0x7f.1`, `2130706433` and `0177.0.0.1` are all 127.x), the host itself when it
    /// does not end in a number, nil when it ends in one that is not an address.
    private static func ipv4(_ host: String) -> String? {
        var labels = host.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        if labels.count > 1, labels.last == "" { labels.removeLast() }
        guard let last = labels.last, !last.isEmpty else { return host }
        let hex = last.count >= 2 && last.hasPrefix("0x") && last.dropFirst(2).allSatisfy(\.isHexDigit)
        if !(last.allSatisfy({ $0.isASCII && $0.isNumber }) || hex) { return host }
        if labels.count > 4 { return nil }
        var numbers: [Int] = []
        for label in labels {
            guard let n = ipv4Number(label) else { return nil }
            numbers.append(n)
        }
        if numbers.dropLast().contains(where: { $0 > 255 }) { return nil }
        var limit = 1
        for _ in 0..<(5 - numbers.count) { limit *= 256 }
        guard let lastNumber = numbers.last, lastNumber < limit else { return nil }
        var value = lastNumber
        for (i, n) in numbers.dropLast().enumerated() {
            var m = n
            for _ in 0..<(3 - i) { m *= 256 }
            value += m
        }
        return "\((value >> 24) & 255).\((value >> 16) & 255).\((value >> 8) & 255).\(value & 255)"
    }

    /// One IPv4 number as the address parser reads it: `0x` hex, a leading `0` octal, else decimal; a huge one is capped, nil when it is not one.
    private static func ipv4Number(_ label: String) -> Int? {
        var digits = Substring(label)
        var radix = 10
        if digits.isEmpty { return nil }
        if digits.count >= 2, digits.hasPrefix("0x") { digits = digits.dropFirst(2); radix = 16 }
        else if digits.count >= 2, digits.hasPrefix("0") { digits = digits.dropFirst(1); radix = 8 }
        if digits.isEmpty { return 0 }
        var value = 0
        for c in digits {
            guard c.isASCII, let d = c.hexDigitValue, d < radix else { return nil }
            value = min(value * radix + d, 1 << 40)
        }
        return value
    }

    // MARK: plans (the part that needs OpenUI)

    /// The URLs a plan's `@OpenUrl` steps name, in order, as written.
    static func openSteps(_ plan: OpenUIActionPlan?) -> [String] {
        guard let plan else { return [] }
        return plan.action.steps.compactMap { step in
            if case .openURL(let written) = step { return written.string }
            return nil
        }
    }

    /// Where a press of this control would go: the first `@OpenUrl` step that may open, and where it goes to show
    /// after `shown` (nil when the words already say it).
    static func destination(_ plan: OpenUIActionPlan?, shown: String) -> (url: URL, host: String?)? {
        guard let url = openSteps(plan).lazy.compactMap({ safe($0) }).first else { return nil }
        let host = target(of: url)
        return (url, host != nil && !wordsShowTarget(shown, url) ? host : nil)
    }

    /// Whether a press may send the person's message: no action (the label is sent), `@ToAssistant`, or a library
    /// action (the desktop's `sends`).
    static func sends(_ plan: OpenUIActionPlan?) -> Bool {
        guard let plan else { return true }
        return plan.action.steps.contains { step in
            switch step {
            case .continueConversation, .custom: return true
            default: return false
            }
        }
    }

    /// Whether the plan has an `@OpenUrl` step at all.
    static func opens(_ plan: OpenUIActionPlan?) -> Bool { !openSteps(plan).isEmpty }
}
