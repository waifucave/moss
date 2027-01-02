import Foundation

/// A key as the bytes a terminal sends for it, the desktop's (`apps/desktop/src/main/terminal-input.ts`), with the
/// modifiers and the arrows' second form an xterm adds.
enum TerminalKey: Hashable {
    case escape, tab, enter, backspace, delete, insert
    case up, down, left, right, home, end, pageUp, pageDown
    case function(Int)

    struct Held: OptionSet, Hashable {
        let rawValue: Int
        static let shift = Held(rawValue: 1), option = Held(rawValue: 2), control = Held(rawValue: 4)
    }

    /// `application`: the program asked for the arrows' other form (`ESC [ ? 1 h`).
    func bytes(_ held: Held = [], application: Bool = false) -> String {
        // The number an xterm names the modifiers with.
        let mods = 1 + held.rawValue
        func letter(_ l: String, _ plain: String) -> String { held.isEmpty ? plain + l : "\u{1b}[1;\(mods)\(l)" }
        func number(_ n: Int) -> String { held.isEmpty ? "\u{1b}[\(n)~" : "\u{1b}[\(n);\(mods)~" }
        let lead = application ? "\u{1b}O" : "\u{1b}[", option = held.contains(.option) ? "\u{1b}" : ""
        switch self {
        case .escape: return option + "\u{1b}"
        case .tab: return held.contains(.shift) ? "\u{1b}[Z" : option + "\t"
        case .enter: return option + "\r"
        case .backspace: return option + (held.contains(.control) ? "\u{8}" : "\u{7f}")
        case .up: return letter("A", lead)
        case .down: return letter("B", lead)
        case .right: return letter("C", lead)
        case .left: return letter("D", lead)
        case .home: return letter("H", lead)
        case .end: return letter("F", lead)
        case .insert: return number(2)
        case .delete: return number(3)
        case .pageUp: return number(5)
        case .pageDown: return number(6)
        case .function(let n):
            if (1...4).contains(n) { return letter(["P", "Q", "R", "S"][n - 1], "\u{1b}O") }
            let codes = [5: 15, 6: 17, 7: 18, 8: 19, 9: 20, 10: 21, 11: 23, 12: 24]
            return codes[n].map(number) ?? ""
        }
    }

    /// Letters with Control or Option held: `c` with Control is the interrupt, with Option it goes after an Escape.
    static func bytes(_ text: String, _ held: Held) -> String {
        guard !held.subtracting(.shift).isEmpty, text.unicodeScalars.count == 1, let s = text.unicodeScalars.first else {
            return text == "\n" ? "\r" : text
        }
        let option = held.contains(.option) ? "\u{1b}" : ""
        guard held.contains(.control) else { return option + (text == "\n" ? "\r" : text) }
        let v = s.value
        let code: UInt32? = switch v {
        case 97...122: v - 96
        case 64...95: v - 64
        case 32, 50: 0
        case 51...55: v - 24
        case 47, 45: 31
        case 56, 63: 127
        default: nil
        }
        return code.flatMap(Unicode.Scalar.init).map { option + String(Character($0)) } ?? option + text
    }
}

/// What is typed goes to the environment in the order it was typed: one call at a time, and what comes meanwhile goes together in the next.
@MainActor
final class TerminalTyping {
    /// The most one call carries: the engine takes 64 Ki of a phone at once.
    static let most = 32_000
    private enum Piece { case keys(String), paste(String) }
    private var waiting: [Piece] = []
    private var going: Task<Void, Never>?
    private let write: (String, Bool) async throws -> Void
    private let failed: (any Error) -> Void
    /// The terminal has answered: until then what is typed waits here, in its order.
    private var open = false

    init(write: @escaping (String, Bool) async throws -> Void, failed: @escaping (any Error) -> Void) { self.write = write; self.failed = failed }

    func type(_ keys: String) {
        guard !keys.isEmpty else { return }
        if case .keys(let before) = waiting.last { waiting[waiting.count - 1] = .keys(before + keys) } else { waiting.append(.keys(keys)) }
        go()
    }
    /// A paste goes whole and says that it is one: the environment asks before one of several lines runs.
    func paste(_ text: String) {
        guard !text.isEmpty else { return }
        waiting.append(.paste(text)); go()
    }
    func begin() { open = true; go() }
    /// The phone looks away for a moment: what is on its way goes on, what is typed next waits.
    func hold() { open = false }
    /// Another terminal is in front: nothing of what waits goes there.
    func stop() { waiting.removeAll(); going?.cancel(); going = nil }
    /// All of it is there (a test's).
    func settled() async { while let going { await going.value } }

    private func go() {
        guard open, going == nil else { return }
        going = Task { [weak self] in
            while let self, !Task.isCancelled, let (text, paste) = self.next() {
                do { try await self.write(text, paste) } catch {
                    guard !Task.isCancelled else { return }
                    // What was typed after it would do something else without it.
                    self.waiting.removeAll()
                    self.failed(error)
                }
            }
            if !Task.isCancelled { self?.going = nil }
        }
    }
    private func next() -> (String, Bool)? {
        guard let first = waiting.first else { return nil }
        switch first {
        case .paste(let text): waiting.removeFirst(); return (text, true)
        case .keys(let text):
            let part = Self.head(text), rest = String(text.dropFirst(part.count))
            if rest.isEmpty { waiting.removeFirst() } else { waiting[0] = .keys(rest) }
            return (part, false)
        }
    }
    static func head(_ text: String) -> String {
        guard text.utf16.count > most else { return text }
        var part = "", n = 0
        for c in text { n += c.utf16.count; if n > most { break }; part.append(c) }
        return part.isEmpty ? String(text.prefix(1)) : part
    }
}
