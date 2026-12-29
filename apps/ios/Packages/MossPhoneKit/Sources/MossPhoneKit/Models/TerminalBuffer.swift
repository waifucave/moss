import Foundation

/// A bounded text terminal: a grid of cells as an xterm-style program draws it, and the lines that left its top.
/// OSC, DCS and device requests are never shown, executed or answered.
struct TerminalBuffer {
    /// A colour of the palette (0 to 255), or one the program mixed itself (`rgb`).
    enum Colour: Equatable { case palette(UInt8), rgb(UInt8, UInt8, UInt8) }
    struct Ink: Equatable {
        var foreground, background: Colour?
        var intense = false, faint = false, italic = false, underline = false, struck = false, reverse = false, hidden = false
        /// The cell the program's cursor stands on.
        var cursor = false
    }
    struct Span: Equatable { let text: String; let ink: Ink }
    struct Cell: Equatable {
        var scalar: Unicode.Scalar = " "
        /// Marks that stand on the letter before them.
        var marks = ""
        var ink = Ink()
        /// The second half of a wide letter: it holds nothing itself.
        var tail = false
    }
    struct Line: Equatable {
        var cells: [Cell] = []
        /// The program wrote on past the edge: the next line goes on with this one.
        var goesOn = false
    }
    private struct Cursor { var row = 0, column = 0, ink = Ink(), drawing = false, origin = false }
    private struct Page {
        var lines: [Line]
        /// A column past the last one: the letter there is written, and the next one goes to a new line.
        var at = Cursor()
        var saved: Cursor?
        var top = 0, bottom: Int
        init(height: Int) { lines = Array(repeating: Line(), count: height); bottom = height - 1 }
    }
    private enum State { case text, escape, charset(Bool), hash, csi, string, stringEscape }

    /// The most the lines that left the top may hold, in cells and in lines, and what is left of them once they are cut.
    static let kept = (cells: 96_000, lines: 2048), cut = (cells: 64_000, lines: 1536)

    private var state = State.text
    private var args = ""
    private var page = Page(height: 24)
    private var primary: Page?
    private(set) var history = [Line]()
    /// How many lines were dropped from the history's start: the first one kept has this number.
    private(set) var dropped = 0
    private var stored = 0
    private var height = 24
    private var width = 80
    private var wraps = true, inserts = false
    private var last: Unicode.Scalar?
    private(set) var end: TerminalText.Exit?
    private(set) var pipes = false
    private(set) var applicationKeys = false
    /// The program shows its cursor.
    private(set) var showsCursor = true
    var clipped: Bool { dropped > 0 }
    var alternate: Bool { primary != nil }
    var display: String { spans.map(\.text).joined() }

    /// All that stands there, the lines that left the top first.
    var spans: [Span] {
        (alternate ? [] : Self.spans(history, more: true)) + screen(cursor: false)
    }

    /// The program's own screen, down to its last line with something on it, or the cursor's.
    func screen(cursor: Bool) -> [Span] {
        var lines = page.lines
        let row = min(page.at.row, height - 1), column = min(page.at.column, width - 1)
        let shown = cursor && showsCursor && end == nil
        if shown {
            while lines[row].cells.count <= column { lines[row].cells.append(Cell()) }
            let at = lines[row].cells[column].tail && column > 0 ? column - 1 : column
            lines[row].cells[at].ink.cursor = true
        }
        let end = max(row, lines.lastIndex(where: { !$0.cells.isEmpty }) ?? 0)
        return Self.spans(lines[0...end], more: false)
    }

    /// A style run stays together, whether or not it came in several pieces. `more`: something follows the last line.
    static func spans(_ lines: some Collection<Line>, more: Bool) -> [Span] {
        var runs = [Span](), ink = Ink(), text = ""
        func flush() {
            if !text.isEmpty { runs.append(Span(text: Sealed.visible(text), ink: ink)); text = "" }
        }
        var left = lines.count
        for line in lines {
            left -= 1
            for cell in line.cells where !cell.tail {
                if cell.ink != ink && (runs.count < 4096 || cell.ink.cursor || ink.cursor) { flush(); ink = cell.ink }
                text.unicodeScalars.append(cell.scalar)
                text += cell.marks
            }
            if !line.goesOn && (left > 0 || more) {
                // (A line's end has no colour of its own: a coloured one would run on to the edge.)
                if ink.background != nil || ink.reverse || ink.cursor || ink.underline { flush(); ink = Ink() }
                text += "\n"
            }
        }
        flush()
        return runs
    }

    mutating func resize(cols: Int, rows: Int) {
        let cols = min(512, max(2, cols)), rows = min(160, max(1, rows))
        guard cols != width || rows != height else { return }
        width = cols
        if rows != height {
            let gone = Self.fit(&page, to: rows)
            if !alternate { gone.forEach { keep($0) } }
            if var under = primary { Self.fit(&under, to: rows).forEach { keep($0) }; primary = under }
            height = rows
        }
        page.top = 0; page.bottom = height - 1
        primary?.top = 0; primary?.bottom = height - 1
    }
    /// Fewer lines: the empty ones under the cursor go first, then those at the top, which stay to be scrolled to.
    private static func fit(_ page: inout Page, to rows: Int) -> [Line] {
        var gone = [Line]()
        while page.lines.count > rows {
            if page.at.row < page.lines.count - 1, page.lines.last?.cells.isEmpty == true { page.lines.removeLast() }
            else {
                gone.append(page.lines.removeFirst())
                page.at.row = max(0, page.at.row - 1)
            }
        }
        while page.lines.count < rows { page.lines.append(Line()) }
        page.at.row = min(page.at.row, rows - 1)
        return gone
    }

    private mutating func keep(_ line: Line) {
        history.append(line)
        stored += line.cells.count + 1
        guard stored > Self.kept.cells || history.count > Self.kept.lines else { return }
        var n = 0
        while n < history.count && (stored > Self.cut.cells || history.count - n > Self.cut.lines) {
            stored -= history[n].cells.count + 1
            n += 1
        }
        history.removeFirst(n)
        dropped += n
    }

    // MARK: Moving

    private mutating func place(_ row: Int, _ column: Int, within region: Bool = false) {
        let top = region ? page.top : 0, bottom = region ? page.bottom : height - 1
        page.at.row = max(top, min(bottom, row))
        page.at.column = max(0, min(width - 1, column))
    }
    /// The column the cursor is seen on.
    private var column: Int { min(page.at.column, width - 1) }
    /// Up or down by lines: never out of the region it is in.
    private mutating func step(_ n: Int, column: Int) {
        let row = page.at.row
        let top = row >= page.top ? page.top : 0, bottom = row <= page.bottom ? page.bottom : height - 1
        page.at.row = max(top, min(bottom, row + n))
        page.at.column = max(0, min(width - 1, column))
    }
    private mutating func scrollUp(_ n: Int, from top: Int? = nil) {
        let first = top ?? page.top
        for _ in 0..<min(n, page.bottom - first + 1) {
            let line = page.lines.remove(at: first)
            page.lines.insert(blank, at: page.bottom)
            if first == 0 && !alternate && top == nil { keep(line) }
        }
    }
    private mutating func scrollDown(_ n: Int, from top: Int? = nil) {
        let first = top ?? page.top
        for _ in 0..<min(n, page.bottom - first + 1) {
            page.lines.remove(at: page.bottom)
            page.lines.insert(blank, at: first)
        }
    }
    private mutating func down() {
        if page.at.row == page.bottom { scrollUp(1) }
        else if page.at.row < height - 1 { page.at.row += 1 }
        page.at.column = column
    }
    private mutating func up() {
        if page.at.row == page.top { scrollDown(1) } else if page.at.row > 0 { page.at.row -= 1 }
        page.at.column = column
    }

    // MARK: Writing

    /// What an erased cell is: a space on the colour the program chose.
    private var space: Cell { Cell(ink: Ink(background: page.at.ink.background)) }
    private var blank: Line { page.at.ink.background == nil ? Line() : Line(cells: Array(repeating: space, count: width)) }

    private mutating func write(_ given: Unicode.Scalar) {
        let scalar = page.at.drawing ? Self.drawn(given) : given
        let wide = Self.columns(scalar)
        if wide == 0 {
            // A mark stands on the letter before it.
            let row = page.at.row, before = page.at.column - 1
            guard before >= 0, before < page.lines[row].cells.count else { return }
            let at = page.lines[row].cells[before].tail ? before - 1 : before
            if at >= 0, page.lines[row].cells[at].marks.unicodeScalars.count < 8 { page.lines[row].cells[at].marks.unicodeScalars.append(scalar) }
            return
        }
        if page.at.column + wide > width {
            if wraps {
                page.lines[page.at.row].goesOn = true
                page.at.column = 0
                down()
            } else { page.at.column = max(0, width - wide) }
        }
        last = given
        let row = page.at.row, x = page.at.column
        while page.lines[row].cells.count < x { page.lines[row].cells.append(Cell()) }
        var cells = [Cell(scalar: scalar, ink: page.at.ink)]
        if wide == 2 { cells.append(Cell(ink: page.at.ink, tail: true)) }
        if inserts { page.lines[row].cells.insert(contentsOf: cells, at: x) }
        else {
            split(row, x); split(row, x + wide)
            page.lines[row].cells.replaceSubrange(x..<min(x + wide, page.lines[row].cells.count), with: cells)
        }
        if page.lines[row].cells.count > width { page.lines[row].cells.removeLast(page.lines[row].cells.count - width) }
        page.at.column += wide
    }
    /// A wide letter that loses one half leaves a space in the other.
    private mutating func split(_ row: Int, _ x: Int) {
        guard x > 0, x < page.lines[row].cells.count, page.lines[row].cells[x].tail else { return }
        page.lines[row].cells[x - 1] = Cell(ink: page.lines[row].cells[x - 1].ink)
        page.lines[row].cells[x] = Cell(ink: page.lines[row].cells[x].ink)
    }

    private mutating func erase(_ row: Int, _ range: Range<Int>) {
        let range = range.clamped(to: 0..<width)
        guard !range.isEmpty else { return }
        split(row, range.lowerBound); split(row, range.upperBound)
        if range.upperBound == width {
            page.lines[row].goesOn = false
            if page.at.ink.background == nil {
                if range.lowerBound < page.lines[row].cells.count { page.lines[row].cells.removeSubrange(range.lowerBound...) }
                return
            }
        }
        while page.lines[row].cells.count < range.upperBound { page.lines[row].cells.append(Cell()) }
        for i in range { page.lines[row].cells[i] = space }
    }

    mutating func receive(_ part: TerminalText) {
        if let exit = part.exited { end = exit }
        // (A tab that speaks again runs its next command.)
        else if !part.data.isEmpty { end = nil }
        if part.pipes == true { pipes = true }
        for c in part.data.unicodeScalars { take(c) }
    }

    private mutating func take(_ c: Unicode.Scalar) {
        switch state {
        case .text: if c.value < 32 || (127..<160).contains(c.value) { control(c) } else { write(c) }
        case .escape: escape(c)
        case .charset(let first):
            if first { page.at.drawing = c == "0" }
            state = .text
        case .hash: state = .text
        case .csi:
            if (64...126).contains(c.value) { state = .text; interpret(c) }
            else if c.value == 27 { state = .escape }
            // (A control letter in the middle of a sequence does what it does anywhere.)
            else if c.value < 32 { control(c) }
            else if args.utf8.count < 96 { args.unicodeScalars.append(c) }
        case .string:
            if c.value == 7 || c.value == 0x9c { state = .text }
            else if c.value == 27 { state = .stringEscape }
        case .stringEscape: state = c == "\\" ? .text : .string
        }
    }

    private mutating func control(_ c: Unicode.Scalar) {
        switch c.value {
        case 27: state = .escape
        case 0x9b: state = .csi; args = ""
        case 0x90, 0x98, 0x9d...0x9f: state = .string
        // (Output that didn't come through a console ends its lines with this one alone.)
        case 10...12: if !alternate { page.at.column = 0 }; down()
        case 0x84: down()
        case 0x85: page.at.column = 0; down()
        case 0x8d: up()
        case 13: page.at.column = 0
        case 8: page.at.column = max(0, column - 1)
        case 9: page.at.column = min(width - 1, (column / 8 + 1) * 8)
        case 14: page.at.drawing = true
        case 15: page.at.drawing = false
        default: break
        }
    }

    private mutating func escape(_ c: Unicode.Scalar) {
        state = .text
        switch c {
        case "[": state = .csi; args = ""
        case "]", "P", "X", "^", "_": state = .string
        case "(": state = .charset(true)
        case ")", "*", "+", "-", ".", "/", "%", " ": state = .charset(false)
        case "#": state = .hash
        case "7": page.saved = page.at
        case "8": restore()
        case "D": down()
        case "E": page.at.column = 0; down()
        case "M": up()
        case "c":
            page = Page(height: height); primary = nil
            applicationKeys = false; showsCursor = true; wraps = true; inserts = false
        default: break
        }
    }
    private mutating func restore() {
        page.at = page.saved ?? Cursor()
        page.at.row = min(page.at.row, height - 1); page.at.column = min(page.at.column, width)
    }

    private mutating func interpret(_ final: Unicode.Scalar) {
        // `ESC [ > …`, `ESC [ = …`, `ESC [ < …` and those with a mark before the last letter ask or set what isn't kept here.
        let special = args.first.flatMap { "?><=".contains($0) ? $0 : nil }
        let body = special == nil ? args[...] : args.dropFirst()
        if let mark = body.unicodeScalars.last, (32...47).contains(mark.value) {
            if mark == "!" && final == "p" { showsCursor = true; applicationKeys = false; wraps = true; inserts = false; page.at.ink = Ink(); page.top = 0; page.bottom = height - 1 }
            return
        }
        if final == "m" { if special == nil { colour(body) }; return }
        let values = body.split(separator: ";", omittingEmptySubsequences: false).map { max(0, min(16_384, Int($0) ?? 0)) }
        if let special {
            if special == "?", final == "h" || final == "l" { for mode in values { set(mode, final == "h") } }
            return
        }
        let n = values.first ?? 0, count = max(1, n), r = page.at.row, x = column
        switch final {
        case "@":
            guard x < page.lines[r].cells.count else { return }
            split(r, x)
            page.lines[r].cells.insert(contentsOf: Array(repeating: space, count: min(count, width - x)), at: x)
            if page.lines[r].cells.count > width { page.lines[r].cells.removeLast(page.lines[r].cells.count - width) }
        case "A": step(-count, column: x)
        case "B", "e": step(count, column: x)
        case "C", "a": place(r, x + count)
        case "D": place(r, x - count)
        case "E": step(count, column: 0)
        case "F": step(-count, column: 0)
        case "G", "`": place(r, count - 1)
        case "I": page.at.column = min(width - 1, (x / 8 + count) * 8)
        case "Z": page.at.column = max(0, ((x + 7) / 8 - count) * 8)
        case "d": place((page.at.origin ? page.top : 0) + count - 1, x, within: page.at.origin)
        case "H", "f": place((page.at.origin ? page.top : 0) + count - 1, max(1, values.dropFirst().first ?? 1) - 1, within: page.at.origin)
        case "J":
            switch n {
            case 0: erase(r, x..<width); for i in (r + 1)..<max(r + 1, height) { page.lines[i] = blank }
            case 1: for i in 0..<r { page.lines[i] = blank }; erase(r, 0..<(x + 1))
            case 2: for i in 0..<height { page.lines[i] = blank }
            case 3: dropped += history.count; history.removeAll(); stored = 0
            default: break
            }
        case "K":
            switch n {
            case 0: erase(r, x..<width)
            case 1: erase(r, 0..<(x + 1))
            case 2: erase(r, 0..<width)
            default: break
            }
        case "L": if (page.top...page.bottom).contains(r) { scrollDown(count, from: r); page.at.column = 0 }
        case "M": if (page.top...page.bottom).contains(r) { scrollUp(count, from: r); page.at.column = 0 }
        case "P":
            let to = min(page.lines[r].cells.count, x + count)
            guard x < to else { return }
            split(r, x); split(r, to)
            page.lines[r].cells.removeSubrange(x..<to)
            page.lines[r].goesOn = false
        case "S": scrollUp(count)
        case "T": if values.count < 2 { scrollDown(count) }
        case "X": erase(r, x..<min(width, x + count))
        case "b": if let last { for _ in 0..<min(count, width) { write(last) } }
        case "h", "l": if values.contains(4) { inserts = final == "h" }
        case "r":
            let top = max(1, n) - 1, bottom = min(height, (values.dropFirst().first).flatMap { $0 == 0 ? nil : $0 } ?? height) - 1
            guard top < bottom else { return }
            page.top = top; page.bottom = bottom
            place(page.at.origin ? top : 0, 0)
        case "s": page.saved = page.at
        case "u": restore()
        default: break
        }
    }

    private mutating func set(_ mode: Int, _ on: Bool) {
        switch mode {
        case 1: applicationKeys = on
        case 6: page.at.origin = on; place(on ? page.top : 0, 0)
        case 7: wraps = on
        case 25: showsCursor = on
        case 47, 1047, 1049:
            if on && !alternate { primary = page; page = Page(height: height) }
            else if !on, let under = primary { primary = nil; page = under }
        case 1048: if on { page.saved = page.at } else { restore() }
        default: break
        }
    }

    private mutating func colour(_ said: Substring) {
        let fields = said.isEmpty ? ["0"] : said.split(separator: ";", omittingEmptySubsequences: false)
        func byte(_ v: Int?) -> UInt8 { UInt8(clamping: v ?? 0) }
        func mixed(_ v: [Int?]) -> Colour? {
            if v.first == 5, v.count > 1 { return .palette(byte(v[1])) }
            if v.first == 2, v.count > 3 { return .rgb(byte(v[v.count - 3]), byte(v[v.count - 2]), byte(v[v.count - 1])) }
            return nil
        }
        var ink = page.at.ink, i = 0
        while i < fields.count {
            // The parts of one colour, joined by colons (`38:2::255:0:0`) or as numbers of their own (`38;2;255;0;0`).
            let parts = fields[i].split(separator: ":", omittingEmptySubsequences: false).map { Int($0) }
            let n = parts[0] ?? 0
            switch n {
            case 0: ink = Ink()
            case 1: ink.intense = true
            case 2: ink.faint = true
            case 3: ink.italic = true
            case 4: ink.underline = parts.count < 2 || parts[1] != 0
            case 7: ink.reverse = true
            case 8: ink.hidden = true
            case 9: ink.struck = true
            case 21: ink.underline = true
            case 22: ink.intense = false; ink.faint = false
            case 23: ink.italic = false
            case 24: ink.underline = false
            case 27: ink.reverse = false
            case 28: ink.hidden = false
            case 29: ink.struck = false
            case 30...37, 90...97: ink.foreground = .palette(UInt8(n < 90 ? n - 30 : n - 82))
            case 40...47, 100...107: ink.background = .palette(UInt8(n < 100 ? n - 40 : n - 92))
            case 39: ink.foreground = nil
            case 49: ink.background = nil
            case 38, 48, 58:
                var found: Colour?
                if parts.count > 1 { found = mixed(Array(parts.dropFirst())) }
                else {
                    let rest = fields[(i + 1)...].map { Int($0) }, take = rest.first == 5 ? 2 : rest.first == 2 ? 4 : 0
                    found = mixed(Array(rest.prefix(take)))
                    i += min(take, rest.count)
                }
                if n == 38 { ink.foreground = found } else if n == 48 { ink.background = found }
            default: break
            }
            i += 1
        }
        page.at.ink = ink
    }

    // MARK: Letters

    /// How many columns a letter takes: none for a mark on the one before it, two for the wide ones.
    static func columns(_ s: Unicode.Scalar) -> Int {
        let v = s.value
        if v < 0x300 { return v == 0xad ? 0 : 1 }
        switch s.properties.generalCategory {
        case .nonspacingMark, .enclosingMark: return 0
        case .format: return v == 0x200d ? 0 : 1
        default: break
        }
        switch v {
        case 0x1100...0x115f, 0x231a...0x231b, 0x2329...0x232a, 0x23e9...0x23ec, 0x2e80...0x303e, 0x3041...0x33ff, 0x3400...0x4dbf, 0x4e00...0x9fff,
             0xa000...0xa4cf, 0xa960...0xa97c, 0xac00...0xd7a3, 0xf900...0xfaff, 0xfe30...0xfe6f, 0xff00...0xff60, 0xffe0...0xffe6,
             0x1f1e6...0x1f1ff, 0x1f300...0x1f64f, 0x1f680...0x1f6ff, 0x1f7e0...0x1f7eb, 0x1f900...0x1faff, 0x20000...0x3fffd: return 2
        default: return 1
        }
    }

    /// The lines and corners a program draws its boxes with (`ESC ( 0`).
    static func drawn(_ s: Unicode.Scalar) -> Unicode.Scalar {
        switch s {
        case "`": "◆"
        case "a": "▒"
        case "f": "°"
        case "g": "±"
        case "j": "┘"
        case "k": "┐"
        case "l": "┌"
        case "m": "└"
        case "n": "┼"
        case "o": "⎺"
        case "p": "⎻"
        case "q": "─"
        case "r": "⎼"
        case "s": "⎽"
        case "t": "├"
        case "u": "┤"
        case "v": "┴"
        case "w": "┬"
        case "x": "│"
        case "y": "≤"
        case "z": "≥"
        case "~": "·"
        default: s
        }
    }
}
