import SwiftUI
import Observation

/// One terminal on the phone: what it shows, and what the person types into it.
@MainActor @Observable
final class TerminalModel {
    struct Size: Hashable { var cols = 80, rows = 24 }
    /// Lines that left the top, a hundred together: they are drawn once.
    struct Block: Identifiable, Equatable { let id: Int; let text: AttributedString }
    static let together = 100
    /// The size of a terminal an agent opened (the engine's `agent-terminals.ts`): the phone doesn't change it.
    static let agents = Size(cols: 100, rows: 30)

    private(set) var buffer = TerminalBuffer()
    private(set) var blocks: [Block] = []
    private(set) var screen = AttributedString()
    /// Held for the next key, from the row over the keyboard.
    private(set) var held: TerminalKey.Held = []
    /// The keys go to the terminal.
    var typing = false

    @ObservationIgnored private var line: TerminalTyping?
    @ObservationIgnored private var drawing: Task<Void, Never>?

    /// The terminal in front, or none: what was typed for the one before doesn't go to it. The keys may come before it answers (`begin`).
    func connect(write: ((String, Bool) async throws -> Void)? = nil, failed: @escaping (any Error) -> Void = { _ in }) {
        line?.stop()
        line = write.map { TerminalTyping(write: $0, failed: failed) }
        held = []
    }
    func begin() { line?.begin() }
    func hold() { line?.hold() }

    /// An empty screen; what is typed is kept.
    func clear(_ size: Size) {
        drawing?.cancel(); drawing = nil
        buffer = TerminalBuffer()
        buffer.resize(cols: size.cols, rows: size.rows)
        blocks = []; full = []; screen = AttributedString()
    }

    /// A terminal that answers at once (a test's).
    func start(_ size: Size, write: ((String, Bool) async throws -> Void)? = nil, failed: @escaping (any Error) -> Void = { _ in }) {
        connect(write: write, failed: failed); clear(size); begin()
    }

    func resize(_ size: Size) {
        buffer.resize(cols: size.cols, rows: size.rows)
        draw()
    }

    func receive(_ part: TerminalText) {
        buffer.receive(part)
        // A program's redraw comes in many pieces: they are drawn together.
        guard drawing == nil else { return }
        drawing = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(16))
            guard let self, !Task.isCancelled else { return }
            self.drawing = nil
            self.draw()
        }
    }

    func draw() {
        let first = buffer.dropped, lines = buffer.alternate ? [] : buffer.history
        var made: [Block] = []
        var at = 0
        while at < lines.count {
            let id = (first + at) / Self.together, to = min(lines.count, (id + 1) * Self.together - first)
            let whole = to - at == Self.together
            if whole, full.contains(id), let had = blocks.first(where: { $0.id == id }) { made.append(had) }
            else {
                made.append(Block(id: id, text: Self.styled(TerminalBuffer.spans(lines[at..<to], more: false))))
                if whole { full.insert(id) } else { full.remove(id) }
            }
            at = to
        }
        full.formIntersection(made.map(\.id))
        if made != blocks { blocks = made }
        screen = Self.styled(buffer.screen(cursor: true))
    }
    /// The blocks that hold all their lines and won't change.
    @ObservationIgnored private var full: Set<Int> = []

    // MARK: Keys

    func hold(_ one: TerminalKey.Held) {
        if held.contains(one) { held.remove(one) } else { held.insert(one); typing = true }
    }

    func press(_ key: TerminalKey, _ with: TerminalKey.Held = []) {
        line?.type(key.bytes(with.union(held), application: buffer.applicationKeys))
        held = []
    }
    /// What the keyboard wrote: a letter, or a word it offered.
    func type(_ text: String, _ with: TerminalKey.Held = []) {
        line?.type(TerminalKey.bytes(text, with.union(held)))
        held = []
    }
    func paste(_ text: String) { line?.paste(text) }
    func settled() async { await line?.settled() }

    /// The size each terminal's program was told, by its tab.
    @ObservationIgnored private var told: [String: Size] = [:]
    /// Tells a terminal's program the size it is drawn at now, where it has another: also when its tab comes back after the phone was turned in front of another one.
    func tell(_ tab: String, _ size: Size, _ resize: (Size) async throws -> Void) async {
        guard told[tab] != size else { return }
        if (try? await resize(size)) != nil { told[tab] = size }
    }
    func opened(_ tab: String, _ size: Size) { told[tab] = size }

    // MARK: Drawing

    static func styled(_ spans: [TerminalBuffer.Span]) -> AttributedString {
        var result = AttributedString()
        for span in spans {
            var part = AttributedString(span.text)
            let ink = span.ink
            // Black and white on no colour of its own are the page's own ink, whichever look it has.
            var front: Color = switch ink.foreground {
            case .palette(let n) where ink.background == nil && [0, 7, 15].contains(n): .primary
            case .palette(8) where ink.background == nil: Theme.subtle
            case let colour?: Self.colour(colour)
            case nil: .primary
            }
            if ink.faint { front = front.opacity(0.6) }
            let back = ink.background.map(Self.colour)
            let page = Color(uiColor: .systemBackground)
            if ink.reverse != ink.cursor {
                part.foregroundColor = back ?? page
                part.backgroundColor = front
            } else if ink != TerminalBuffer.Ink() {
                part.foregroundColor = front
                if let back { part.backgroundColor = back }
            }
            if ink.hidden { part.foregroundColor = .clear }
            if ink.underline { part.underlineStyle = .single }
            if ink.struck { part.strikethroughStyle = .single }
            var says = InlinePresentationIntent()
            if ink.intense { says.insert(.stronglyEmphasized) }
            if ink.italic { says.insert(.emphasized) }
            if !says.isEmpty { part.inlinePresentationIntent = says }
            result.append(part)
        }
        return result
    }

    static func colour(_ c: TerminalBuffer.Colour) -> Color {
        switch c {
        case .rgb(let r, let g, let b): return Color(red: Double(r) / 255, green: Double(g) / 255, blue: Double(b) / 255)
        case .palette(let code):
            let n = Int(code)
            if n < 16 {
                let palette: [Color] = [.black, .red, .green, .yellow, .blue, .purple, .cyan, .white]
                return n == 8 ? .gray : palette[n % 8]
            }
            if n >= 232 { return Color(white: Double(8 + (n - 232) * 10) / 255) }
            let x = n - 16
            func channel(_ v: Int) -> Double { v == 0 ? 0 : Double(55 + v * 40) / 255 }
            return Color(red: channel(x / 36), green: channel(x / 6 % 6), blue: channel(x % 6))
        }
    }
}
