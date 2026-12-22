import Foundation

// Parse arithmetic once per edit. Domain errors break a plot instead of joining
// observations on opposite sides of a pole. No host expression evaluator.
struct CodeExpression {
    typealias Function = (Double) -> Double
    private enum Failure: Error { case invalid }
    private var tokens: [String]
    private var index = 0

    static func parse(_ source: String) -> Function? {
        guard source.utf8.count <= 200 else { return nil }
        let pattern = #"(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[a-z]+|\S"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        let string = source as NSString
        let tokens = regex.matches(in: source, range: NSRange(location: 0, length: string.length)).map { string.substring(with: $0.range) }
        var reader = Self(tokens: tokens)
        guard let result = try? reader.read(1), reader.index == tokens.count else { return nil }
        return result
    }

    private mutating func take() throws -> String {
        guard index < tokens.count else { throw Failure.invalid }
        defer { index += 1 }
        return tokens[index]
    }

    private mutating func read(_ minimum: Int) throws -> Function {
        let token = try take()
        var left: Function
        switch token {
        case "x": left = { $0 }
        case "pi": left = { _ in .pi }
        case "-", "+":
            let f = try read(3)
            left = { token == "-" ? -f($0) : f($0) }
        case "(", "sin", "cos", "tan", "log", "exp", "sqrt", "abs":
            if token != "(" { guard try take() == "(" else { throw Failure.invalid } }
            let f = try read(1)
            guard try take() == ")" else { throw Failure.invalid }
            left = { x in
                let y = f(x)
                switch token {
                case "sin": return sin(y)
                case "cos": return cos(y)
                case "tan": return tan(y)
                case "log": return log(y)
                case "exp": return exp(y)
                case "sqrt": return sqrt(y)
                case "abs": return abs(y)
                default: return y
                }
            }
        default:
            guard let n = Double(token), n.isFinite else { throw Failure.invalid }
            left = { _ in n }
        }
        while index < tokens.count {
            let op = tokens[index]
            let rank = ["+": 1, "-": 1, "*": 2, "/": 2, "^": 3][op] ?? 0
            if rank < minimum { break }
            index += 1
            let a = left, b = try read(op == "^" ? rank : rank + 1)
            left = { x in
                let l = a(x), r = b(x)
                guard l.isFinite && r.isFinite else { return .nan }
                switch op {
                case "+": return l + r
                case "-": return l - r
                case "*": return l * r
                case "/": return l / r
                default: return pow(l, r)
                }
            }
        }
        return left
    }
}

// Readable native inline notation for common symbols and simple groups.
// Unsupported TeX stays visible and selectable.
func codeNotation(_ tex: String) -> String {
    var text = tex
    for (key, value) in [("\\times", "×"), ("\\cdot", "·"), ("\\pm", "±"), ("\\pi", "π"), ("\\theta", "θ"), ("\\alpha", "α"), ("\\beta", "β"), ("\\leq", "≤"), ("\\geq", "≥"), ("\\infty", "∞"), ("\\sum", "∑"), ("\\int", "∫")] {
        text = text.replacingOccurrences(of: key, with: value)
    }
    let digits = Array("0123456789+-")
    let raised = Array("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻"), lowered = Array("₀₁₂₃₄₅₆₇₈₉₊₋")
    // Take the braces only as a pair, so x^2 inside a radical keeps the
    // radical's own closing brace.
    if let scripts = try? NSRegularExpression(pattern: #"([_^])(\{[+\-0-9]+\}|[0-9])"#) {
        let input = text as NSString
        let result = NSMutableString(string: text)
        for match in scripts.matches(in: text, range: NSRange(location: 0, length: input.length)).reversed() {
            let glyphs = input.substring(with: match.range(at: 1)) == "^" ? raised : lowered
            let raw = input.substring(with: match.range(at: 2))
            let run = raw.compactMap { c in digits.firstIndex(of: c).map { glyphs[$0] } }
            result.replaceCharacters(in: match.range, with: String(run))
        }
        text = result as String
    }
    for _ in 0..<8 {
        let before = text
        text = text.replacingOccurrences(of: #"\\sqrt\{([^{}]+)\}"#, with: "√($1)", options: .regularExpression)
        text = text.replacingOccurrences(of: #"\\frac\{([^{}]+)\}\{([^{}]+)\}"#, with: "($1)⁄($2)", options: .regularExpression)
        if before == text { break }
    }
    return text
}
