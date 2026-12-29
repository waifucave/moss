import Foundation

/// Any JSON, kept as it came: what a card holds before this phone decides how to draw it.
public indirect enum JSONValue: Hashable, Sendable, Decodable {
    case object([String: JSONValue]), array([JSONValue]), string(String), integer(Int64), number(Double), bool(Bool), null

    private struct Key: CodingKey { var stringValue: String; init(stringValue: String) { self.stringValue = stringValue }; var intValue: Int? { nil }; init?(intValue: Int) { nil } }
    public init(from decoder: Decoder) throws {
        if let c = try? decoder.container(keyedBy: Key.self) {
            var out: [String: JSONValue] = [:]
            for k in c.allKeys { out[k.stringValue] = try c.decode(JSONValue.self, forKey: k) }
            self = .object(out)
        } else if var c = try? decoder.unkeyedContainer() {
            var out: [JSONValue] = []
            while !c.isAtEnd { out.append(try c.decode(JSONValue.self)) }
            self = .array(out)
        } else {
            let c = try decoder.singleValueContainer()
            if c.decodeNil() { self = .null }
            else if let b = try? c.decode(Bool.self) { self = .bool(b) }
            else if let i = try? c.decode(Int64.self) { self = .integer(i) }
            else if let d = try? c.decode(Double.self) { self = .number(d) }
            else { self = .string(try c.decode(String.self)) }
        }
    }
    public init?(json: String) {
        guard let v = try? JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)) else { return nil }
        self = v
    }

    subscript(_ key: String) -> JSONValue? { if case .object(let o) = self { return o[key] } else { return nil } }
    var string: String? { if case .string(let s) = self { return s } else { return nil } }
    var array: [JSONValue]? { if case .array(let a) = self { return a } else { return nil } }
    var integer: Int64? { if case .integer(let i) = self { return i } else { return nil } }
    var isNull: Bool { self == .null }
    var isScalar: Bool { switch self { case .object, .array: return false; default: return true } }

    /// Every string in it through `f`: the core's visible-text rule, before anything is drawn. Names of parts too.
    func mapStrings(_ f: (String) -> String) -> JSONValue {
        switch self {
        case .string(let s): return .string(f(s))
        case .array(let a): return .array(a.map { $0.mapStrings(f) })
        case .object(let o): return .object(Dictionary(o.map { (f($0.key), $0.value.mapStrings(f)) }, uniquingKeysWith: { a, _ in a }))
        default: return self
        }
    }
}

/// Any field of a card as something this phone can draw, whether or not it has heard of it. The same rule as the desktop's
/// (`packages/protocol/src/card-readable.ts`), held to it by the same examples (`packages/core/test/approvals/engine-cards.json`,
/// `CardDrawingTests`): nothing of a value is left out.
enum CardReadable {
    /// The input keys a tool's call is read in first; the rest follow by name (JSON's own order is lost in decoding).
    static let keyOrder = ["file_path", "path", "command", "url", "query", "description", "old_string", "new_string", "content"]
    static let maxDepth = 12
    static let cardKeys: Set<String> = ["id", "kind", "computer", "session", "bot", "pluginId", "ownedBy", "origin", "subject", "issuedAt", "expiresAt", "options", "hash", "change", "binds", "fields", "children", "say", "access", "accessRow", "away"]

    /// A name from a program as words: `old_string` and `oldString` read "Old string".
    static func humanLabel(_ name: String) -> String {
        var spaced = "", last: Character?
        for ch in name {
            if let l = last, l.isASCII, l.isLowercase || l.isNumber, ch.isASCII, ch.isUppercase { spaced.append(" ") }
            spaced.append("_-.".contains(ch) ? " " : ch)
            last = ch
        }
        let words = spaced.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
        return words.isEmpty ? "Value" : words.prefix(1).uppercased() + words.dropFirst()
    }

    /// As JavaScript sorts strings: by UTF-16 units.
    static func byUnits(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }

    static func scalar(_ v: JSONValue) -> String {
        switch v {
        case .string(let s): return s
        case .integer(let i): return String(i)
        case .number(let d): return d == d.rounded() && abs(d) < 1e15 ? String(Int64(d)) : "\(d)"
        case .bool(let b): return b ? "Yes" : "No"
        case .null: return "None"
        case .array, .object: return json(v)
        }
    }

    /// A value past the depth anything is laid out to: its JSON, whole.
    private static func json(_ v: JSONValue) -> String {
        func quoted(_ s: String) -> String { (try? JSONEncoder().encode(s)).map { String(decoding: $0, as: UTF8.self) } ?? "\"\(s)\"" }
        switch v {
        case .string(let s): return quoted(s)
        case .array(let a): return "[" + a.map(json).joined(separator: ",") + "]"
        case .object(let o): return "{" + o.keys.sorted(by: byUnits).map { quoted($0) + ":" + json(o[$0]!) }.joined(separator: ",") + "}"
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        default: return scalar(v)
        }
    }

    static func rows(_ v: JSONValue, input: Bool = false) -> [SealedValue.Row] {
        var out: [SealedValue.Row] = []
        func add(_ v: JSONValue, _ at: String, _ depth: Int) {
            let here = at.isEmpty ? "Value" : at
            func under(_ l: String) -> String { at.isEmpty ? l : "\(at) › \(l)" }
            switch v {
            case .array(let a):
                if a.isEmpty { out.append(.init(label: input ? here + " []" : here, value: "None")) }
                else if !input && a.allSatisfy(\.isScalar) { out.append(.init(label: here, value: a.map(scalar).joined(separator: "\n"))) }
                else if depth >= maxDepth { out.append(.init(label: here, value: json(v))) }
                else { for (i, x) in a.enumerated() { add(x, input ? "\(here) [\(i + 1)]" : under(String(i + 1)), depth + 1) } }
            case .object(let o):
                if o.isEmpty { out.append(.init(label: input ? here + " {}" : here, value: "None")) }
                else if depth >= maxDepth { out.append(.init(label: here, value: json(v))) }
                else {
                    let lead = keyOrder.filter { o[$0] != nil }
                    for k in lead + o.keys.filter({ !lead.contains($0) }).sorted(by: byUnits) {
                        let key = input && k.wholeMatch(of: #/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/#) == nil ? json(.string(k)) : humanLabel(k)
                        add(o[k]!, under(key), depth + 1)
                    }
                }
            default:
                let kind: String
                switch v {
                case .bool: kind = " [boolean]"
                case .integer, .number: kind = " [number]"
                case .null: kind = " [null]"
                default: kind = ""
                }
                out.append(.init(label: input ? here + kind : here, value: scalar(v)))
            }
        }
        add(v, "", 0)
        return out
    }

    /// A field's value, whatever its shape, as something to draw. A shape this phone knows that carries something more is drawn as
    /// rows, so the something more is on screen too.
    static func value(_ v: JSONValue) -> SealedValue {
        switch v {
        case .array(let a): return !a.isEmpty && a.allSatisfy(\.isScalar) ? .list(a.map(scalar)) : .rows(rows(v))
        case .object(let o):
            func only(_ keys: String...) -> Bool { o.keys.allSatisfy(keys.contains) }
            switch o["type"]?.string {
            case "text": if let t = o["text"]?.string, only("type", "text") { return .text(t) }
            case "code": if let c = o["code"]?.string, o["language"] == nil || o["language"]?.string != nil, only("type", "code", "language") { return .code(c, language: o["language"]?.string) }
            case "list": if let i = o["items"]?.array, i.allSatisfy({ $0.string != nil }), only("type", "items") { return .list(i.compactMap(\.string)) }
            case "rows":
                if let r = o["rows"]?.array, only("type", "rows") {
                    let read = r.compactMap { row -> SealedValue.Row? in
                        guard case .object(let x) = row, let l = x["label"]?.string, let v = x["value"]?.string,
                              x["name"] == nil || x["name"] == .bool(true), x.keys.allSatisfy(["label", "value", "name"].contains) else { return nil }
                        return .init(label: l, value: v)
                    }
                    if read.count == r.count { return .rows(read) }
                }
            default: break
            }
            if let mime = o["mime"]?.string ?? o["mimeType"]?.string, ["image/png", "image/jpeg", "image/webp", "image/gif"].contains(mime), only("type", "mime", "mimeType", "data"),
               let s = o["data"]?.string, !s.isEmpty, let data = Data(base64Encoded: s) { return .picture(mime: mime, data: data) }
            return .rows(rows(v))
        default: return .text(scalar(v))
        }
    }

    /// A tool call's input as it is drawn: the JSON of a `json` code field as rows. Anything that isn't a whole JSON object (the
    /// engine clips a very long input) stays the code it is.
    static func input(_ v: SealedValue) -> SealedValue {
        guard case .code(let c, "json") = v, let o = JSONValue(json: c), case .object = o else { return v }
        return .rows(rows(o, input: true))
    }

    /// What a card carries that this phone has no name for: a part of the card itself, or something said of one of its answers or
    /// boxes. Each is one more field, so nothing the answer covers is off the screen.
    static func extras(_ card: [String: JSONValue]) -> [String: JSONValue] {
        var out = card.filter { !cardKeys.contains($0.key) }
        func about(_ list: JSONValue?, _ known: Set<String>) -> [String: JSONValue] {
            var more: [String: JSONValue] = [:]
            for case .object(let x) in list?.array ?? [] {
                let rest = x.filter { !known.contains($0.key) || ($0.key == "remember" && $0.value.string != "always") }
                if rest.isEmpty { continue }
                let id = x["id"]?.string ?? "", name = words(x["label"]) ?? humanLabel(id)
                more[more[name] == nil ? name : "\(name) (\(id))"] = .object(rest)
            }
            return more
        }
        let answers = about(card["options"], ["id", "kind", "label", "remember", "more"]), boxes = about(card["children"], ["id", "label", "checked"])
        if !answers.isEmpty { out["answers"] = .object(answers) }
        if !boxes.isEmpty { out["boxes"] = .object(boxes) }
        return out
    }
    /// A protocol `Text`: a string, or one per language (English first, else the first by name). Nil when it says nothing.
    static func words(_ t: JSONValue?) -> String? {
        let s: String?
        switch t {
        case .string(let x): s = x
        case .object(let o): s = o["en"]?.string ?? o.keys.sorted().lazy.compactMap { o[$0]?.string }.first
        default: s = nil
        }
        return s.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
    }
}
