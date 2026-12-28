import SwiftUI
import UIKit

/// Only the Code root supplies this value. Both apps share the Markdown renderer.
struct CodeAppearance: Equatable {
    let theme: String
    let name: String?
    init(entries: [SettingsEntry]) {
        func text(_ id: String) -> String? {
            guard let field = entries.first(where: { $0.id == id && $0.shown(in: .code) }),
                  case .text(let value) = field.value else { return nil }
            return value
        }
        theme = text("ui.codeTheme") ?? "theme"
        let candidate = text("ui.codeFont") ?? ""
        name = !candidate.isEmpty && candidate.count <= 60 ? UIFont(name: candidate, size: 13)?.fontName : nil
    }

    func font(_ style: Font.TextStyle) -> Font {
        guard let name else { return .system(style, design: .monospaced) }
        return .custom(name, size: style == .callout ? 16 : 13, relativeTo: style)
    }
}

extension EnvironmentValues {
    @Entry var codeAppearance: CodeAppearance? = nil
}

/// Colours for a block of code in a bot's answer: words, strings, numbers, calls, types and comments, told apart by one pass of one
/// expression per family of languages. The rules, the words and the colours are the desktop's (`highlight.tsx`), and Android's
/// (`CodeColours.kt`) are the same; bubble-cases.json (`code`) is the table they are read against. An unknown language, or a very long
/// block, stays plain. The code itself is never changed.
enum CodeColours {
    enum Kind: String, CaseIterable { case comment, string, number, keyword, call, type }

    /// Past this many characters a block stays plain: a pasted log costs nothing.
    static let most = 20_000

    private static let cLike = "as async await break case catch class const continue default delete do else enum export extends false final finally for from function get if implements import in instanceof interface let new null of override package private protected public readonly return set static struct super switch this throw throws true try type typeof undefined using var void while with yield"
    private static let keywords: [String: String] = [
        "js": cLike,
        "swift": cLike + " actor associatedtype defer didSet extension fileprivate func guard init inout internal is lazy nil nonisolated open protocol repeat rethrows self some subscript throws typealias unowned weak where willSet",
        "rust": "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while",
        "go": "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var",
        "c": cLike + " auto bool char double extern float goto inline int long namespace nullptr operator register short signed sizeof template typedef union unsigned virtual volatile",
        "kotlin": cLike + " companion data fun is object sealed suspend val when",
        "python": "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield",
        "ruby": "and begin break case class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield",
        "shell": "case do done elif else esac export fi for function if in local return select then until while",
        "sql": "ADD ALTER AND AS ASC BY CASE CREATE DELETE DESC DISTINCT DROP ELSE END EXISTS FROM GROUP HAVING IN INDEX INNER INSERT INTO IS JOIN KEY LEFT LIKE LIMIT NOT NULL ON OR ORDER OUTER PRIMARY RIGHT SELECT SET TABLE THEN UNION UPDATE VALUES WHEN WHERE WITH",
        "data": "true false null yes no",
    ]
    /// A language's family, and its name as it is written over the block.
    private static let languages: [String: (family: String?, name: String)] = {
        var out: [String: (family: String?, name: String)] = [:]
        func add(_ tags: String, _ family: String?, _ name: String) { for tag in tags.split(separator: " ") { out[String(tag)] = (family, name) } }
        add("javascript js jsx mjs", "js", "JavaScript"); add("ts tsx typescript", "js", "TypeScript"); add("java", "js", "Java"); add("php", "js", "PHP"); add("dart", "js", "Dart")
        add("css", "js", "CSS"); add("scss", "js", "SCSS"); add("swift", "swift", "Swift"); add("rust rs", "rust", "Rust"); add("go golang", "go", "Go"); add("c h", "c", "C")
        add("cpp c++ cc", "c", "C++"); add("cs csharp", "c", "C#"); add("objc", "c", "Objective-C"); add("kotlin kt", "kotlin", "Kotlin"); add("python py", "python", "Python")
        add("ruby rb", "ruby", "Ruby"); add("bash sh shell zsh fish", "shell", "Shell"); add("powershell pwsh ps1", "shell", "PowerShell"); add("sql", "sql", "SQL"); add("json jsonc", "data", "JSON"); add("yaml yml", "data", "YAML")
        add("toml", "data", "TOML"); add("html", nil, "HTML"); add("xml", nil, "XML"); add("markdown md", nil, "Markdown"); add("diff", nil, "Diff"); add("text txt plain plaintext", nil, "Text")
        return out
    }()

    /// The language as a person writes it; one that isn't known as the bot wrote it, and none is just code.
    static func name(_ language: String?) -> String {
        guard let language, !language.isEmpty else { return "Code" }
        return languages[language.lowercased()]?.name ?? language
    }

    private static func expression(_ family: String) -> NSRegularExpression? {
        let comment = family == "sql" ? #"--[^\n]*"# : ["python", "ruby", "shell", "data"].contains(family) ? #"(?<![^\s])#[^\n]*"# : #"//[^\n]*|/\*[\s\S]*?\*/"#
        guard let words = keywords[family]?.replacingOccurrences(of: " ", with: "|") else { return nil }
        // In the order of `kinds`; a command's own word is the first of a line, or comes after what starts another command.
        var source = ["(\(comment))", #"("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)"#]
        if family == "shell" { source.append(#"(\$\{[^}\n]*\}|\$\w+)"#) }
        source.append(#"(\b(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b)"#)
        source.append(#"((?<![\w$.\-])(?:"# + words + #")(?![\w$\-]))"#)
        if family == "shell" {
            source.append(#"((?<=^[ \t]{0,60}|[;|\&(][ \t]{0,9}|\b(?:do|then|else)[ \t]{1,9})[A-Za-z_./~][\w./~+\-]*(?![\w=]))"#)
        } else {
            source.append(#"((?<![\w$])[A-Z][A-Za-z\d]*[a-z][A-Za-z\d]*(?![\w$]))"#)
            source.append(#"((?<![\w$])[a-z_$][\w$]*(?=\())"#)
        }
        return try? NSRegularExpression(pattern: source.joined(separator: "|"), options: family == "sql" ? [.caseInsensitive, .anchorsMatchLines] : [.anchorsMatchLines])
    }
    private static func kinds(_ family: String) -> [Kind] { family == "shell" ? [.comment, .string, .type, .number, .keyword, .call] : [.comment, .string, .number, .keyword, .type, .call] }
    private static let expressions: [String: NSRegularExpression] = Dictionary(uniqueKeysWithValues: keywords.keys.compactMap { f in expression(f).map { (f, $0) } })

    /// What in the code is what, in its order; nil when the language isn't one of ours.
    static func pieces(_ code: String, _ language: String?) -> [(kind: Kind, range: NSRange)]? {
        guard let family = language.flatMap({ languages[$0.lowercased()]?.family }), code.utf16.count <= most, let expression = expressions[family] else { return nil }
        let kinds = kinds(family), whole = code as NSString
        return expression.matches(in: code, range: NSRange(location: 0, length: whole.length)).compactMap { m in
            guard m.range.length > 0, let i = kinds.indices.first(where: { $0 + 1 < m.numberOfRanges && m.range(at: $0 + 1).location != NSNotFound }) else { return nil }
            // What a value is called is set apart from the value.
            if family == "data", kinds[i] == .string {
                var at = NSMaxRange(m.range)
                while at < whole.length, whole.character(at: at) == 32 { at += 1 }
                if at < whole.length, whole.character(at: at) == 58 { return (.type, m.range) }
            }
            return (kinds[i], m.range)
        }
    }

    static func colour(_ kind: Kind, theme: String = "theme") -> UIColor {
        func both(_ light: UInt32, _ dark: UInt32) -> UIColor {
            func c(_ v: UInt32) -> UIColor { UIColor(red: CGFloat(v >> 16 & 255) / 255, green: CGFloat(v >> 8 & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1) }
            return UIColor { $0.userInterfaceStyle == .dark ? c(dark) : c(light) }
        }
        // The paired light and dark values in packages/protocol/src/code-look.ts.
        switch (theme, kind) {
        case ("warm", .keyword): return both(0xA03A2E, 0xF0957F)
        case ("warm", .string): return both(0x6E5B00, 0xE2C46B)
        case ("warm", .number): return both(0x8A3F74, 0xE0A0CC)
        case ("warm", .call): return both(0x8A4B12, 0xF0B06E)
        case ("warm", .type): return both(0x5B6416, 0xC3CC7A)
        case ("cool", .keyword): return both(0x3A55B8, 0x93AEFF)
        case ("cool", .string): return both(0x0A6A5C, 0x7FD6C4)
        case ("cool", .number): return both(0x7044A8, 0xC6A6F5)
        case ("cool", .call): return both(0x1F6391, 0x86C8F2)
        case ("cool", .type): return both(0x4A5A86, 0xB0BEE6)
        case ("strong", .keyword): return both(0xB0007A, 0xFF7AC6)
        case ("strong", .string): return both(0x0A6B1F, 0x7EE787)
        case ("strong", .number): return both(0x0550C8, 0x79C0FF)
        case ("strong", .call): return both(0x6A32C9, 0xD2A8FF)
        case ("strong", .type): return both(0x9A4600, 0xFFB870)
        default: break
        }
        switch kind {
        case .keyword: return both(0x7D3F98, 0xB68ACD)
        case .string: return both(0x376A14, 0xA9EA7B)
        case .number: return both(0x0B6B6B, 0x84D0D0)
        case .call: return both(0x1D5F9E, 0x7CBCF8)
        case .type: return both(0x8A5220, 0xDBB28B)
        case .comment: return UIColor(Theme.subtle)
        }
    }

    private final class Drawn { let text: AttributedString; init(_ t: AttributedString) { text = t } }
    nonisolated(unsafe) private static let kept: NSCache<NSString, Drawn> = { let c = NSCache<NSString, Drawn>(); c.countLimit = 64; return c }()

    /// The code in its colours, coloured once.
    static func coloured(_ code: String, _ language: String?, theme: String = "theme") -> AttributedString {
        guard theme != "plain" else { return AttributedString(code) }
        let key = (theme + "\n" + (language ?? "") + "\n" + code) as NSString
        if let hit = kept.object(forKey: key) { return hit.text }
        var out = AttributedString(code)
        for (kind, range) in pieces(code, language) ?? [] {
            if let r = Range(range, in: code), let lo = AttributedString.Index(r.lowerBound, within: out), let hi = AttributedString.Index(r.upperBound, within: out) { out[lo..<hi].foregroundColor = Color(uiColor: colour(kind, theme: theme)) }
        }
        kept.setObject(Drawn(out), forKey: key)
        return out
    }
}
