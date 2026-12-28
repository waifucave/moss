import SwiftMath
import SwiftUI
import UIKit

/// A formula in a reply, as it was written: `$…$`, `$$…$$`, `\(…\)` or `\[…\]`. Its characters stay in the text with this mark on
/// them, so whatever doesn't draw it shows it as typed, and copying gives what was written.
struct ReplyFormula: Hashable, Sendable {
    let source: String
    /// Which of the reply's formulas it is: two equal ones side by side stay two.
    let at: Int
    /// On a line of its own.
    var display: Bool { source.hasPrefix("$$") || source.hasPrefix("\\[") }
    var tex: String {
        let marks = display || source.hasPrefix("\\") ? 2 : 1
        return String(source.dropFirst(marks).dropLast(marks))
    }
}

enum ReplyFormulaKey: AttributedStringKey {
    typealias Value = ReplyFormula
    static let name = "moss.formula"
}

extension AttributedString {
    /// How much room a line has above the words' line for its tallest formula; 0 without one. SwiftUI keeps a picture's whole height there, also
    /// when it is lowered (`FormulaTests` measures it).
    func formulasRise(letters: CGFloat) -> CGFloat {
        runs[ReplyFormulaKey.self].compactMap { formula, _ in formula.flatMap { FormulaDrawing.of($0, letters: letters, dark: false) } }.map(\.image.size.height).max() ?? 0
    }
    var hasFormula: Bool { runs[ReplyFormulaKey.self].contains { $0.0 != nil } }
    /// The words as they are said: a formula by what it means, one that can't be drawn as it is typed.
    var spoken: String {
        runs[ReplyFormulaKey.self].map { formula, range in formula.flatMap(FormulaSpeech.said) ?? String(self[range].characters) }.joined()
    }
}

/// Where formulas are in a reply. The rules are the desktop's (`math.tsx`) and Android's (`Formulas`); bubble-cases.json (`formulas`) is
/// the table all three are read against. They are found before Markdown takes their backslashes, underscores and stars; code and web
/// addresses keep theirs.
enum Formulas {
    static let longest = 8192
    /// A character of its own stands for each while Markdown is read (a private plane nobody writes in).
    private static let first: UInt32 = 0xF0000, most = 60_000

    /// The formulas of one paragraph, in order.
    static func find(_ t: [Unicode.Scalar]) -> [Range<Int>] {
        var out: [Range<Int>] = [], i = 0
        // One that is never closed is looked for once.
        var open: Set<Unicode.Scalar> = []
        while i < t.count {
            switch t[i] {
            case "$":
                if let end = formula(t, i, &open) { out.append(i..<end); i = end } else { i += 1 }
            case "\\":
                if let end = formula(t, i, &open) { out.append(i..<end); i = end } else { i += 2 }
            case "`":
                let run = runOf("`", t, i)
                var j = i + run
                while j < t.count { let n = runOf("`", t, j); if n == run { break }; j += max(1, n) }
                i = j < t.count ? j + run : i + run
            case "]" where i + 1 < t.count && t[i + 1] == "(":
                var depth = 0, j = i + 1
                while j < t.count, !t[j].properties.isWhitespace {
                    if t[j] == "(" { depth += 1 } else if t[j] == ")" { depth -= 1; if depth == 0 { break } }
                    j += 1
                }
                i = j < t.count ? j : i + 2
            case "h", "H":
                i = address(t, i) ?? i + 1
            default: i += 1
            }
        }
        return out
    }

    private static func runOf(_ c: Unicode.Scalar, _ t: [Unicode.Scalar], _ from: Int) -> Int {
        var n = 0
        while from + n < t.count, t[from + n] == c { n += 1 }
        return n
    }
    /// The end of the web address that begins here.
    private static func address(_ t: [Unicode.Scalar], _ i: Int) -> Int? {
        for scheme in ["https://", "http://"] where i + scheme.unicodeScalars.count <= t.count {
            guard zip(scheme.unicodeScalars, t[i...]).allSatisfy({ $0 == $1 || $0.properties.uppercaseMapping == String($1) }) else { continue }
            var j = i + scheme.unicodeScalars.count
            while j < t.count, !t[j].properties.isWhitespace, t[j] != "<", t[j] != ">" { j += 1 }
            return j
        }
        return nil
    }

    /// The end of the formula that begins at `start`.
    private static func formula(_ t: [Unicode.Scalar], _ start: Int, _ open: inout Set<Unicode.Scalar>) -> Int? {
        guard start + 1 < t.count else { return nil }
        let slash = t[start] == "\\", next = t[start + 1]
        if slash ? next != "(" && next != "[" : isSpace(next) { return nil }
        if slash, open.contains(next) { return nil }
        let display = slash ? next == "[" : next == "$"
        var j = start + (slash || display ? 2 : 1), length = 0, last: Unicode.Scalar?
        while true {
            guard j < t.count else { if slash { open.insert(next) }; return nil }
            let c = t[j]
            if length > longest || (!display && c == "\n") { return nil }
            if !slash, c == "$" {
                if display { guard j + 1 < t.count, t[j + 1] == "$" else { return nil }; j += 1 }
                j += 1
                break
            }
            if c == "\\" {
                guard j + 1 < t.count, display || t[j + 1] != "\n" else { return nil }
                let escaped = t[j + 1]
                j += 2
                if slash, escaped == (display ? "]" : ")") { break }
                length += 2; last = escaped
            } else { length += 1; last = c; j += 1 }
        }
        // Money: "$5 and $10".
        if length == 0 { return nil }
        if !slash, !display, last.map(isSpace) == true || j < t.count && ("0"..."9").contains(t[j]) { return nil }
        return j
    }
    private static func isSpace(_ c: Unicode.Scalar) -> Bool { c == " " || c == "\t" || c == "\n" }

    // MARK: A whole reply

    /// The reply with a character of its own for each formula, and the formulas; nil when there are none. A formula stays inside its
    /// paragraph, its table cell, its list item and its quote, as Markdown reads them.
    static func held(_ source: String) throws -> (text: String, formulas: [String])? {
        enum Failure: Error { case invalidRange }
        guard source.contains("$") || source.contains("\\(") || source.contains("\\["),
              !source.unicodeScalars.contains(where: { $0.value >= first }) else { return nil }
        var out: [String] = [], formulas: [String] = []
        var invalid = false
        /// Lines read together, each with the quote marks and room before it.
        var lines: [(lead: Substring, words: Substring)] = [], listed = false, quotes = 0
        var fence: (mark: Character, count: Int, quotes: Int)?

        func cut(_ words: String) -> String {
            let t = Array(words.unicodeScalars)
            var made = String.UnicodeScalarView(), at = 0
            for range in find(t) where formulas.count < most {
                guard at <= range.lowerBound, range.upperBound <= t.count,
                      let mark = Unicode.Scalar(first + UInt32(formulas.count)) else { invalid = true; return words }
                made.append(contentsOf: t[at..<range.lowerBound])
                made.append(mark)
                var own = String.UnicodeScalarView(); own.append(contentsOf: t[range]); formulas.append(String(own))
                at = range.upperBound
            }
            made.append(contentsOf: t[at...])
            return String(made)
        }
        func flush() {
            guard !lines.isEmpty else { return }
            let before = formulas.count
            let made = cut(lines.map { String($0.words) }.joined(separator: "\n")).split(separator: "\n", omittingEmptySubsequences: false)
            // The lines a formula took with it are gone, and what stood before them.
            var from = 0, n = before
            defer { lines = [] }
            for line in made {
                guard lines.indices.contains(from) else { invalid = true; return }
                out.append(String(lines[from].lead) + line)
                from += 1
                for c in line.unicodeScalars where c.value >= first {
                    guard formulas.indices.contains(n), Int(c.value - first) == n else { invalid = true; return }
                    from += formulas[n].count { $0 == "\n" }
                    n += 1
                }
            }
            if from != lines.count || n != formulas.count { invalid = true }
        }
        for line in source.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false) {
            let lead = line.prefix { $0 == " " || $0 == "\t" || $0 == ">" }, words = line[lead.endIndex...]
            let deep = lead.count { $0 == ">" }
            if let open = fence, deep >= open.quotes {
                out.append(String(line))
                let end = words.prefix { $0 == open.mark }
                if end.count >= open.count, words[end.endIndex...].allSatisfy(\.isWhitespace) { fence = nil }
                continue
            }
            fence = nil
            let item = words.prefixMatch(of: #/(?:[-*+]|(\d{1,9})[.)])[ \t]+/#)
            var inside = words
            while let marker = inside.prefixMatch(of: #/(?:[-*+]|\d{1,9}[.)])[ \t]+/#) { inside = inside[marker.range.upperBound...] }
            if let mark = inside.first, mark == "`" || mark == "~" {
                let run = inside.prefix { $0 == mark }
                if run.count >= 3, mark == "~" || !inside[run.endIndex...].contains("`") {
                    flush(); out.append(String(line)); fence = (mark, run.count, deep)
                    continue
                }
            }
            if words.allSatisfy(\.isWhitespace) { flush(); out.append(String(line)); continue }
            if deep != quotes { flush() }
            quotes = deep
            if words.hasPrefix("|") {
                flush()
                out.append(String(lead) + cells(words).map(cut).joined(separator: "|"))
            } else if words.prefixMatch(of: #/#{1,6}(?:[ \t]|$)/#) != nil || words.wholeMatch(of: #/(?:=+|-+|(?:[-*_][ \t]*){3,})[ \t]*/#) != nil {
                flush()
                out.append(String(lead) + cut(String(words)))
            } else {
                // A list inside a paragraph begins at 1.
                if let item, lines.isEmpty || listed || item.output.1 == nil || item.output.1 == "1" { flush(); listed = true } else if lines.isEmpty { listed = false }
                lines.append((lead, words))
            }
        }
        flush()
        if invalid { throw Failure.invalidRange }
        return formulas.isEmpty ? nil : (out.joined(separator: "\n"), formulas)
    }

    /// A table's line at its bars.
    private static func cells(_ line: Substring) -> [String] {
        var out = [""], escaped = false
        for c in line {
            if c == "|", !escaped { out.append("") } else { out[out.count - 1].append(c) }
            escaped = c == "\\" && !escaped
        }
        return out
    }

    /// The formulas where their characters stand: marked, or plain where code or a link holds them.
    static func back(_ words: AttributedString, _ formulas: [String], code: Bool = false) -> AttributedString {
        guard words.unicodeScalars.contains(where: { $0.value >= first }) else { return words }
        var out = AttributedString()
        for run in words.runs {
            let plain = code || run.link != nil || run.inlinePresentationIntent?.contains(.code) == true
            var text = ""
            func add() { if !text.isEmpty { out.append(AttributedString(text, attributes: run.attributes)); text = "" } }
            for c in words[run.range].unicodeScalars {
                guard c.value >= first, Int(c.value - first) < formulas.count else { text.unicodeScalars.append(c); continue }
                let n = Int(c.value - first)
                if plain { text += formulas[n]; continue }
                add()
                // In TeX a new line is a space.
                var one = AttributedString(formulas[n].replacingOccurrences(of: "\n", with: " "), attributes: run.attributes)
                one[ReplyFormulaKey.self] = ReplyFormula(source: formulas[n], at: n)
                out.append(one)
            }
            add()
        }
        return out
    }
}

extension Formulas {
    /// A formula in the pieces that may each begin a new line: cut before every "=" that stands in no bracket, fraction or table of its own and
    /// that goes on from what is before it. The rules are Android's too (bubble-cases.json, `breaks`).
    static func pieces(_ tex: String) -> [String] {
        let marks = tex.matches(of: #/\\[A-Za-z]+|\\.|[^\\]/#.dotMatchesNewlines()).map { String($0.output) }
        var out: [String] = [], piece: [String] = [], depth = 0
        /// The mark before, and whether another statement has begun since the last sign: its own sign belongs to it.
        var last = "", another = false
        func said() -> String { piece.joined().trimmingCharacters(in: .whitespacesAndNewlines) }
        for (i, mark) in marks.enumerated() {
            if last != "\\left", last != "\\right" {
                switch mark {
                case "{", "(", "[", "\\{", "\\lbrace", "\\left", "\\begin": depth += 1
                case "}", ")", "]", "\\}", "\\rbrace", "\\right", "\\end": depth = max(0, depth - 1)
                case _ where depth > 0: break
                // Rows of its own, and what holds for all that comes after it.
                case "&", "\\\\", "\\color", "\\displaystyle", "\\textstyle", "\\scriptstyle", "\\scriptscriptstyle", "\\over", "\\atop", "\\choose", "\\tag",
                     "\\rm", "\\bf", "\\it", "\\sf", "\\tt", "\\cal", "\\tiny", "\\small", "\\normalsize", "\\large", "\\Large", "\\LARGE", "\\huge", "\\Huge": return [tex]
                case ",": another = another || !(isFigure(last) && i + 1 < marks.count && isFigure(marks[i + 1]))
                case ";", "\\quad", "\\qquad", "\\implies", "\\iff", "\\Rightarrow", "\\Leftrightarrow": another = true
                case "\\text": another = another || marks[(i + 1)...].prefix(2) == ["{", " "]
                case "=":
                    if !another, last != "^", last != "_", last != "\\not" {
                        var sign: [String] = []
                        while let c = piece.last, [":", "<", ">", "="].contains(c) { sign.insert(c, at: 0); piece.removeLast() }
                        if !said().isEmpty { out.append(said()); piece = [] }
                        piece += sign
                    }
                    another = false
                default: break
                }
            }
            piece.append(mark)
            if !mark.allSatisfy(\.isWhitespace) { last = mark }
        }
        out.append(said())
        return out.count < 2 || out.count > 12 ? [tex] : out
    }
    private static func isFigure(_ mark: String) -> Bool { mark.count == 1 && ("0"..."9").contains(mark) }
}

/// The measures of a formula's pieces, and how they stand when it takes more than one line.
struct FormulaLines: Equatable, Sendable {
    /// How wide each piece is, and what is between two of them on one line.
    let widths: [CGFloat], space: CGFloat
    /// The size of the words around it.
    let letters: CGFloat
    /// The narrowest room its pieces fit in.
    var narrowest: CGFloat { widths.max() ?? 0 }

    /// Which pieces each line has and how far in the later lines begin, under the first sign where there is room for that; nil when a piece is wider
    /// than the room.
    func lines(in room: CGFloat) -> (lines: [Range<Int>], indent: CGFloat)? {
        guard let first = widths.first else { return nil }
        indents: for indent in [first + space, letters, 0] {
            var lines: [Range<Int>] = [], from = 0, end: CGFloat = 0
            for i in widths.indices {
                if i > from, end + space + widths[i] <= room + 0.5 { end += space + widths[i]; continue }
                if i > from { lines.append(from..<i); from = i }
                end = (lines.isEmpty ? 0 : indent) + widths[i]
                if end > room + 0.5 { continue indents }
            }
            lines.append(from..<widths.count)
            return (lines, indent)
        }
        return nil
    }
}

/// A formula drawn: a picture in the words' own colour, and how far it goes below their line.
final class FormulaDrawing {
    let image: UIImage
    let below: CGFloat
    private init(_ image: UIImage, _ below: CGFloat) { self.image = image; self.below = below }

    private final class Kept { let drawing: FormulaDrawing?; init(_ d: FormulaDrawing?) { drawing = d } }
    nonisolated(unsafe) private static let kept: NSCache<NSString, Kept> = { let c = NSCache<NSString, Kept>(); c.countLimit = 256; return c }()

    /// Nil when it can't be drawn: it is shown as typed. `letters`: the size of the words around it.
    static func of(_ formula: ReplyFormula, letters: CGFloat, dark: Bool) -> FormulaDrawing? {
        let tex = formula.tex
        // One with colours of its own wears them, the rest of it black or white; any other takes the words' colour as it is drawn.
        let coloured = tex.contains("color") || tex.contains("\\bbox")
        let key = "\(formula.display) \(letters) \(coloured ? dark ? "dark" : "light" : "") \(tex)" as NSString
        if let hit = kept.object(forKey: key) { return hit.drawing }
        let made = drawn(tex, formula.display, letters, coloured ? dark ? .white : .black : nil)
        kept.setObject(Kept(made), forKey: key)
        return made
    }

    private static func drawn(_ tex: String, _ display: Bool, _ letters: CGFloat, _ ink: UIColor?) -> FormulaDrawing? {
        guard Self.drawable(tex) else { return nil }
        // The maths letters are smaller than the phone's at the same size.
        let size = letters * 1.12, edge: CGFloat = 1
        var image = MathImage(latex: tex, fontSize: size, textColor: ink ?? .black, labelMode: display ? .display : .text, textAlignment: .left)
        image.contentInsets = UIEdgeInsets(top: edge, left: edge, bottom: edge, right: edge)
        let (error, picture, layout) = image.asImage()
        guard error == nil, let picture, let layout, picture.size.width > 2 * edge + 0.5,
              max(picture.size.width, picture.size.height) * picture.scale < 16_000 else { return nil }
        // Where `MathImage` puts the line, from the picture's foot.
        let high = max(layout.ascent + layout.descent, size / 2)
        let below = (picture.size.height - 2 * edge - high) / 2 + layout.descent + edge
        return FormulaDrawing(picture.withRenderingMode(ink == nil ? .alwaysTemplate : .alwaysOriginal), below)
    }

    /// One nested past what anyone writes, or that asks for a size of pages, stays as typed.
    static func drawable(_ tex: String) -> Bool {
        if tex.allSatisfy(\.isWhitespace) { return false }
        if tex.contains(#/\d{3,}(?:\.\d*)?\s*(?:em|ex|pt|mu|cm|mm|in|bp|pc)|\d{2,}(?:\.\d*)?\s*(?:cm|in|pc)/#) { return false }
        var depth = 0
        for part in tex.matches(of: #/\\(?:left|begin|right|end)\b|\\.|[{}]/#) {
            switch part.output {
            case "{", "\\left", "\\begin": depth += 1; if depth > 40 { return false }
            case "}", "\\right", "\\end": depth -= 1
            default: break
            }
        }
        // Commands that each take the next as what they are about.
        return !tex.contains(#/(?:\\[A-Za-z]+\s*){60}/#)
    }
}

/// What a formula says when it is read out: the words Android says (`AccessibilityVisitor`), from the parsed formula.
enum FormulaSpeech {
    static func said(_ formula: ReplyFormula) -> String? {
        guard FormulaDrawing.drawable(formula.tex) else { return nil }
        var error: NSError?
        guard let list = MTMathListBuilder.build(fromString: formula.tex, error: &error), error == nil else { return nil }
        let words = said(list)
        return words.isEmpty ? nil : words
    }

    private static let names: [String: String] = [
        "-": "minus", "\u{2212}": "minus", "\u{00B1}": "plus or minus", "\u{2213}": "minus or plus", "\u{00D7}": "times", "\u{22C5}": "times", "\u{00B7}": "times", "\u{2217}": "times",
        "\u{00F7}": "divided by", "/": "over", "=": "equals", "+": "plus", "<": "is less than", ">": "is greater than", "\u{2264}": "is less than or equal to", "\u{2265}": "is greater than or equal to",
        "\u{2260}": "is not equal to", "\u{2248}": "is approximately", "\u{2208}": "in", "\u{2192}": "to", "\u{221E}": "infinity", "\u{2211}": "sum", "\u{220F}": "product",
        "\u{222B}": "integral", "\u{2202}": "partial", "\u{2207}": "nabla", "\u{2032}": "prime", "\u{2026}": "and so on", "\u{22EF}": "and so on",
    ]

    private static func said(_ list: MTMathList?) -> String {
        var out = "", joins = false
        for atom in list?.atoms ?? [] {
            let words = said(atom)
            if words.allSatisfy(\.isWhitespace) { joins = false; continue }
            // The figures of a number and the letters of a word belong together.
            let part = atom.type == .number || upright(atom)
            if !out.isEmpty, !(joins && part) { out += " " }
            out += words
            joins = part && atom.subScript == nil && atom.superScript == nil
        }
        return out
    }

    private static func said(_ atom: MTMathAtom) -> String {
        var words = switch atom {
        case let a as MTFraction where !a.hasRule: "\(said(a.numerator)) choose \(said(a.denominator))"
        case let a as MTFraction: "fraction: \(said(a.numerator)) over \(said(a.denominator))"
        case let a as MTRadical: a.degree.map { "\(said($0))-th root of \(said(a.radicand))" } ?? "square root of \(said(a.radicand))"
        case let a as MTInner: [bound(a.leftBoundary), said(a.innerList), bound(a.rightBoundary)].filter { !$0.isEmpty }.joined(separator: " ")
        case let a as MTAccent: [said(a.innerList), MTMathAtomFactory.accentName(a) ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
        case let a as MTOverLine: said(a.innerList)
        case let a as MTUnderLine: said(a.innerList)
        case let a as MTMathColor: said(a.innerList)
        case let a as MTMathTextColor: said(a.innerList)
        case let a as MTMathColorbox: said(a.innerList)
        case let a as MTBoxed: said(a.innerList)
        case let a as MTEnclose: said(a.innerList)
        case let a as MTRaiseBox: said(a.innerList)
        case let a as MTMathTable:
            a.environment.contains("matrix") || a.environment == "cases" || a.environment == "array"
                ? a.cells.enumerated().map { n, row in "row \(n + 1): " + row.map { said($0) }.filter { !$0.isEmpty }.joined(separator: ", ") }.joined(separator: "; ")
                : a.cells.map { row in row.map { said($0) }.filter { !$0.isEmpty }.joined(separator: " ") }.joined(separator: "; ")
        case is MTMathSpace, is MTMathStyle, is MTMathSize, is MTRule: ""
        default: names[atom.nucleus] ?? atom.nucleus
        }
        let low = said(atom.subScript), high = said(atom.superScript)
        if atom.type == .largeOperator {
            if !low.isEmpty { words += " from \(low)" }
            if !high.isEmpty { words += " to \(high)" }
            return words
        }
        if !low.isEmpty { words += " sub \(low)" }
        switch high {
        case "": break
        case "2": words += " squared"
        case "3": words += " cubed"
        case let high where high.split(separator: " ").allSatisfy({ $0 == "prime" }): words += " \(high)"
        default: words += " to the power of \(high)"
        }
        return words
    }
    /// A letter of a word (`\text`, `\mathrm`), not a quantity of its own.
    private static func upright(_ atom: MTMathAtom) -> Bool {
        guard atom.type == .variable, let c = atom.nucleus.unicodeScalars.first, c.isASCII else { return false }
        return MTMathListBuilder.mathListToString(MTMathList(atom: atom)).hasPrefix("\\")
    }
    private static func bound(_ atom: MTMathAtom?) -> String { atom.map { $0.nucleus == "." ? "" : $0.nucleus } ?? "" }
}

extension Text {
    /// Words with their formulas drawn among them, each on the words' own line; one that can't be drawn is as typed.
    static func formulas(_ words: AttributedString, letters: CGFloat, dark: Bool, _ plain: (AttributedString) -> Text) -> Text {
        var all = Text(verbatim: "")
        for (formula, range) in words.runs[ReplyFormulaKey.self] {
            if let formula, let drawing = FormulaDrawing.of(formula, letters: letters, dark: dark) {
                all = Text("\(all)\(Text(Image(uiImage: drawing.image)).baselineOffset(-drawing.below))")
            } else { all = Text("\(all)\(plain(AttributedString(words[range])))") }
        }
        return all
    }
}

/// Words that hold formulas. One on a line of its own, and one wider than the line, stands by itself: when it is wider than its
/// room it goes on in the next line before an equals sign, or else moves sideways; the others flow with the words.
struct FormulaWords: View {
    let words: AttributedString
    let letters: UIFont.TextStyle
    /// The room a line has, and whether a formula by itself stands in the middle of it.
    var room: CGFloat = 320
    var centred = false
    let plain: (AttributedString) -> Text
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.colorScheme) private var scheme

    private enum Part { case line(AttributedString), alone(ReplyFormula, FormulaDrawing) }

    static func points(_ letters: UIFont.TextStyle, _ size: DynamicTypeSize) -> CGFloat {
        UIFont.preferredFont(forTextStyle: letters, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))).pointSize
    }

    private func parts(_ points: CGFloat) -> [Part] {
        var out: [Part] = [], line = AttributedString()
        func flush() {
            while let c = line.characters.first, c.isWhitespace { line.characters.removeFirst() }
            while let c = line.characters.last, c.isWhitespace { line.characters.removeLast() }
            if !line.characters.isEmpty { out.append(.line(line)) }
            line = AttributedString()
        }
        for (formula, range) in words.runs[ReplyFormulaKey.self] {
            if let formula, let drawing = FormulaDrawing.of(formula, letters: points, dark: scheme == .dark), formula.display || drawing.image.size.width > room {
                flush(); out.append(.alone(formula, drawing))
            } else { line.append(AttributedString(words[range])) }
        }
        flush()
        return out
    }

    var body: some View {
        let points = Self.points(letters, size), parts = parts(points)
        if parts.count == 1, case .line(let line) = parts[0] { text(line, points) } else {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(parts.indices, id: \.self) { i in
                    switch parts[i] {
                    case .line(let line): text(line, points)
                    case .alone(let formula, let drawing): alone(formula, drawing)
                    }
                }
            }
        }
    }

    private func text(_ line: AttributedString, _ points: CGFloat) -> some View {
        Text.formulas(line, letters: points, dark: scheme == .dark, plain).accessibilityLabel(line.spoken)
    }

    private func alone(_ formula: ReplyFormula, _ drawing: FormulaDrawing) -> some View {
        let picture = Image(uiImage: drawing.image)
        let points = Self.points(letters, size)
        let broken = BrokenFormula(formula, drawing, letters: points, dark: scheme == .dark)
        let whole = drawing.image.size, below = drawing.below, lines = broken?.lines
        return ViewThatFits(in: .horizontal) {
            picture
            if let broken { broken }
            WideFormula(picture: picture, fade: max(BotTable.fade, points))
        }
        .alignmentGuide(.firstTextBaseline) { lines?.rise($0.width, whole: whole.width) ?? whole.height - below }
        .frame(maxWidth: centred ? .infinity : nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(FormulaSpeech.said(formula) ?? formula.source)
        .accessibilityAddTraits(.isStaticText)
        .accessibilityIdentifier("reply-formula")
    }
}

/// A formula wider than its room that goes on in the next line, before an equals sign.
private struct BrokenFormula: View {
    struct Lines: Layout {
        /// The pieces' measures without the room their pictures keep around them (`edge`).
        let measures: FormulaLines
        let sizes: [CGSize], belows: [CGFloat]
        static let edge: CGFloat = 1
        private var between: CGFloat { measures.letters * 0.35 }

        private func stand(in room: CGFloat?) -> (lines: [Range<Int>], indent: CGFloat) {
            // Asked for its own width (`ViewThatFits`), it is as narrow as it can be.
            measures.lines(in: max((room ?? 0) - 2 * Self.edge, measures.narrowest)) ?? (lines: [0..<sizes.count], indent: 0)
        }
        private func rise(_ line: Range<Int>) -> CGFloat { line.map { sizes[$0].height - belows[$0] }.max() ?? 0 }
        private func fall(_ line: Range<Int>) -> CGFloat { line.map { belows[$0] }.max() ?? 0 }
        private func width(_ line: Range<Int>) -> CGFloat { line.reduce(CGFloat(line.count - 1) * measures.space) { $0 + measures.widths[$1] } }

        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            let (lines, indent) = stand(in: proposal.width)
            let wide = lines.enumerated().map { n, line in (n == 0 ? 0 : indent) + width(line) }.max() ?? 0
            return CGSize(width: wide + 2 * Self.edge, height: lines.reduce(CGFloat(lines.count - 1) * between) { $0 + rise($1) + fall($1) })
        }
        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            var y = bounds.minY
            let (lines, indent) = stand(in: bounds.width)
            for (n, line) in lines.enumerated() {
                var x = bounds.minX + (n == 0 ? 0 : indent)
                let foot = y + rise(line)
                for i in line {
                    subviews[i].place(at: CGPoint(x: x, y: foot + belows[i] - sizes[i].height), proposal: .unspecified)
                    x += measures.widths[i] + measures.space
                }
                y = foot + fall(line) + between
            }
        }
        /// Where the first line stands, when that is what is drawn at this width.
        func rise(_ width: CGFloat, whole: CGFloat) -> CGFloat? {
            width + 0.5 >= whole || width + 0.5 < measures.narrowest + 2 * Self.edge ? nil : stand(in: width).lines.first.map { rise($0) }
        }
    }
    let lines: Lines
    private let pictures: [Image]

    /// Nil when it can't go on in another line.
    init?(_ formula: ReplyFormula, _ drawing: FormulaDrawing, letters: CGFloat, dark: Bool) {
        // One this small fits everywhere.
        guard drawing.image.size.width > 120 else { return nil }
        let pieces = Formulas.pieces(formula.tex), marks = formula.display || formula.source.hasPrefix("\\") ? 2 : 1
        let drawings = pieces.count < 2 ? [] : pieces.compactMap {
            FormulaDrawing.of(ReplyFormula(source: formula.source.prefix(marks) + $0 + formula.source.suffix(marks), at: formula.at), letters: letters, dark: dark)
        }
        guard drawings.count == pieces.count else { return nil }
        let widths = drawings.map { $0.image.size.width - 2 * Lines.edge }
        lines = Lines(measures: FormulaLines(widths: widths, space: max(0, drawing.image.size.width - 2 * Lines.edge - widths.reduce(0, +)) / CGFloat(widths.count - 1), letters: letters),
                      sizes: drawings.map(\.image.size), belows: drawings.map(\.below))
        pictures = drawings.map { Image(uiImage: $0.image) }
    }

    var body: some View {
        lines { ForEach(pictures.indices, id: \.self) { pictures[$0] } }
    }
}

/// A formula wider than its room: it moves sideways, and fades at each edge where there is more of it, as a wide table does.
private struct WideFormula: View {
    let picture: Image
    /// As wide as the letters are large: it falls on a sign, not only on what is between two. (A table's shade would stand in the middle of a bubble.)
    let fade: CGFloat
    @State private var moved = false
    @State private var ended = false

    #if DEBUG
    /// A picture's formula shows its middle.
    private static let movedFirst = ProcessInfo.processInfo.arguments.contains { $0.contains("-formulas-") && $0.hasSuffix("-moved") }
    #else
    private static let movedFirst = false
    #endif

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) { picture }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .defaultScrollAnchor(Self.movedFirst ? .center : .leading)
            .onScrollGeometryChange(for: [Bool].self) { [$0.contentOffset.x > 1, $0.contentOffset.x + $0.containerSize.width >= $0.contentSize.width - 1] } action: { _, now in
                moved = now[0]; ended = now[1]
            }
            .mask {
                HStack(spacing: 0) {
                    LinearGradient(colors: [.black.opacity(moved ? 0 : 1), .black], startPoint: .leading, endPoint: .trailing).frame(width: fade)
                    Rectangle()
                    LinearGradient(colors: [.black, .black.opacity(ended ? 1 : 0)], startPoint: .leading, endPoint: .trailing).frame(width: fade)
                }
            }
    }
}
