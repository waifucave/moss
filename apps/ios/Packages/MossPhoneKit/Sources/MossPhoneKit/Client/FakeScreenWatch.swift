import Foundation
import UIKit

// Debug only: a Release build carries no fake and no sample data (see Roots.swift `Fake`).
#if DEBUG
/// What the fake's computer shares: two displays, still pictures of the main one, and its pointer.
public enum FakeScreenSamples {
    /// `-screenKind`: what the app's sample computer has (pictures and UI tests). `one` display, one that is 16:9 (`hd`), `none`, or one whose screen
    /// may not be watched (`refused`).
    static let kind: String? = {
        let args = ProcessInfo.processInfo.arguments
        return args.firstIndex(of: "-screenKind").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil }
    }()
    /// `-screenSays`: the sample computer says what the touches and keys sent it.
    static let says = ProcessInfo.processInfo.arguments.contains("-screenSays")
    static let refusal = "Screen viewing isn't allowed on this Mac yet: allow Screen Recording for MOSS Screen in MOSS's Settings."
    static var shared: [ComputerDisplay] {
        switch kind {
        case "one", "refused": [displays[0]]
        case "hd": [ComputerDisplay(id: 1, width: 1920, height: 1080, pixelWidth: 3840, pixelHeight: 2160, scale: 2, main: true)]
        case "none": []
        default: displays
        }
    }

    public static let displays: [ComputerDisplay] = [
        ComputerDisplay(id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true),
        ComputerDisplay(id: 2, x: 1440, y: 0, width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, scale: 1, main: false),
    ]

    /// An arrow-like pointer picture, 12 by 18 (display points), its hotspot at the tip.
    public static var arrowPNG: Data {
        let size = CGSize(width: 12, height: 18)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).pngData { ctx in
            let path = UIBezierPath()
            path.move(to: .zero); path.addLine(to: CGPoint(x: 0, y: 16)); path.addLine(to: CGPoint(x: 11, y: 11)); path.close()
            UIColor.black.setFill(); path.fill()
            UIColor.white.setStroke(); path.lineWidth = 1; path.stroke()
            _ = ctx
        }
    }

    /// Two still pictures of a display, each display's in its own shape.
    public static func pieces(of display: UInt32) -> [TabPiece] {
        let size = (shared.first { $0.id == display } ?? displays[0]).size
        let still = FakeDesktop.jpeg(size)
        return [.config(codec: .jpeg, width: Int(size.width), height: Int(size.height), codecString: "jpeg"),
                .frame(key: true, timestamp: 1_000, data: still), .frame(key: true, timestamp: 2_000, data: still)]
    }

    public static var cursorEvents: [ScreenCursorEvent] { cursorEvents(relayed: false) }
    public static func cursorEvents(relayed: Bool) -> [ScreenCursorEvent] {
        [.shape(id: "arrow", png: arrowPNG, hotspot: .zero), .cursor(x: 720, y: 450, shapeId: "arrow"), .session(ScreenSession(sound: true, clip: true, path: relayed ? .relay : .direct, soundFrom: ScreenSoundOffer(apps: playing)))]
    }

    /// What plays something there.
    public static let playing = [SoundingApp(id: "com.example.browser", name: "Browser"), SoundingApp(id: "com.example.music", name: "Music"), SoundingApp(id: "com.example.calls", name: "Video calls with a long name")]

    public static let away = ["After a restart someone has to sign in there first.", "It sleeps when its lid is closed, and can't be reached then.",
                              "About once a month macOS asks there whether to keep allowing this. Viewing stops until someone clicks Allow."]
}

/// A scripted screen watch: it brings its pieces and pointer events in order, then waits (the screen goes on being shown)
/// until stopped. It records what it was sent and acknowledged.
public final class FakeScreenWatch: ScreenWatching, @unchecked Sendable {
    private let lock = NSLock()
    private var iterator: AsyncStream<TabPiece>.Iterator
    private let continuation: AsyncStream<TabPiece>.Continuation
    private var cursorIterator: AsyncStream<ScreenCursorEvent>.Iterator
    private let cursorContinuation: AsyncStream<ScreenCursorEvent>.Continuation
    private var _acked: [Int64] = []
    private var _inputs: [ScreenInput] = []
    private var _stopped = false
    private var _keyframeRequests = 0
    private var _takenFrom: [ScreenWorker] = []
    /// The environment refuses the take in these words.
    public var takeRefusal: String?
    private var _sound: [Bool] = []
    private var _heard: [String] = []
    private var _takesCopies = 0
    private var _pasted: [ScreenClip] = []
    private var _marks: [UInt32] = []
    private var _reports: [ScreenNumbers] = []
    private var _pasteRefusal: String?
    private var soundIterator: AsyncStream<Data>.Iterator
    private let soundContinuation: AsyncStream<Data>.Continuation
    /// ⌘C there copies this (the app's pictures); nil: nothing is ever marked.
    private let copies: String?
    public let relayed: Bool
    public let canControl: Bool

    public struct NotControllable: Error, Equatable { public init() {} }

    public init(pieces: [TabPiece], cursor: [ScreenCursorEvent] = [], relayed: Bool = false, canControl: Bool = true, copies: String? = nil) {
        self.relayed = relayed; self.canControl = canControl; self.copies = copies
        let (sounds, sc) = AsyncStream<Data>.makeStream()
        soundIterator = sounds.makeAsyncIterator(); soundContinuation = sc
        let (stream, c) = AsyncStream<TabPiece>.makeStream()
        iterator = stream.makeAsyncIterator(); continuation = c
        for p in pieces { c.yield(p) }
        let (cs, cc) = AsyncStream<ScreenCursorEvent>.makeStream()
        cursorIterator = cs.makeAsyncIterator(); cursorContinuation = cc
        for e in cursor { cc.yield(e) }
    }

    /// What was acknowledged, and sent, in order.
    public var acked: [Int64] { lock.withLock { _acked } }
    public var inputs: [ScreenInput] { lock.withLock { _inputs } }
    public var stopped: Bool { lock.withLock { _stopped } }
    public var keyframeRequests: Int { lock.withLock { _keyframeRequests } }

    public func nextPiece() async -> TabPiece? { await iterator.next() }
    public func nextCursorEvent() async -> ScreenCursorEvent? { await cursorIterator.next() }
    public func ack(timestamp: Int64) { lock.withLock { _acked.append(timestamp) } }
    /// What the phone named when its decoder failed, and what the computer then sends.
    public var named: [[ScreenCodec]] { lock.withLock { _named } }
    private var _named: [[ScreenCodec]] = []
    public var another: @Sendable ([ScreenCodec]) -> [TabPiece] { get { lock.withLock { _another } } set { lock.withLock { _another = newValue } } }
    private var _another: @Sendable ([ScreenCodec]) -> [TabPiece] = { _ in [] }
    public func nameCodecs(_ codecs: [ScreenCodec]) async throws {
        lock.withLock { _named.append(codecs) }
        for piece in another(codecs) { continuation.yield(piece) }
    }
    public func requestKeyframe() { lock.withLock { _keyframeRequests += 1 } }
    public func sendInput(_ input: ScreenInput) throws {
        try lock.withLock {
            guard canControl, !_stopped else { throw NotControllable() }
            _inputs.append(input)
        }
        if let copies, input == .keyDown(code: 8, flags: [.command]) { say(.copied(.text(copies))) }
        if FakeScreenSamples.says { tell(told(input)) }
    }
    /// What came last stands there until something else comes: a slow test must not miss it.
    private func tell(_ words: String) {
        let mine = lock.withLock { tells += 1; return tells }
        say(.notice(words, brief: true))
        Task.detached { [weak self] in
            while true {
                try? await Task.sleep(for: .seconds(3))
                guard let self, self.lock.withLock({ self.tells == mine && !self._stopped }) else { return }
                self.say(.notice(words, brief: true))
            }
        }
    }
    private var tells = 0
    /// Which go it is, said in front of what came: the same touch twice is two of them.
    private var go = 0
    private var telling: [String] = []
    private var toldAt = 0.0
    /// How far the run of wheel steps went, in the computer's points.
    private var rolled = (x: 0.0, y: 0.0)
    /// What came in one go, in few words: a run of moves or wheel steps is one of them.
    private func told(_ input: ScreenInput) -> String {
        lock.withLock {
            let now = ProcessInfo.processInfo.systemUptime
            if now - toldAt > 1 { telling = []; go += 1 }
            if telling.last?.hasPrefix("wheel") != true { rolled = (0, 0) }
            toldAt = now
            let one: String
            switch input {
            case .move(let x, let y): one = "move \(Int(x)),\(Int(y))"
            case .down(let b, _, _, let n): one = "down \(b.rawValue) \(n)"
            case .up(let b, _, _, let n): one = "up \(b.rawValue) \(n)"
            case .wheel(let dx, let dy):
                rolled.x += dx; rolled.y += dy
                let up = abs(rolled.y) >= abs(rolled.x)
                one = (up ? (rolled.y > 0 ? "wheel up" : "wheel down") : (rolled.x > 0 ? "wheel left" : "wheel right")) + " \(Int(abs(up ? rolled.y : rolled.x).rounded()))"
            case .keyDown(let code, let flags): one = "key \(code)" + flags.map { " " + $0.rawValue }.joined()
            case .keyUp: return "\(go): " + telling.joined(separator: "; ")
            case .text(let t): one = "text \(t)"
            }
            let kind = one.prefix { $0 != " " }
            if ["move", "wheel"].contains(kind), telling.last?.hasPrefix(kind) == true { telling[telling.count - 1] = one } else { telling.append(one) }
            return "\(go): " + telling.joined(separator: "; ")
        }
    }
    /// The sound turned on and off, the times copies were asked for, and what was pasted, marked and reported, in order.
    public var sound: [Bool] { lock.withLock { _sound } }
    /// Each app that was asked for, and "front".
    public var heard: [String] { lock.withLock { _heard } }
    public var takesCopies: Int { lock.withLock { _takesCopies } }
    public var pasted: [ScreenClip] { lock.withLock { _pasted } }
    public var marks: [UInt32] { lock.withLock { _marks } }
    public var reports: [ScreenNumbers] { lock.withLock { _reports } }
    /// The next pastes are refused in these words.
    public func refusePastes(_ words: String?) { lock.withLock { _pasteRefusal = words } }
    /// The computer plays something.
    public func play(_ packet: Data) { soundContinuation.yield(packet) }
    public func nextSound() async -> Data? { await soundIterator.next() }
    public func setSound(_ on: Bool) { lock.withLock { _sound.append(on) } }
    public func hear(_ app: String?) { lock.withLock { _heard.append(app ?? "front") } }
    public func takeCopies() { lock.withLock { _takesCopies += 1 } }
    public func paste(_ clip: ScreenClip) throws {
        try lock.withLock {
            if let words = _pasteRefusal { throw ScreenRefused(words: words) }
            _pasted.append(clip)
        }
        if copies != nil, case .text(let text) = clip { say(.notice("Pasted there: \(text)", brief: true)) }
    }
    public func mark(_ id: UInt32) { lock.withLock { _marks.append(id) } }
    public func report(_ numbers: ScreenNumbers) { lock.withLock { _reports.append(numbers) } }
    /// The computer moves its pointer or sends a shape.
    public func say(_ e: ScreenCursorEvent) { cursorContinuation.yield(e) }
    /// The computer ends the watch: the next piece is the end.
    public func end(_ reason: TabEndReason, message: String? = nil) { continuation.yield(.ended(reason: reason, message: message)) }
    public var takenFrom: [ScreenWorker] { lock.withLock { _takenFrom } }
    public func takeFrom(_ worker: ScreenWorker) async throws {
        if let takeRefusal { throw ScreenRefused(words: takeRefusal) }
        lock.withLock { _takenFrom.append(worker) }
    }
    public func stop() {
        lock.withLock { _stopped = true }
        continuation.finish()
        cursorContinuation.finish()
        soundContinuation.finish()
    }
}
#endif
