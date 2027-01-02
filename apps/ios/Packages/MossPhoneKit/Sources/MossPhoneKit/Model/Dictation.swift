import Foundation
import Observation
import UIKit

/// What an ear reports while it listens.
public enum DictationHeard: Equatable, Sendable {
    /// All it has written down so far: `kept` won't change any more, `guess` may still.
    case words(kept: String, guess: String)
    /// How loud it is now, 0 to 1.
    case level(Double)
    /// It can't go on (a call, another app took the microphone, headphones gone).
    case over
}

/// Why nothing is written down, as the person reads it.
public enum DictationRefusal: Error, Equatable, Sendable {
    case microphone, language(String), model, busy

    var title: String {
        switch self {
        case .microphone: return "The microphone is off"
        case .language(let name): return phoneText("No dictation in {0}", name)
        case .model: return "Dictation isn't ready"
        case .busy: return "The microphone is in use"
        }
    }
    var text: String {
        switch self {
        case .microphone: return "To speak instead of typing, allow the microphone for this app in Settings."
        case .language: return "This device can't write down that language yet."
        case .model: return "Your device couldn't fetch what it needs for your language. Check the internet connection, then tap the microphone again."
        case .busy: return "A call or another app is using it. Tap the microphone again when it is free."
        }
    }
}

/// Writes down what a person says, on the device. It knows nothing of a message box: the box's own words are `Dictation`'s, and
/// anything else that wants to hear the person (talking with a bot) can use the same ear.
public protocol DictationEar: AnyObject, Sendable {
    /// Asks for the microphone the first time, then listens. `getting` runs when the system first has to fetch the language.
    func begin(getting: @escaping @MainActor @Sendable () -> Void) async throws -> AsyncStream<DictationHeard>
    /// Closes the microphone at once; the last words come before the stream ends. While it still begins: it opens none any more.
    func end() async
}

/// Where the spoken words go in the box: at the cursor, in place of what was selected, a space apart from the words beside them.
struct DictationText: Equatable {
    let before: String
    let after: String

    /// `range`: the cursor or the selection, in UTF-16 units; nil: the end.
    init(_ text: String, at range: NSRange?) {
        let whole = text as NSString
        let r = range.flatMap { $0.location != NSNotFound && $0.location + $0.length <= whole.length ? $0 : nil } ?? NSRange(location: whole.length, length: 0)
        before = whole.substring(to: r.location)
        after = whole.substring(from: r.location + r.length)
    }

    /// The box with `said` in it, and the cursor right after those words.
    func with(_ said: String) -> (text: String, cursor: Int) {
        let words = said.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return (before + after, (before as NSString).length) }
        let lead = before.last.map { !$0.isWhitespace && Self.spaced($0) && words.first.map(Self.spaced) == true } == true ? " " : ""
        let tail = after.first.map { !$0.isWhitespace && !$0.isPunctuation && Self.spaced($0) && words.last.map(Self.spaced) == true } == true ? " " : ""
        let head = before + lead + words
        return (head + tail + after, (head as NSString).length)
    }

    /// Chinese, Japanese and Thai put no spaces between words.
    private static func spaced(_ c: Character) -> Bool {
        guard let v = c.unicodeScalars.first?.value else { return true }
        return !((0x2E80...0x9FFF).contains(v) || (0xF900...0xFAFF).contains(v) || (0xFF00...0xFFEF).contains(v) || (0x20000...0x3FFFF).contains(v) || (0x0E00...0x0E7F).contains(v))
    }
}

/// Speaking into a message box: one tap listens, the words appear at the cursor while the person speaks, another tap stops. Nothing
/// is sent. Whatever else happens to the box (typing, the keyboard, the plus menu, a call, leaving) ends it with the words so far.
@MainActor @Observable
public final class Dictation {
    public enum State: Equatable, Sendable { case off, starting, getting, listening, ending }
    public private(set) var state: State = .off
    /// How loud the person is, for the mark that shows it listens.
    public private(set) var level = 0.0
    public var refusal: DictationRefusal?
    /// From the tap that starts it to the last words.
    public var isOn: Bool { state != .off }

    @ObservationIgnored private let ear: any DictationEar
    @ObservationIgnored private var place: DictationText?
    /// The box as this last wrote it: anything else in it is the person's.
    @ObservationIgnored private var mine = ""
    @ObservationIgnored private var write: ((String, Int) -> Void)?
    @ObservationIgnored private var run = 0
    /// The one before: a stopped one may still be getting its language, and one ear listens once.
    @ObservationIgnored private var last: Task<Void, Never>?
    /// How long the last words may take once the microphone is closed.
    @ObservationIgnored private let lastWords: Duration
    @ObservationIgnored private var signs: [any NSObjectProtocol] = []

    public init(ear: any DictationEar = SystemEar(), lastWords: Duration = .seconds(2)) {
        self.ear = ear; self.lastWords = lastWords
    }

    /// `write` puts the box's new text and the cursor (UTF-16) into the box.
    public func start(text: String, cursor: NSRange?, write: @escaping (String, Int) -> Void) {
        guard state == .off else { return }
        run += 1
        let mark = run
        place = DictationText(text, at: cursor); mine = text; self.write = write
        refusal = nil; level = 0; state = .starting
        watchLeaving()
        let before = last
        last = Task {
            await before?.value
            guard run == mark else { return }
            do {
                let heard = try await ear.begin(getting: { [weak self] in
                    guard let self, self.run == mark, self.state == .starting else { return }
                    self.state = .getting
                })
                guard run == mark else { await ear.end(); return }
                state = .listening
                for await h in heard { take(h, mark) }
                // The recogniser can finish or throw without a tap or an interruption. Its stream owns no microphone.
                if run == mark, state == .listening {
                    state = .ending
                    await ear.end()
                }
                finish(mark)
            } catch {
                guard run == mark else { return }
                refusal = (error as? DictationRefusal) ?? .busy
                finish(mark)
            }
        }
    }

    /// Stops listening and keeps what was said; the last words still come.
    public func end() {
        guard isOn, state != .ending else { return }
        #if DEBUG
        LeaveTimes.mark("ended")
        #endif
        let mark = run
        // Nothing was said yet: it is off at once, whatever the ear still does.
        guard state == .listening else {
            finish(mark)
            let before = last, told = Task { await ear.end() }
            last = Task { await before?.value; await told.value }
            return
        }
        state = .ending; level = 0
        Task { await ear.end() }
        Task { try? await Task.sleep(for: lastWords); finish(mark) }
    }

    /// The box holds something else than this wrote (the person typed, or sent it): nothing is written into it any more.
    public func changed(to text: String) {
        guard isOn, text != mine else { return }
        letGo()
        end()
    }

    /// The box is about to be sent as it stands.
    public func letGo() { place = nil; write = nil }

    private func take(_ heard: DictationHeard, _ mark: Int) {
        guard run == mark else { return }
        switch heard {
        case .level(let l): if state == .listening { level = min(1, max(0, l)) }
        case .over: end()
        case .words(let kept, let guess):
            guard let place, let write else { return }
            let now = place.with(kept + guess)
            guard now.text != mine else { return }
            mine = now.text
            write(now.text, now.cursor)
        }
    }

    private func finish(_ mark: Int) {
        guard run == mark, state != .off else { return }
        run += 1
        for s in signs { NotificationCenter.default.removeObserver(s) }
        signs = []
        letGo(); level = 0; state = .off
    }

    /// The app is left (home, the app switcher, the lock, another app, a call over it): the microphone closes at the first sign the system
    /// gives. Heard here and not in a view, which may never be told: an app put away need not draw again. The system's own question for
    /// the microphone takes the app's front as well, so before it listens only an app that is really put away ends it.
    private func watchLeaving() {
        func on(_ sign: Notification.Name, _ act: @escaping @MainActor (Dictation) -> Void) {
            signs.append(NotificationCenter.default.addObserver(forName: sign, object: nil, queue: nil) { [weak self] _ in
                MainActor.assumeIsolated { if let self { act(self) } }
            })
        }
        on(UIApplication.willResignActiveNotification) { if $0.state == .listening { $0.end() } }
        on(UIApplication.didEnterBackgroundNotification) { $0.end() }
    }
}

#if DEBUG
/// An ear with nothing behind it, for pictures and tests: it "hears" the words it is given, or refuses.
public final class ScriptedEar: DictationEar, @unchecked Sendable {
    /// One of them was asked to listen (`-comesWhileSpeaking`).
    nonisolated(unsafe) static var began = false
    private let steps: [(String, String)]
    private let refuses: DictationRefusal?
    private let fetches: Bool
    private let pause: Duration
    private var out: AsyncStream<DictationHeard>.Continuation?
    private var task: Task<Void, Never>?

    /// `steps`: what it has written down so far at each moment, the kept part and the guess.
    public init(steps: [(String, String)], refuses: DictationRefusal? = nil, fetches: Bool = false, pause: Duration = .milliseconds(400)) {
        self.steps = steps; self.refuses = refuses; self.fetches = fetches; self.pause = pause
    }
    /// The launch's word: `speak`, `fetch` (it stays at fetching the language), or a refusal (`denied`, `language`, `busy`, `model`).
    public convenience init(named name: String) {
        let words = [("", "Can you"), ("", "Can you look at"), ("Can you look at the invoice", ""), ("Can you look at the invoice", " and send")]
        switch name {
        case "denied": self.init(steps: [], refuses: .microphone)
        case "language": self.init(steps: [], refuses: .language("Klingon"))
        case "busy": self.init(steps: [], refuses: .busy)
        case "model": self.init(steps: [], refuses: .model)
        case "fetch": self.init(steps: [], fetches: true)
        default: self.init(steps: words)
        }
    }
    public func begin(getting: @escaping @MainActor @Sendable () -> Void) async throws -> AsyncStream<DictationHeard> {
        if let refuses { throw refuses }
        if fetches { await getting(); try await Task.sleep(for: .seconds(600)) }
        let (stream, out) = AsyncStream<DictationHeard>.makeStream()
        self.out = out
        Self.began = true
        let steps = steps, pause = pause
        task = Task {
            for (i, s) in steps.enumerated() {
                try? await Task.sleep(for: pause)
                if Task.isCancelled { return }
                out.yield(.level(0.3 + 0.2 * Double(i % 3)))
                out.yield(.words(kept: s.0, guess: s.1))
            }
        }
        return stream
    }
    public func end() async { task?.cancel(); out?.finish(); out = nil }
    /// A call comes in.
    public func interrupt() { out?.yield(.over) }
}
#endif
