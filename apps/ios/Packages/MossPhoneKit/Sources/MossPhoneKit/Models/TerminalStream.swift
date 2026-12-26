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

/// Interpret text and common line editing controls. Never execute, paste, open links or display a terminal's OSC payloads.
struct TerminalBuffer {
    private enum State { case text, escape, csi, string, stringEscape }
    private var state = State.text
    private var previous = ""
    private var line: [Unicode.Scalar] = []
    private var column = 0
    private var eraseTail = false
    private(set) var end: TerminalText.Exit?
    private(set) var pipes = false
    private(set) var clipped = false
    var display: String { Sealed.visible(previous + String(String.UnicodeScalarView(line))) }
    mutating func receive(_ part: TerminalText) {
        if let exit = part.exited { end = exit }
        if part.pipes == true { pipes = true }
        for c in part.data.unicodeScalars {
            switch state {
            case .text:
                switch c.value {
                case 27: state = .escape
                case 10:
                    previous += String(String.UnicodeScalarView(line)) + "\n"
                    line.removeAll(keepingCapacity: true); column = 0
                case 13: column = 0
                case 8: column = max(0, column - 1)
                case 9, 32...126, 160...:
                    if column < line.count { line[column] = c } else { line.append(c) }
                    column += 1
                    if line.count > 16_384 { line.removeFirst(4096); column -= 4096; clipped = true }
                default: break
                }
            case .escape:
                switch c {
                case "[": state = .csi; eraseTail = true
                case "]", "P", "X", "^", "_": state = .string
                default: state = .text
                }
            case .csi:
                if (64...126).contains(c.value) {
                    if c == "K", eraseTail, column < line.count { line.removeSubrange(column...) }
                    state = .text
                } else if c != "0" { eraseTail = false }
            case .string: if c.value == 7 { state = .text } else if c.value == 27 { state = .stringEscape }
            case .stringEscape: state = c == "\\" ? .text : .string
            }
        }
        if previous.utf8.count > 96_000 {
            previous = String(decoding: previous.utf8.suffix(64_000), as: UTF8.self)
            clipped = true
        }
    }
}
