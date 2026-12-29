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
