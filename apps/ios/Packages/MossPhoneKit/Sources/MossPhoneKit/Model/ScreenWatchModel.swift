import Foundation
import Observation
import UIKit

/// The displays of the person's computer this phone may watch and drive (`screen.displays`).
@MainActor @Observable
public final class ScreenDisplaysModel {
    public enum State: Equatable, Sendable {
        case loading
        case loaded([ComputerDisplay])
        /// No display to watch: the words to show.
        case empty(String)
        case failed(String)
    }

    public private(set) var state: State = .loading
    @ObservationIgnored private let client: EngineClient
    /// Another environment than the one this phone is connected to, by its name.
    @ObservationIgnored let on: String?

    public init(client: EngineClient, on: String? = nil) { self.client = client; self.on = on }

    public func load() async {
        do {
            let list = try await client.computerDisplays(on: on)
            if list.displays.isEmpty {
                state = .empty(list.reason.map { "Your environment can't share its screen: \($0)" } ?? Self.noDisplayWords)
            } else {
                // The main display first, then as the computer listed them.
                state = .loaded(list.displays.filter(\.main) + list.displays.filter { !$0.main })
            }
        } catch is ScreenNotOffered {
            state = .failed(Self.notOfferedWords)
        } catch let e as ScreenRefused where !e.words.isEmpty {
            state = .failed(e.words)
        } catch {
            state = .failed("Your environment can't be reached right now.")
        }
    }

    /// The displays once they are known, the main one first.
    public var displays: [ComputerDisplay] { if case .loaded(let all) = state { all } else { [] } }

    /// The live view of one display.
    public func watchModel(for display: ComputerDisplay) -> ScreenWatchModel { ScreenWatchModel(display: display, client: client, on: on) }

    public static let noDisplayWords = "Your environment has no screen to share right now."
    public static let notOfferedWords = "Your environment doesn't share its screen with this phone yet. Update MOSS on the environment."
}

/// Watching and driving one display of the person's computer: the stream (video it decodes, or still pictures), each frame
/// acknowledged, shown or dropped, in order; the person's touches and keys as the computer's own input; the computer's
/// pointer drawn over the picture.
@MainActor @Observable
public final class ScreenWatchModel {
    public enum State: Equatable, Sendable {
        case starting
        case live
        /// The watch ended: the words to show.
        case ended(String)
        /// It didn't start: the words to show.
        case failed(String)
    }

    /// A cursor shape's picture and hotspot; the picture's pixels are display points.
    public struct CursorShape: Equatable {
        public let image: UIImage
        public let hotspot: CGPoint
        /// In display points.
        public var size: CGSize { CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale) }
    }

    public let display: ComputerDisplay
    public private(set) var state: State = .starting
    /// The newest still picture; nil while the video view shows the stream.
    public private(set) var picture: UIImage?
    public private(set) var showsVideo = false
    /// The link goes through a slow relay: a smaller video (`relayWords` is shown).
    public private(set) var relayed = false
    public private(set) var framesShown = 0
    /// Touches put the pointer where the finger is, instead of moving it like a trackpad.
    public var directTouch = false { didSet { pointer.direct = directTouch } }
    /// The computer's pointer, in display points, once it said where; and its shape's picture, once it sent it.
    public private(set) var cursor: CGPoint?
    public private(set) var cursorShape: CursorShape?
    /// A plain line when input can't reach the computer (shown under the picture).
    public private(set) var controlNote: String?
    /// The computer's own sentence about the watch (input it can't carry out): the newest one, until the end or a retry.
    public private(set) var computerNotice: String?
    /// The phone's idea of the pointer and the buttons it holds down.
    public private(set) var pointer: ScreenPointer
    /// The modifiers the person pressed over the keyboard: they are held for the next key, and then let go.
    public private(set) var heldForNext: Set<ScreenModifier> = []

    @ObservationIgnored public let video = TabVideoView()
    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var cursorTask: Task<Void, Never>?
    @ObservationIgnored private var watch: ScreenWatching?
    @ObservationIgnored private let decoder = H264TabDecoder()
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var shapes: [String: CursorShape] = [:]
    @ObservationIgnored private var cursorShapeId: String?
    /// Hardware keys held down (their codes and the flags they went down with): let go when the keys are cancelled or the view goes.
    @ObservationIgnored private var keysHeld: [UInt16: [ScreenModifier]] = [:]
    /// The clock double clicks are measured on (tests set it).
    @ObservationIgnored var now: () -> Double = { ProcessInfo.processInfo.systemUptime }

    /// Another environment than the one this phone is connected to, by its name.
    @ObservationIgnored let on: String?

    public init(display: ComputerDisplay, client: EngineClient, on: String? = nil) {
        self.display = display; self.client = client; self.on = on
        pointer = ScreenPointer(display: display.size)
    }

    /// Starts watching (once). Safe to call again after `stop`.
    public func start() {
        guard task == nil else { return }
        state = .starting
        generation += 1
        let g = generation
        task = Task { [weak self] in await self?.run(g) }
    }

    /// Stops watching: whatever the phone holds down is let go first, then the computer is told and the stream ends.
    public func stop() {
        generation += 1
        task?.cancel(); task = nil
        cursorTask?.cancel(); cursorTask = nil
        let w = watch; watch = nil
        guard let w else { return }
        for input in letGoOfEverything() { try? w.sendInput(input) }
        w.stop()
    }

    /// Watches again after an end or a failure.
    public func retry() {
        stop()
        picture = nil; showsVideo = false; framesShown = 0; controlNote = nil; computerNotice = nil
        start()
    }

    /// The app came back to the front: the decoder's session may be gone, so it is dropped and a keyframe is asked for.
    public func resume() {
        decoder.reset()
        watch?.requestKeyframe()
    }

    /// The input can reach the computer.
    public var canControl: Bool { state == .live && watch?.canControl == true }

    // MARK: Input

    private func send(_ inputs: [ScreenInput]) {
        // A screen that can only be watched takes no input (the line under the picture says so).
        guard !inputs.isEmpty, let w = watch, w.canControl else { return }
        do {
            for input in inputs { try w.sendInput(input) }
        } catch {
            controlNote = Self.notReachedWords
        }
    }

    /// A touch on the picture, in the surface's points.
    public func handle(_ g: ScreenGesture, in surface: CGSize) {
        guard watch != nil else { return }
        send(pointer.handle(g, surface: surface, now: now()))
    }

    /// The system took the touches away: every button held is let go.
    public func cancelTouches() {
        send(pointer.releaseAll())
    }

    /// Text from the software keyboard: return and tab are keys, the rest is typed text.
    public func type(_ text: String) {
        guard !text.isEmpty else { return }
        if !heldForNext.isEmpty, text.count == 1, let c = text.first, let key = ScreenKeys.key(for: c) {
            press(key.code, flags: key.shift ? [.shift] : [])
            return
        }
        if text == "\n" || text == "\r" { press(ScreenKeys.returnKey); return }
        if text == "\t" { press(ScreenKeys.tab); return }
        // At most 1024 UTF-16 units a line (a paste may be longer).
        var chunk = ""
        var inputs: [ScreenInput] = []
        for ch in text {
            if chunk.utf16.count + String(ch).utf16.count > 1024 { inputs.append(.text(chunk)); chunk = "" }
            chunk.append(ch)
        }
        if !chunk.isEmpty { inputs.append(.text(chunk)) }
        send(inputs)
    }

    /// The software keyboard's delete.
    public func deleteBackward() { press(ScreenKeys.delete) }

    /// One of the keys the software keyboard lacks (escape, tab, the arrows).
    public func press(_ key: ScreenKeys.Soft) { press(key.code) }

    /// A modifier over the keyboard: held for the next key, or no longer.
    public func toggle(_ modifier: ScreenModifier) {
        if heldForNext.remove(modifier) == nil { heldForNext.insert(modifier) }
    }

    /// A key pressed and let go, with the modifiers held for it: their own keys go down first and up last, as on a keyboard.
    public func press(_ code: UInt16, flags: [ScreenModifier] = []) {
        let all = ScreenModifier.allCases.filter { flags.contains($0) || heldForNext.contains($0) }
        let keys = heldForNext.isEmpty ? [] : ScreenKeys.modifiers(display.os).filter { all.contains($0.modifier) }
        heldForNext = []
        send(keys.map { .keyDown(code: $0.code, flags: [$0.modifier]) } + [.keyDown(code: code, flags: all), .keyUp(code: code, flags: all)]
            + keys.reversed().map { .keyUp(code: $0.code, flags: []) })
    }

    /// A hardware key going down or up, by its HID usage. False when the key has no virtual code (then it isn't sent, and
    /// the system may handle it).
    @discardableResult
    public func hardwareKey(down: Bool, hid: Int, modifiers: UIKeyModifierFlags) -> Bool {
        guard let code = ScreenKeys.code(hid: hid, os: display.os) else { return false }
        let flags = ScreenKeys.flags(modifiers, os: display.os)
        if down {
            keysHeld[code] = flags
            send([.keyDown(code: code, flags: flags)])
        } else {
            // A key that wasn't seen going down (it went down before the view had the keys) still goes up.
            keysHeld[code] = nil
            send([.keyUp(code: code, flags: flags)])
        }
        return true
    }

    /// The system took the keys away: every key held goes up.
    public func cancelKeys() {
        let held = keysHeld.sorted { $0.key < $1.key }
        keysHeld = [:]
        let ups: [ScreenInput] = held.map { ScreenInput.keyUp(code: $0.key, flags: $0.value) }
        send(ups)
    }

    /// Every button and key the phone holds down, let go.
    private func letGoOfEverything() -> [ScreenInput] {
        let held = keysHeld.sorted { $0.key < $1.key }
        keysHeld = [:]
        let ups: [ScreenInput] = held.map { ScreenInput.keyUp(code: $0.key, flags: $0.value) }
        return pointer.releaseAll() + ups
    }

    // MARK: The cursor

    /// Where the cursor's picture goes on a surface of this size, when the computer said where the pointer is and sent its shape.
    public func cursorFrame(in surface: CGSize, least: CGFloat = 0) -> CGRect? {
        guard let c = cursor, let s = cursorShape else { return nil }
        return ScreenGeometry.cursorFrame(at: c, hotspot: s.hotspot, picture: s.size, surface: surface, display: display.size, least: least)
    }

    private func apply(_ e: ScreenCursorEvent) {
        switch e {
        case .shape(let id, let png, let hotspot):
            guard let image = UIImage(data: png) else { return }
            if shapes.count >= 64, shapes[id] == nil { shapes.removeAll() }
            shapes[id] = CursorShape(image: image, hotspot: hotspot)
            if cursorShapeId == id { cursorShape = shapes[id] }
        case .cursor(let x, let y, let shapeId):
            let p = CGPoint(x: x, y: y)
            if cursor != p { cursor = p }
            if cursorShapeId != shapeId {
                cursorShapeId = shapeId
                cursorShape = shapes[shapeId]
            }
            pointer.follow(p)
        case .notice(let text):
            computerNotice = text.isEmpty ? nil : text
        }
    }

    // MARK: The stream

    private func run(_ g: Int) async {
        let w: ScreenWatching
        do { w = try await client.watchScreen(display: display.id, on: on) } catch {
            if g == generation {
                state = .failed(Self.failureWords(error))
                task = nil
            }
            return
        }
        guard g == generation else { w.stop(); return }
        watch = w
        relayed = w.relayed
        if !w.canControl { controlNote = Self.watchOnlyWords }
        cursorTask = Task { [weak self] in
            while let e = await w.nextCursorEvent() {
                guard let self, g == self.generation else { return }
                self.apply(e)
            }
        }
        var codec: TabVideoCodec?
        while let piece = await w.nextPiece() {
            guard g == generation else { return }
            switch piece {
            case .config(let c, _, _, _):
                codec = c
                relayed = w.relayed
                if c == .vp8 {
                    state = .failed("This phone can't show the video your environment sends. Try again, or update MOSS on the environment.")
                    w.stop(); finish()
                    return
                }
                // The computer may switch from video to stills while watching (a link fell back to a relay): a new config.
                showsVideo = c == .h264
                if c == .h264 { video.clear(); decoder.reset() }
            case .frame(let key, let timestamp, let data):
                await show(codec: codec, key: key, timestamp: timestamp, data: data, watch: w)
                w.ack(timestamp: timestamp)
            case .inputFailed:
                break
            case .ended(let reason, let message):
                state = .ended(Self.words(reason, message: message))
                finish()
                return
            }
        }
        guard g == generation else { return }
        if state == .live || state == .starting { state = .ended(Self.words(.linkLost, message: nil)) }
        finish()
    }

    private func finish() {
        watch = nil; task = nil
        computerNotice = nil
        cursorTask?.cancel(); cursorTask = nil
        // The computer lets go of what was held when the watch ends; the phone forgets it too.
        _ = pointer.releaseAll()
        keysHeld = [:]
    }

    private func show(codec: TabVideoCodec?, key: Bool, timestamp: Int64, data: Data, watch: ScreenWatching) async {
        switch codec {
        case .h264:
            let waiting = decoder.needsKey
            if let image = await decoder.decode(annexB: data, key: key, timestampUs: timestamp) {
                video.show(image, timestampUs: timestamp)
                shown()
            } else if !waiting || key {
                watch.requestKeyframe()
            }
        case .jpeg:
            let image = await Task.detached(priority: .userInitiated) { UIImage(data: data) }.value
            if let image {
                picture = image
                shown()
            }
        case .vp8, nil:
            break
        }
    }

    private func shown() {
        framesShown += 1
        if state != .live { state = .live }
    }

    /// Said above the picture while the link is a slow relay (`SCREEN_RELAY_NOTICE`).
    public static let relayWords = "Less detail: the connection goes through a relay"
    public static let notWatchableWords = "This screen can't be watched right now."
    /// Why a watch didn't start: the computer's own sentence when it gave one, else a plain one.
    static func failureWords(_ error: Error) -> String {
        if error is ScreenNotOffered { return ScreenDisplaysModel.notOfferedWords }
        if let r = error as? ScreenRefused, !r.words.isEmpty { return r.words }
        return notWatchableWords
    }
    public static let watchOnlyWords = "You can watch this screen, but not control it from here right now."
    public static let notReachedWords = "That didn't reach your environment."

    /// Why a watch ended, in plain words; the computer's own sentence follows when it gave one.
    static func words(_ reason: TabEndReason, message: String?) -> String {
        let base: String
        switch reason {
        case .stopped: base = "Your environment stopped sharing its screen."
        case .closed: base = "Your environment stopped sharing its screen."
        case .failed: base = "Your environment couldn't keep sharing its screen."
        case .linkLost: base = "The connection to your environment was lost."
        case .broken: base = "Your environment sent something this phone couldn't show."
        }
        guard reason == .failed, let message, !message.isEmpty else { return base }
        return "\(base) It said: \(message)"
    }
}
