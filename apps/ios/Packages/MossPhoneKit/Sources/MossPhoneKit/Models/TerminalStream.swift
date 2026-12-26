import Foundation

/// A display-only stream. Keystrokes and pasted text go straight to the session, never to the message box.
public struct TerminalText: Decodable, Sendable {
    public struct Exit: Decodable, Sendable { public let code: Int? }
    public let data: String
    public let exited: Exit?
    public let pipes: Bool?
    public init(_ data: String) { self.data = data; exited = nil; pipes = nil }
}

public struct ReplyCommand: Identifiable, Hashable, Sendable {
    public let seq: Int64
    public let at: Int
    public let line: String
    public var id: Int { at }

    /// The environment checks this exact UTF-16 position and line against the recorded reply again at the press.
    static func choices(_ message: ChatMessage) -> [Self] {
        guard !message.coming, let seq = EarlierShown.seq(ofMessage: message.id), !EarlierShown.isShown(seq),
              let fence = try? NSRegularExpression(pattern: #"(?im)^(\x60{3,}|~{3,})[ \t]*(?:sh|shell|bash|zsh)[ \t]*\r?\n([^\r\n]+)\r?\n\1[ \t]*\r?$"#) else { return [] }
        let text = message.text as NSString
        return fence.matches(in: message.text, range: NSRange(location: 0, length: text.length)).compactMap { match in
            let line = text.substring(with: match.range(at: 2))
            guard !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, line.utf16.count <= 4000,
                  Sealed.visible(line) == line, line.unicodeScalars.allSatisfy({ scalar in
                      let p = scalar.properties
                      return !p.isDefaultIgnorableCodePoint && (!p.isWhitespace || scalar == " ") &&
                          ![.control, .privateUse, .unassigned].contains(p.generalCategory)
                  }) else { return nil }
            return Self(seq: seq, at: match.range.location, line: line)
        }
    }
}

public enum TerminalAction: Sendable {
    case write(String, paste: Bool)
    case resize(cols: Int, rows: Int)
    case close
}

public protocol SessionTerminalClient: Sendable {
    func openTerminal(_ id: String, on environment: String, cols: Int, rows: Int) async throws -> String
    func runCommand(_ id: String, command: ReplyCommand) async throws -> String
    func watchTerminal(_ id: String, tab: String) async throws -> (TerminalText, AsyncStream<TerminalText>)
    func terminalAction(_ id: String, tab: String, _ action: TerminalAction) async throws
}
public extension SessionTerminalClient {
    func openTerminal(_ id: String, on environment: String, cols: Int, rows: Int) async throws -> String { throw SessionPanelUnavailable() }
    func runCommand(_ id: String, command: ReplyCommand) async throws -> String { throw SessionPanelUnavailable() }
    func watchTerminal(_ id: String, tab: String) async throws -> (TerminalText, AsyncStream<TerminalText>) { throw SessionPanelUnavailable() }
    func terminalAction(_ id: String, tab: String, _ action: TerminalAction) async throws { throw SessionPanelUnavailable() }
}

/// A bounded text terminal. OSC, DCS and device requests are never shown, executed or answered.
struct TerminalBuffer {
    struct Ink: Equatable {
        var foreground, background: UInt8?
        var intense = false, reverse = false
    }
    struct Span { let text: String; let ink: Ink }
    private struct Cell {
        var scalar: Unicode.Scalar = " "
        var ink = Ink()
    }
    private struct Page {
        var lines: [[Cell]] = [[]]
        var row = 0, column = 0
        var saved: (Int, Int) = (0, 0)
        var ink = Ink()
        mutating func place(_ r: Int, _ c: Int, height: Int) {
            row = max(0, min(height - 1, r))
            column = max(0, min(16_383, c))
            while lines.count <= row { lines.append([]) }
        }
        mutating func eraseLine(_ mode: Int) {
            let count = lines[row].count
            switch mode {
            case 0: if column < count { lines[row].removeSubrange(column...) }
            case 1: for i in 0..<min(column + 1, count) { lines[row][i] = Cell() }
            case 2: lines[row].removeAll(keepingCapacity: true)
            default: break
            }
        }
    }
    private enum State { case text, escape, charset, csi, string, stringEscape }
    private var state = State.text
    private var args = ""
    private var page = Page()
    private var primary: Page?
    private var history = [[Cell]]()
    private var stored = 0
    private var height = 24
    private var width = 80
    private(set) var end: TerminalText.Exit?
    private(set) var pipes = false
    private(set) var clipped = false
    private(set) var applicationKeys = false
    var alternate: Bool { primary != nil }
    var display: String { spans.map(\.text).joined() }

    /// Keep a style run together even when its escape sequence arrived in several frames.
    var spans: [Span] {
        var runs = [Span](), ink = Ink(), text = ""
        func flush() {
            if !text.isEmpty { runs.append(Span(text: Sealed.visible(text), ink: ink)); text = "" }
        }
        func add(_ row: [Cell], newline: Bool) {
            for cell in row {
                if cell.ink != ink && runs.count < 4096 { flush(); ink = cell.ink }
                text.unicodeScalars.append(cell.scalar)
            }
            if newline { text += "\n" }
        }
        if !alternate { for row in history { add(row, newline: true) } }
        let last = max(page.row, page.lines.lastIndex(where: { !$0.isEmpty }) ?? 0)
        for i in 0...last { add(page.lines[i], newline: i < last) }
        flush()
        return runs
    }

    mutating func resize(cols: Int, rows: Int) {
        width = min(512, max(2, cols))
        height = min(160, max(1, rows))
        trim()
    }

    private mutating func trim() {
        while page.lines.count > height {
            let row = page.lines.removeFirst()
            page.row = max(page.row - 1, 0)
            if !alternate {
                history.append(row)
                stored += row.count + 1
                if stored > 96_000 || history.count > 2048 {
                    var n = 0
                    while n < history.count && (stored > 64_000 || history.count - n > 1536) {
                        stored -= history[n].count + 1
                        n += 1
                    }
                    history.removeFirst(n)
                    clipped = true
                }
            }
        }
    }
    private mutating func newline() {
        page.column = 0
        page.row += 1
        if page.row == page.lines.count { page.lines.append([]) }
        trim()
    }
    private mutating func write(_ scalar: Unicode.Scalar) {
        if alternate && page.column >= width { newline() }
        let r = page.row, x = page.column
        let cell = Cell(scalar: scalar, ink: page.ink)
        if x < page.lines[r].count { page.lines[r][x] = cell }
        else {
            if x > page.lines[r].count {
                let spaces = x - page.lines[r].count
                page.lines[r].append(contentsOf: repeatElement(Cell(), count: spaces))
            }
            page.lines[r].append(cell)
        }
        page.column += 1
        if page.lines[r].count > 16_384 {
            page.lines[r].removeFirst(4096)
            page.column -= 4096
            clipped = true
        }
    }

    mutating func receive(_ part: TerminalText) {
        if let exit = part.exited { end = exit }
        if part.pipes == true { pipes = true }
        for c in part.data.unicodeScalars {
            switch state {
            case .text:
                switch c.value {
                case 27: state = .escape
                case 0x9b: state = .csi; args = ""
                case 0x90, 0x98, 0x9d...0x9f: state = .string
                case 10: newline()
                case 13: page.column = 0
                case 8: page.column = max(0, page.column - 1)
                case 9: page.column = min(16_383, (page.column / 8 + 1) * 8)
                case 32...126, 160...: write(c)
                default: break
                }
            case .escape:
                state = .text
                switch c {
                case "[": state = .csi; args = ""
                case "]", "P", "X", "^", "_": state = .string
                case "(", ")", "*", "+": state = .charset
                case "7": page.saved = (page.row, page.column)
                case "8": page.place(page.saved.0, page.saved.1, height: height)
                case "c": page = Page(); primary = nil; applicationKeys = false
                default: break
                }
            case .charset: state = .text
            case .csi:
                if (64...126).contains(c.value) { interpret(c); state = .text }
                else if args.utf8.count < 96 { args.unicodeScalars.append(c) }
            case .string:
                if c.value == 7 || c.value == 0x9c { state = .text }
                else if c.value == 27 { state = .stringEscape }
            case .stringEscape: state = c == "\\" ? .text : .string
            }
        }
    }
    private mutating func interpret(_ final: Unicode.Scalar) {
        let special = args.hasPrefix("?")
        let fields = (special ? args.dropFirst() : args[...]).split(separator: ";", omittingEmptySubsequences: false)
        let values = fields.map { max(0, min(16_384, Int($0) ?? 0)) }
        let n = values.first ?? 0, count = max(1, n)
        let r = page.row, x = page.column
        if special {
            guard final == "h" || final == "l" else { return }
            let on = final == "h"
            for mode in values {
                switch mode {
                case 1: applicationKeys = on
                case 47, 1047, 1049:
                    if on && !alternate { primary = page; page = Page() }
                    else if !on, let saved = primary { primary = nil; page = saved; trim() }
                default: break
                }
            }
            return
        }
        switch final {
        case "m": colour(values.isEmpty ? [0] : values)
        case "A": page.place(r - count, x, height: height)
        case "B": page.place(r + count, x, height: height)
        case "C": page.place(r, min(width - 1, x + count), height: height)
        case "D": page.place(r, x - count, height: height)
        case "E": page.place(r + count, 0, height: height)
        case "F": page.place(r - count, 0, height: height)
        case "G": page.place(r, min(width, count) - 1, height: height)
        case "d": page.place(count - 1, x, height: height)
        case "H", "f": page.place(count - 1, min(width, values.dropFirst().first ?? 1) - 1, height: height)
        case "s": page.saved = (r, x)
        case "u": page.place(page.saved.0, page.saved.1, height: height)
        case "K": page.eraseLine(n)
        case "J":
            if n == 3 { history.removeAll(); stored = 0 }
            else if n == 2 { page.lines = Array(repeating: [], count: r + 1) }
            else if n == 1 { page.eraseLine(1); for i in 0..<r { page.lines[i] = [] } }
            else if n == 0 { page.eraseLine(0); page.lines.removeSubrange((r + 1)..<page.lines.count) }
        default: break
        }
    }
    private mutating func colour(_ values: [Int]) {
        var i = 0
        while i < values.count {
            let n = values[i]
            switch n {
            case 0: page.ink = Ink()
            case 1: page.ink.intense = true
            case 22: page.ink.intense = false
            case 7: page.ink.reverse = true
            case 27: page.ink.reverse = false
            case 30...37, 90...97: page.ink.foreground = UInt8(n < 90 ? n - 30 : n - 82)
            case 40...47, 100...107: page.ink.background = UInt8(n < 100 ? n - 40 : n - 92)
            case 39: page.ink.foreground = nil
            case 49: page.ink.background = nil
            case 38, 48:
                if i + 2 < values.count, values[i + 1] == 5 {
                    let colour = UInt8(clamping: values[i + 2])
                    if n == 38 { page.ink.foreground = colour } else { page.ink.background = colour }
                    i += 2
                } else if i + 1 < values.count, values[i + 1] == 2 {
                    i += 4
                }
            default: break
            }
            i += 1
        }
    }
}
