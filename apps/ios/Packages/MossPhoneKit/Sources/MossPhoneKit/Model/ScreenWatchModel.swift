import CoreImage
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
    /// Whom the screen is taken over from, a bot or a coding session; nil: it is a computer's own.
    @ObservationIgnored let from: ScreenWorker?

    public init(client: EngineClient, on: String? = nil, from: ScreenWorker? = nil) { self.client = client; self.on = on; self.from = from }

    /// It goes on with its screen.
    func giveBack() async {
        guard let from else { return }
        try? await client.giveBackScreen(from, on: on)
    }

    public func load() async {
        state = .loading
        do {
            let list = try await client.computerDisplays(on: on)
            away = list.away
            if list.displays.isEmpty {
                state = .empty(list.reason.map { phoneText("Your environment can't share its screen: {0}", $0) } ?? Self.noDisplayWords)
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

    /// What can't be done from elsewhere while no one is there, once the displays are known.
    public private(set) var away: [String] = []

    /// The displays once they are known, the main one first.
    public var displays: [ComputerDisplay] { if case .loaded(let all) = state { all } else { [] } }

    /// The live view of one display.
    public func watchModel(for display: ComputerDisplay) -> ScreenWatchModel { ScreenWatchModel(display: display, client: client, on: on, from: from) }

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

    /// A cursor shape's picture and hotspot; `scale` of the picture's pixels are a display point.
    public struct CursorShape: Equatable {
        public let image: UIImage
        public let hotspot: CGPoint
        public var scale: CGFloat = 1
        /// In display points.
        public var size: CGSize { CGSize(width: image.size.width * image.scale / scale, height: image.size.height * image.scale / scale) }
    }

    public let display: ComputerDisplay
    public private(set) var state: State = .starting
    /// The newest still picture; nil while the video view shows the stream.
    public private(set) var picture: UIImage?
    @ObservationIgnored private var lastVideoFrame: CVPixelBuffer?
    public private(set) var showsVideo = false
    /// The link goes through a slow relay: a smaller video (`relayWords` is shown).
    public private(set) var relayed = false
    public private(set) var framesShown = 0
    /// A picture can be seen. `framesShown` counts what was handed to the video layer, which shows its first one a moment later: until then the page is still opening.
    public private(set) var seen = false
    /// Touches put the pointer where the finger is, instead of moving it like a trackpad.
    public var directTouch = true { didSet { pointer.direct = directTouch } }
    /// What the person chose for it, kept on this phone; nil: they never did.
    static let touchKey = "moss.phone.screen.directTouch"
    static var chosenTouch: Bool? { UserDefaults.standard.object(forKey: touchKey) == nil ? nil : UserDefaults.standard.bool(forKey: touchKey) }
    /// The computer's pointer, in display points, once it said where; and its shape's picture, once it sent it.
    public private(set) var cursor: CGPoint?
    public private(set) var cursorShape: CursorShape?
    /// A plain line when input can't reach the computer (shown under the picture).
    public private(set) var controlNote: String?
    /// The computer's own sentence about the watch (input it can't carry out): the newest one, until the end or a retry.
    public private(set) var computerNotice: String?
    /// What the computer offers and what is on its screen; nil until it says so (an older one never does).
    public private(set) var session: ScreenSession?
    /// The person hears the computer. Off at every opening.
    public private(set) var hears = false
    /// A line about what the person just did, over the picture for a moment.
    public private(set) var said: String?
    /// How the watch runs, taken once a second.
    public private(set) var numbers: ScreenNumbers?
    /// The phone's idea of the pointer and the buttons it holds down.
    public private(set) var pointer: ScreenPointer
    /// The modifiers the person pressed over the keyboard: they are held for the next key, and then let go.
    public private(set) var heldForNext: Set<ScreenModifier> = []

    @ObservationIgnored public let video = TabVideoView()
    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var cursorTask: Task<Void, Never>?
    @ObservationIgnored private var watch: ScreenWatching?
    @ObservationIgnored private let decoder = StreamDecoder()
    /// What this phone names beyond H.264 Baseline. One that failed here isn't named again, however often this screen is opened anew.
    @ObservationIgnored var codecs: [ScreenCodec]?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var shapes: [String: CursorShape] = [:]
    @ObservationIgnored private var cursorShapeId: String?
    /// Hardware keys held down (their codes and the flags they went down with): let go when the keys are cancelled or the view goes.
    @ObservationIgnored private var keysHeld: [UInt16: [ScreenModifier]] = [:]
    /// The sound is wanted again as soon as it can be: the app was away, or another display of the same computer is shown.
    @ObservationIgnored public var wantsSound = false
    /// Whose sound it is while it is heard: everything at every opening. It holds for this watch, and goes along to another display of the same computer.
    public var soundSource = ScreenSoundSource.all
    @ObservationIgnored private var resting = false
    @ObservationIgnored private var speaker: (any ScreenSounding)?
    /// Which turning on of the sound a word about it belongs to.
    @ObservationIgnored private var soundTurn = 0
    @ObservationIgnored private var soundTask: Task<Void, Never>?
    @ObservationIgnored private var countTask: Task<Void, Never>?
    @ObservationIgnored private var saidTask: Task<Void, Never>?
    @ObservationIgnored private var copyTask: Task<Void, Never>?
    @ObservationIgnored private var takesCopies = false
    @ObservationIgnored private var meter = ScreenMeter(now: 0)
    @ObservationIgnored private var streamSize = CGSize.zero
    /// What plays the sound, and where a copy goes (tests set their own).
    @ObservationIgnored var makeSpeaker: (@escaping @Sendable (ScreenSoundChange) -> Void) -> any ScreenSounding = { ScreenSpeaker(changed: $0) }
    @ObservationIgnored var putOnClipboard: (ScreenClip) -> Void = { ScreenClipboard.put($0) }
    /// How long a copy may take to arrive before it is said that none did.
    @ObservationIgnored var copyWait = Duration.seconds(5)
    /// The clock double clicks are measured on (tests set it).
    @ObservationIgnored var now: () -> Double = { ProcessInfo.processInfo.systemUptime }

    /// Another environment than the one this phone is connected to, by its name.
    @ObservationIgnored let on: String?
    /// Whom the screen is taken over from: it stops before the first picture shows.
    @ObservationIgnored let from: ScreenWorker?

    public init(display: ComputerDisplay, client: EngineClient, on: String? = nil, from: ScreenWorker? = nil) {
        self.display = display; self.client = client; self.on = on; self.from = from
        pointer = ScreenPointer(display: display.size)
        pointer.direct = directTouch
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
        // Its last figures go to the logs with it.
        if let numbers, session != nil, state == .live { watch?.report(numbers) }
        wantsSound = false
        soundSource = .all
        quiet()
        for t in [soundTask, countTask, copyTask, saidTask] { t?.cancel() }
        soundTask = nil; countTask = nil; copyTask = nil; saidTask = nil
        lastVideoFrame = nil
        said = nil; session = nil; numbers = nil
        let w = watch; watch = nil
        guard let w else { return }
        for input in letGoOfEverything() { try? w.sendInput(input) }
        w.stop()
    }

    /// Watches again after an end or a failure.
    public func retry() {
        stop()
        picture = nil; showsVideo = false; framesShown = 0; seen = false; controlNote = nil; computerNotice = nil
        start()
    }

    /// The app came back to the front: the decoder's session may be gone, so it is dropped and a keyframe is asked for.
    public func resume() {
        resting = false
        decoder.reset()
        watch?.requestKeyframe()
        hearIfWanted()
    }

    /// The app left the front. A key or button can come up in another app, where we won't hear it.
    public func rest() {
        resting = true
        send(letGoOfEverything())
        guard hears else { return }
        setSound(false)
        wantsSound = true
    }

    /// The input can reach the computer.
    public var canControl: Bool { state == .live && watch?.canControl == true }

    // MARK: The sound

    /// There is something to hear: the computer can send what it plays.
    public var canHear: Bool { state == .live && session?.sound == true }

    /// Hears the computer, or no longer. The phone's own sound is touched only here, on the person's press.
    public func setSound(_ on: Bool) {
        wantsSound = false
        guard on != hears else { return }
        guard on else {
            watch?.setSound(false)
            quiet()
            return
        }
        guard canHear, let watch else { return }
        // The computer doesn't offer that (yet): then nothing is heard, and not everything in its place.
        guard soundSource == .all || canChooseSound else { wantsSound = true; return }
        soundTurn += 1
        let turn = soundTurn
        speaker = makeSpeaker { [weak self] change in Task { @MainActor in self?.soundChanged(change, turn: turn) } }
        hears = true
        ask(watch)
    }

    /// The computer can send one app's sound alone.
    public var canChooseSound: Bool { canHear && session?.soundFrom != nil }

    /// The app that was chosen isn't open there: it is silent until it is opened again.
    public var soundGone: Bool {
        guard hears, case .app = soundSource else { return false }
        return session?.soundFrom?.gone == true
    }

    /// The apps to choose from: those that play something there now, and the chosen one, whatever it does.
    public var soundApps: [SoundingApp] {
        let playing = session?.soundFrom?.apps ?? []
        guard case .app(let chosen) = soundSource, !playing.contains(where: { $0.id == chosen.id }) else { return playing }
        return playing + [chosen]
    }

    /// Hears that from now on; nil: nothing.
    public func choose(_ source: ScreenSoundSource?) {
        guard let source else { return setSound(false) }
        guard canChooseSound else { return }
        if source != soundSource { soundSource = source; session?.soundFrom?.gone = false } else if hears { return }
        if hears, let watch { ask(watch) } else { setSound(true) }
    }

    private func ask(_ watch: ScreenWatching) {
        switch soundSource {
        case .all: watch.setSound(true)
        case .front: watch.hear(nil)
        case .app(let app): watch.hear(app.id)
        }
    }

    /// What the sound switch says: whose sound it is, or none.
    public var soundWords: String {
        guard hears else { return phoneText("Off") }
        switch soundSource {
        case .all: return phoneText("On")
        case .front: return phoneText("App in front")
        case .app(let app): return soundGone ? phoneText("{0} isn't open", app.name) : app.name
        }
    }

    private func soundChanged(_ change: ScreenSoundChange, turn: Int) {
        guard hears, turn == soundTurn else { return }
        switch change {
        // Nothing is sent for nobody while a call has the phone.
        case .held: watch?.setSound(false)
        case .back: if let watch { ask(watch) }
        case .gone: setSound(false)
        case .refused:
            setSound(false)
            say(Self.noSoundWords)
        }
    }

    private func hearIfWanted() {
        if !resting, wantsSound, canHear { setSound(true) }
    }

    /// The phone's sound is given back.
    private func quiet() {
        speaker?.close(); speaker = nil
        hears = false
    }

    // MARK: Copy and paste

    /// The computer takes a paste and sends what is copied there, and the person is working on it.
    public var canShareClipboard: Bool { canControl && session?.clip == true }

    /// Copies what is marked there: the computer's own copy keys, and what it then sends goes on the clipboard here. A Windows or Linux computer gets
    /// Ctrl+Insert, which copies as Ctrl+C does and never stops a program in a terminal.
    public func copy() {
        guard canShareClipboard else { return }
        let pc = display.os?.isPc == true
        press(plain: pc ? ScreenKeys.insert : ScreenKeys.c, flags: [pc ? .control : .command])
        copyTask?.cancel()
        let wait = copyWait
        copyTask = Task { [weak self] in
            try? await Task.sleep(for: wait)
            guard !Task.isCancelled, let self else { return }
            self.copyTask = nil
            self.say(Self.nothingCopiedWords)
        }
    }

    /// Pastes something there: on its clipboard first, then its paste keys. Nil: there was nothing the phone could read.
    public func paste(_ clip: ScreenClip?) {
        guard canShareClipboard, let watch else { return }
        guard let clip else { return say(Self.nothingToPasteWords) }
        do { try watch.paste(clip) } catch let why as ScreenRefused where !why.words.isEmpty { return say(why.words) } catch { return say(Self.notReachedWords) }
        pasteKeys()
    }

    /// The paste keys alone: what is on the computer's own clipboard.
    public func pasteKeys() { press(plain: ScreenKeys.v, flags: [display.os?.isPc == true ? .control : .command]) }

    var fanActions: [ScreenFanAct] {
        guard canControl, session?.otherUser != true else { return [] }
        if session?.locked == true { return [.keyboard] }
        return ScreenFanAct.allCases.filter { action in
            switch action {
            case .copy, .paste: canShareClipboard
            case .screenshot: framesShown > 0
            default: true
            }
        }
    }

    /// The display reports the OS, not the desktop. On Linux, GNOME's Super opens Activities for both windows and typing to search.
    func shortcut(_ action: ScreenFanAct) {
        guard fanActions.contains(action) else { return }
        switch (action, display.os ?? .macos) {
        case (.search, .macos): press(plain: ScreenKeys.space, flags: [.command])
        case (.windows, .macos): press(plain: ScreenKeys.up, flags: [.control])
        case (.search, .windows): press(plain: 1, flags: [.command]) // Win-S
        case (.windows, .windows): press(plain: ScreenKeys.tab, flags: [.command])
        case (.search, .linux), (.windows, .linux): press(plain: 55, flags: [])
        case (.undo, let os): press(plain: 6, flags: [os.isPc ? .control : .command]) // Z
        default: break
        }
    }

    func screenshot() -> UIImage? {
        guard fanActions.contains(.screenshot) else { return nil }
        if !showsVideo { return picture }
        guard let lastVideoFrame else { return nil }
        let image = CIImage(cvPixelBuffer: lastVideoFrame)
        return CIContext().createCGImage(image, from: image.extent).map { UIImage(cgImage: $0) }
    }

    /// A key with modifiers of its own, whatever is held for the next one.
    private func press(plain code: UInt16, flags: [ScreenModifier]) {
        send([.keyDown(code: code, flags: flags), .keyUp(code: code, flags: flags)])
    }

    private func say(_ words: String, for time: Duration = .seconds(6)) {
        said = words
        saidTask?.cancel()
        saidTask = Task { [weak self] in
            try? await Task.sleep(for: time)
            if !Task.isCancelled { self?.said = nil }
        }
    }

    // MARK: Input

    private func send(_ inputs: [ScreenInput]) {
        // A screen that can only be watched takes no input (the line under the picture says so).
        guard !inputs.isEmpty, let w = watch, w.canControl else { return }
        do {
            for input in inputs { try w.sendInput(input) }
        } catch {
            controlNote = Self.notReachedWords
            return
        }
        // What an answer in the picture can be measured by; only for a computer that knows the mark.
        if session != nil, inputs.contains(where: \.asksForAPicture), let id = meter.pressed(now: now()) { w.mark(id) }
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
        case .shape(let id, let png, let hotspot, let scale):
            guard let image = UIImage(data: png), scale > 0 else { return }
            if shapes.count >= 64, shapes[id] == nil { shapes.removeAll() }
            shapes[id] = CursorShape(image: image, hotspot: hotspot, scale: scale)
            if cursorShapeId == id { cursorShape = shapes[id] }
        case .cursor(let x, let y, let shapeId):
            let p = CGPoint(x: x, y: y)
            if cursor != p { cursor = p }
            if cursorShapeId != shapeId {
                cursorShapeId = shapeId
                cursorShape = shapes[shapeId]
            }
            pointer.follow(p)
        case .notice(let text, let brief):
            if brief {
                // About the copy he just asked for: it is the answer.
                copyTask?.cancel(); copyTask = nil
                if !text.isEmpty { say(text) }
            } else { computerNotice = text.isEmpty ? nil : text }
        case .session(let now):
            session = now
            if let path = now.path { relayed = path == .relay }
            if now.clip, !takesCopies { takesCopies = true; watch?.takeCopies() }
            if hears, !now.sound || (soundSource != .all && now.soundFrom == nil) { setSound(false); wantsSound = true }
            hearIfWanted()
        case .mark(let id, let at):
            meter.answered(id: id, at: at)
        case .copied(let clip):
            copyTask?.cancel(); copyTask = nil
            putOnClipboard(clip)
            say(Self.copiedWords, for: .seconds(2))
        }
    }

    // MARK: The stream

    private func run(_ g: Int) async {
        let w: ScreenWatching
        if codecs == nil { codecs = await Task.detached(priority: .userInitiated) { ScreenCodec.here }.value }
        guard g == generation else { return }
        do { w = try await client.watchScreen(display: display.id, codecs: codecs ?? [], on: on) } catch {
            if g == generation {
                state = .failed(Self.failureWords(error))
                task = nil
            }
            return
        }
        guard g == generation else { w.stop(); return }
        if let from {
            do { try await w.takeFrom(from) } catch {
                w.stop()
                if g == generation { state = .failed(Self.failureWords(error)); task = nil }
                return
            }
            guard g == generation else { w.stop(); return }
        }
        watch = w
        relayed = w.relayed
        session = nil; numbers = nil; takesCopies = false
        meter = ScreenMeter(now: now())
        soundTask = Task { [weak self] in
            while let packet = await w.nextSound() {
                guard let self, g == self.generation else { return }
                self.speaker?.packet(packet)
            }
        }
        countTask = Task { [weak self] in
            while true {
                try? await Task.sleep(for: .seconds(1))
                guard let self, g == self.generation, !Task.isCancelled else { return }
                self.count()
            }
        }
        if !w.canControl { controlNote = Self.watchOnlyWords }
        cursorTask = Task { [weak self] in
            while let e = await w.nextCursorEvent() {
                guard let self, g == self.generation else { return }
                self.apply(e)
            }
        }
        var codec: TabVideoCodec?
        var better: ScreenCodec?
        // The computer was asked for another video: what still comes of this one is answered, and nothing more.
        var another = false
        while let piece = await w.nextPiece() {
            guard g == generation else { return }
            switch piece {
            case .config(let c, let width, let height, let string):
                // Video after video (the picture's size, or the video itself, is another one now): the last picture stays until the new stream's first.
                let goesOn = showsVideo && (codec == .h264 || codec == .hevc)
                codec = c
                better = ScreenCodec.of(c, string)
                another = false
                relayed = w.relayed
                streamSize = CGSize(width: width, height: height)
                meter.newStream()
                if c == .vp8 {
                    state = .failed("This phone can't show the video your environment sends. Try again, or update MOSS on the environment.")
                    w.stop(); finish()
                    return
                }
                // The computer may switch from video to stills while watching (a link fell back to a relay): a new config.
                showsVideo = c == .h264 || c == .hevc
                if !showsVideo || !goesOn { lastVideoFrame = nil }
                if showsVideo {
                    if !goesOn { video.clear() }
                    decoder.reset()
                }
            case .frame(let key, let timestamp, let data):
                if !another { await show(codec: codec, key: key, timestamp: timestamp, data: data, watch: w) }
                w.ack(timestamp: timestamp)
                // (In the background iOS gives no app a decoder: that says nothing about the video.)
                if !another, let failed = better, decoder.cantDecode, g == generation, UIApplication.shared.applicationState != .background {
                    another = true
                    codecs?.removeAll { $0 == failed }
                    do { try await w.nameCodecs(codecs ?? []) } catch {
                        guard g == generation else { return }
                        state = .failed(Self.failureWords(error))
                        w.stop(); finish()
                        return
                    }
                }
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
        computerNotice = nil; session = nil; numbers = nil
        cursorTask?.cancel(); cursorTask = nil
        soundTask?.cancel(); soundTask = nil
        countTask?.cancel(); countTask = nil
        copyTask?.cancel(); copyTask = nil
        wantsSound = false
        quiet()
        // The computer lets go of what was held when the watch ends; the phone forgets it too.
        _ = pointer.releaseAll()
        keysHeld = [:]
    }

    /// The figures of the last second (the watch's own clock calls it; a test may).
    func count() {
        guard state == .live else { return }
        let (n, report) = meter.count(now: now(), size: streamSize, session: session, relayed: relayed)
        if numbers != n { numbers = n }
        if report, session != nil { watch?.report(n) }
    }

    private func show(codec: TabVideoCodec?, key: Bool, timestamp: Int64, data: Data, watch: ScreenWatching) async {
        let began = now()
        switch codec {
        case .h264, .hevc:
            let waiting = decoder.needsKey
            if let image = await decoder.decode(annexB: data, key: key, timestampUs: timestamp, hevc: codec == .hevc) {
                lastVideoFrame = image
                video.show(image, timestampUs: timestamp)
                shown(timestamp, since: began)
                if framesShown == 1 { video.whenSeen { [weak self, generation] in if self?.generation == generation { self?.seen = true } } }
            } else if !waiting || key {
                watch.requestKeyframe()
            }
        case .jpeg:
            let image = await Task.detached(priority: .userInitiated) { UIImage(data: data) }.value
            if let image {
                picture = image
                shown(timestamp, since: began)
                seen = true
            }
        case .vp8, nil:
            break
        }
    }

    private func shown(_ timestamp: Int64, since began: Double) {
        meter.drew(timestamp: timestamp, tookSeconds: now() - began, now: now())
        framesShown += 1
        if state != .live { state = .live; hearIfWanted() }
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
    /// Under the picture while touches and keys go to the computer, as beside the desktop's.
    public static let inControlWords = "You're in control"
    static let copiedWords = "Copied"
    static let nothingCopiedWords = "Nothing came from there. Is something marked?"
    static let nothingToPasteWords = "Only text and pictures can be pasted there."
    static let noSoundWords = "This phone can't play it right now. A call may have its sound."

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
