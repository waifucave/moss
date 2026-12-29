import Foundation

#if DEBUG
/// The sample shell of the pictures and tests: it writes back what is typed, key by key, and runs one program that takes the whole
/// screen, `pick`: the arrows move in its list, Return picks, Escape leaves.
struct FakeTerminal {
    private(set) var kept = "$ "
    private var line = "", picking: Int?
    /// Each write as it came.
    private(set) var writes: [String] = []
    static let choices = ["Apples", "Bread", "Coffee", "Oranges"]

    mutating func write(_ data: String) -> String {
        writes.append(data)
        var out = "", rest = Substring(data)
        while let c = rest.unicodeScalars.first {
            var key = String(c)
            if c == "\u{1b}", let end = rest.unicodeScalars.dropFirst(2).firstIndex(where: { (64...126).contains($0.value) }), rest.unicodeScalars.dropFirst().first.map({ "[O".unicodeScalars.contains($0) }) == true {
                key = String(rest.unicodeScalars[...end])
            }
            rest = Substring(String(String.UnicodeScalarView(rest.unicodeScalars.dropFirst(key.unicodeScalars.count))))
            out += picking == nil ? shell(key) : pick(key)
        }
        kept += out
        return out
    }

    private mutating func shell(_ key: String) -> String {
        switch key {
        case "\r", "\n":
            let ran = line; line = ""
            if ran == "pick" { picking = 0; return "\r\n\u{1b}[?1049h\u{1b}[?25l\u{1b}[?1h" + drawn }
            return "\r\n$ "
        case "\u{7f}":
            guard !line.isEmpty else { return "" }
            line.removeLast(); return "\u{8} \u{8}"
        case "\u{3}": line = ""; return "^C\r\n$ "
        default:
            guard key.unicodeScalars.count == 1, key.unicodeScalars.first!.value >= 32 else { return "" }
            line += key; return key
        }
    }
    private mutating func pick(_ key: String) -> String {
        switch key {
        case "\u{1b}OA": picking = max(0, picking! - 1)
        case "\u{1b}OB": picking = min(Self.choices.count - 1, picking! + 1)
        case "\r": let name = Self.choices[picking!]; picking = nil; return "\u{1b}[?1l\u{1b}[?25h\u{1b}[?1049lPicked \(name)\r\n$ "
        case "\u{1b}", "\u{3}": picking = nil; return "\u{1b}[?1l\u{1b}[?25h\u{1b}[?1049lNothing picked\r\n$ "
        default: return ""
        }
        return drawn
    }
    private var drawn: String {
        "\u{1b}[2J\u{1b}[H\u{1b}[1mWhat goes in the basket?\u{1b}[0m\r\n\r\n" + Self.choices.enumerated().map { i, name in
            i == picking ? "\u{1b}[7m > \(name) \u{1b}[0m\r\n" : "   \(name)\r\n"
        }.joined() + "\r\n\u{1b}[2mReturn picks, Escape leaves\u{1b}[0m"
    }
}
#endif
