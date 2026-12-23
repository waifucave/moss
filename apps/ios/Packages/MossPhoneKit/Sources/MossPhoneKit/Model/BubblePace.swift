import Foundation

/// A bot's bubbles are shown one after the other, however fast they come: the first at once, and between two of them a short pause, so
/// that one is seen to follow the other and there is time to look at it. What isn't a bubble keeps its place between them. When many
/// wait the pauses get shorter: the last one is never far behind the finished answer. Nothing that waits is ever held back for good:
/// `all` hands it over at once. Pure: the clock (ms) goes in, what to show now and when to look again comes out. The desktop's
/// `bubblePace.ts` and Android's `BubblePace.kt` hold the same rules.
struct BubblePace<Item> {
    private var waiting: [(item: Item, letters: Int, at: Double)] = []
    private var last: (letters: Int, at: Double)?
    var isEmpty: Bool { waiting.isEmpty }

    /// `letters`: how many the bubble brings; 0: it isn't one.
    mutating func come(_ item: Item, letters: Int, at now: Double) { waiting.append((item, letters, now)) }

    /// The next thing to show at `now`, or how long until there is one; neither: nothing waits.
    mutating func next(_ now: Double) -> (show: Item?, wait: Double?) {
        guard let head = waiting.first else { return (nil, nil) }
        if head.letters > 0 {
            if let last {
                let due = last.at + Pace.pause(after: last.letters, waiting: waiting.filter { $0.letters > 0 }.count, behind: max(0, last.at - head.at))
                if now < due { return (nil, due - now) }
            }
            last = (head.letters, now)
        }
        return (waiting.removeFirst().item, nil)
    }

    /// Everything that waits; the next bubble comes at once.
    mutating func all() -> [Item] {
        defer { waiting = []; last = nil }
        return waiting.map(\.item)
    }
}

/// The pause, here only.
enum Pace {
    /// The pause (ms). After a long bubble it is up to `long` times as long; `most`: how far a bubble may be behind.
    static let pause = 500.0, long = 1.5, most = 2_500.0
    /// So many letters are a long bubble.
    private static let longLetters = 280.0

    /// The pause after a bubble of `letters`, when `waiting` more are there and the first of them had waited for `behind` by then.
    static func pause(after letters: Int, waiting: Int, behind: Double) -> Double {
        let own = pause * (1 + (long - 1) * min(1, Double(letters) / longLetters))
        return min(own, max(0, most - behind) / Double(max(1, waiting)))
    }

    /// Text that brings several bubbles, cut before each of them: `count` says how many a text stands as. What belongs together (a list
    /// and its introduction, code) stays together.
    static func parts(_ text: String, count: (String) -> Int) -> [String] {
        let blocks = text.components(separatedBy: "\n\n")
        guard blocks.count > 1, blocks.count <= 60 else { return [text] }
        var out: [String] = [], part = "", fenced = false
        for (i, block) in blocks.enumerated() {
            let piece = block + (i < blocks.count - 1 ? "\n\n" : "")
            if !fenced, !part.isEmpty, count(part + piece) > max(1, count(part)) { out.append(part); part = piece } else { part += piece }
            if block.components(separatedBy: "\n").filter({ $0.trimmingCharacters(in: .whitespaces).hasPrefix("```") }).count % 2 == 1 { fenced.toggle() }
        }
        if !part.isEmpty { out.append(part) }
        return out
    }
}
