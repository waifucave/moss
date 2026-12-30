import Foundation
import Observation
import UIKit

/// Watching one tab a bot or a coding session drives on the person's computer: it asks the computer for the stream, takes
/// each frame (a picture, or video it decodes), shows it, and acknowledges it: shown or dropped, in order, or the
/// computer stops sending ahead. Only watching: nothing here sends input to the tab.
@MainActor @Observable
public final class TabWatchModel {
    public enum State: Equatable, Sendable {
        case starting
        case live
        /// The watch ended: the words to show.
        case ended(String)
        /// It didn't start: the words to show.
        case failed(String)
    }

    public let tab: ViewableTab
    public private(set) var state: State = .starting
    /// The newest picture of a stream of pictures (JPEG); nil while the video view shows the stream.
    public private(set) var picture: UIImage?
    /// The stream is video: the view of `video` shows it.
    public private(set) var showsVideo = false
    /// The shown picture's size in points of the computer's viewport, once known.
    public private(set) var size: CGSize?
    /// The link goes through a slow relay: the computer sends pictures at a low rate, no video.
    public private(set) var relayed = false
    /// The person holds the tab: the bot waits, and touches and typing go to the tab.
    public private(set) var held = false
    /// A plain line about taking over that didn't work (shown under the picture).
    public private(set) var controlNote: String?
    /// The computer's sentence when the page isn't taking the person's input: shown briefly, gone at the next input or after
    /// a few seconds. The tab stays held; the person can try again or give it back.
    public private(set) var inputNote: String?
    @ObservationIgnored private var inputNoteTask: Task<Void, Never>?
    /// How long the sentence stays.
    public static let inputNoteSeconds = 5
    /// Frames shown so far.
    public private(set) var framesShown = 0
    /// A picture can be seen: the video layer shows its first one a moment after it was handed over.
    public private(set) var seen = false

    @ObservationIgnored public let video = TabVideoView()
    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var watch: TabWatching?
    @ObservationIgnored private let decoder = H264TabDecoder()
    /// Which start a run belongs to: a run of an earlier start (stopped, then started again) changes nothing.
    @ObservationIgnored private var generation = 0

    /// Another environment than the one this phone is connected to, by its name.
    @ObservationIgnored let on: String?

    /// Puts what the person pointed at into their message; none where there is no message box. False: it has no room for it.
    @ObservationIgnored private let into: ((PointedPart) async throws -> Bool)?

    public convenience init(tab: ViewableTab, client: EngineClient, on: String? = nil) { self.init(tab: tab, client: client, on: on, into: nil) }
    init(tab: ViewableTab, client: EngineClient, on: String?, into: ((PointedPart) async throws -> Bool)?) {
        self.tab = tab; self.client = client; self.on = on; self.into = into
        if tab.width > 0, tab.height > 0 { size = CGSize(width: tab.width, height: tab.height) }
    }

    /// Starts watching (once). Safe to call again after `stop`.
    public func start() {
        guard task == nil else { return }
        state = .starting
        generation += 1
        let g = generation
        task = Task { [weak self] in await self?.run(g) }
        if offered == nil {
            Task { [weak self, client] in
                let features = (try? await client.phoneControls())?.features
                self?.offered = features.map(Set.init)
            }
        }
    }

    // MARK: Pointing at a part of the page, and the page's size

    /// What the environment offers, once it said so.
    private var offered: Set<String>?
    var canPoint: Bool { into != nil && state == .live && offered?.contains("browserPoint") == true }
    /// The picture of the page the person points in, while they do.
    private(set) var pointing: PageReading?
    private(set) var chosen: PageChoice?
    private(set) var pointBusy = false
    private(set) var pointNote: String?

    func startPointing() async {
        guard canPoint, !pointBusy else { return }
        pointBusy = true; pointNote = nil; chosen = nil
        defer { pointBusy = false }
        let g = generation
        do {
            let page = try await client.pointAt(tab: tab.id, on: on)
            if g == generation, state == .live { pointing = page }
        } catch { if g == generation { pointNote = "The page couldn't be read. Try again." } }
    }
    func choose(_ what: PageChoice) { if !pointBusy { chosen = what; pointNote = nil } }
    /// The next part, or the one before (an attached keyboard's arrows).
    func step(_ by: Int) {
        guard let count = pointing?.parts.count, count > 0 else { return }
        if case .part(let i) = chosen { choose(.part((i + by + count) % count)) } else { choose(.part(0)) }
    }
    func stopPointing() { pointing = nil; chosen = nil; pointNote = nil }

    /// The chosen part goes into the message, as a picture and the page's words about it. True: it is there.
    func addPointed() async -> Bool {
        guard let page = pointing, let chosen, let at = page.place(of: chosen), let into, !pointBusy else { return false }
        pointBusy = true; pointNote = nil
        defer { pointBusy = false }
        let part = page.part(of: chosen), g = generation
        do {
            let said = try await client.pointed(tab: tab.id, at: chosen, on: on)
            let cut = await Task.detached(priority: .userInitiated) { page.cutOut(part == nil ? at : page.around(at)) }.value
            guard let cut else { throw SessionPanelUnavailable() }
            guard g == generation, pointing == page else { return false }
            let there = try await into(PointedPart(picture: cut, file: phoneText("What the page says.txt"), words: page.wordsFile(part, at: at, said: said)))
            if there { stopPointing() } else { pointNote = "Your message has no room for this. Send it first." }
            return there
        } catch is PointedNotTaken { if pointing == page { pointNote = "This session’s agent takes no pictures or files." } }
        catch { if pointing == page { pointNote = "This part couldn't be read. Choose it again." } }
        return false
    }

    var canResize: Bool { state == .live && offered?.contains("browserDevice") == true }
    /// What the page is shown as; nil: as its environment has it.
    private(set) var device: PageDevice?
    func show(_ wanted: PageDevice?) async {
        guard let w = watch, wanted != device else { return }
        let had = device
        device = wanted; controlNote = nil
        // The picture the person points in is of the page as it was.
        stopPointing()
        do { try await client.showPage(tab: tab.id, stream: w.stream, as: wanted, on: on) } catch {
            guard watch === w, device == wanted else { return }
            device = had; controlNote = "Couldn't change the page's size."
        }
    }
    /// A size the person typed; one that can't be is said, and the page stays as it is.
    func show(_ width: String, _ height: String) async {
        guard let device else { return }
        guard let size = device.sized(width, height) else {
            controlNote = phoneText("Each side is between {0} and {1}.", PageDevice.side.lowerBound, PageDevice.side.upperBound)
            return
        }
        await show(size)
    }
    /// Another watch of the same page shows it as the person chose before.
    private func showAgain(_ w: TabWatching) {
        guard let device else { return }
        Task { [weak self, client, tab, on] in
            do { try await client.showPage(tab: tab.id, stream: w.stream, as: device, on: on) }
            catch { if let self, self.watch === w, self.device == device { self.device = nil } }
        }
    }

    /// Stops watching: a tab held from here is given back first, the computer is told, the stream ends.
    public func stop() {
        generation += 1
        task?.cancel(); task = nil
        let w = watch; watch = nil
        let wasHeld = held; held = false
        stopPointing()
        guard let w else { return }
        if wasHeld {
            // Leaving the screen gives the tab back: what was typed is written first, then the bot goes on.
            Task { try? await w.giveBack(); w.stop() }
        } else {
            w.stop()
        }
    }

    // MARK: Taking over

    /// The tab can be taken over: it is being shown, and not already held.
    public var canTakeOver: Bool { state == .live && !held && watch != nil }

    /// Taking over: the bot pauses until the person gives the tab back.
    public func takeOver() async {
        guard let w = watch, !held, state == .live else { return }
        controlNote = nil
        let g = generation
        do {
            try await w.take()
            // The watch ended or the screen was left while the computer was answering: the tab is not ours to hold any more,
            // so it is given back at once (nothing else would).
            guard g == generation, watch === w else {
                try? await w.giveBack()
                return
            }
            held = true
        } catch {
            controlNote = "This tab can't be taken over right now."
        }
    }

    /// Giving back: the bot goes on.
    public func giveBack() async {
        guard let w = watch, held else { return }
        held = false
        do { try await w.giveBack() } catch { controlNote = "Your environment didn't hear that the tab was given back." }
    }

    private func showInputNote(_ text: String) {
        inputNote = text
        inputNoteTask?.cancel()
        inputNoteTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.inputNoteSeconds))
            if !Task.isCancelled { self?.inputNote = nil }
        }
    }

    /// The person's next input is taken: the sentence goes.
    private func clearInputNote() {
        guard inputNote != nil else { return }
        inputNote = nil
        inputNoteTask?.cancel(); inputNoteTask = nil
    }

    /// The point on the picture (in the touch surface's points) as the tab's own point: scaled to the stream config's width
    /// and height (the tab's CSS pixels), and kept inside the tab.
    func tabPoint(_ p: CGPoint, in surface: CGSize) -> (x: Double, y: Double)? {
        guard let s = size, surface.width > 0, surface.height > 0 else { return nil }
        let x = min(max(Double(p.x / surface.width) * Double(s.width), 0), Double(s.width))
        let y = min(max(Double(p.y / surface.height) * Double(s.height), 0), Double(s.height))
        return (x, y)
    }

    /// A touch on the picture while the tab is held: a tap is a press and a release, a drag a stream of moves between
    /// them, a two-finger pan the wheel. Nothing is sent unless the tab is held.
    public func handle(_ g: TabGesture, in surface: CGSize) {
        guard held, let w = watch else { return }
        clearInputNote()
        func send(_ e: TabInput) { do { try w.sendInput(e) } catch { controlNote = "That didn't reach the tab." } }
        switch g {
        case .tap(let p):
            guard let t = tabPoint(p, in: surface) else { return }
            send(.mouse(.down, x: t.x, y: t.y, clicks: 1))
            send(.mouse(.up, x: t.x, y: t.y, clicks: 1))
        case .dragBegan(let p):
            guard let t = tabPoint(p, in: surface) else { return }
            send(.mouse(.move, x: t.x, y: t.y, clicks: nil))
            send(.mouse(.down, x: t.x, y: t.y, clicks: 1))
        case .dragMoved(let p):
            guard let t = tabPoint(p, in: surface) else { return }
            send(.mouse(.move, x: t.x, y: t.y, clicks: nil))
        case .dragEnded(let p):
            guard let t = tabPoint(p, in: surface) else { return }
            send(.mouse(.move, x: t.x, y: t.y, clicks: nil))
            send(.mouse(.up, x: t.x, y: t.y, clicks: 1))
        case .scroll(let p, let dx, let dy):
            guard let t = tabPoint(p, in: surface), let s = size else { return }
            // The engine's sign is the fingers' own: dragged up (negative) the page scrolls down. In the tab's own pixels.
            let k = surface.width > 0 ? Double(s.width) / Double(surface.width) : 1
            send(.wheel(x: t.x, y: t.y, dx: dx * k, dy: dy * k))
        }
    }

    /// Text from the system keyboard while the tab is held.
    public func type(_ text: String) {
        guard held, let w = watch, !text.isEmpty else { return }
        clearInputNote()
        // Return is a key, not text.
        if text == "\n" { pressReturn(); return }
        do { try w.sendInput(.ime(text)) } catch { controlNote = "That didn't reach the tab." }
    }
    public func pressReturn() { press("Enter") }
    public func pressBackspace() { press("Backspace") }
    private func press(_ key: String) {
        guard held, let w = watch else { return }
        clearInputNote()
        do {
            try w.sendInput(.key(.down, key: key))
            try w.sendInput(.key(.up, key: key))
        } catch { controlNote = "That didn't reach the tab." }
    }

    /// Watches again after an end or a failure.
    public func retry() {
        stop()
        picture = nil; showsVideo = false; framesShown = 0; seen = false
        start()
    }

    /// The app came back to the front: the decoder's session may be gone, so it is dropped, and the computer is asked for a
    /// keyframe to start again from.
    public func resume() {
        decoder.reset()
        watch?.requestKeyframe()
    }

    private func run(_ g: Int) async {
        let w: TabWatching
        do { w = try await client.watchTab(id: tab.id, on: on) } catch {
            if g == generation { state = .failed("This tab can't be watched right now."); task = nil }
            return
        }
        guard g == generation else { w.stop(); return }
        watch = w
        relayed = w.relayed
        showAgain(w)
        var codec: TabVideoCodec?
        while let piece = await w.nextPiece() {
            guard g == generation else { return }
            switch piece {
            case .config(let c, let width, let height, _):
                codec = c
                if c == .vp8 {
                    // No decoder for it on an iPhone, and none is added: only an older MOSS sends it.
                    state = .failed(phoneText("Update MOSS on {0} to watch this here.", tab.computer))
                    w.stop(); finish()
                    return
                }
                if width > 0, height > 0 { size = CGSize(width: width, height: height) }
                showsVideo = c == .h264
                if c == .h264 { video.clear() }
            case .frame(let key, let timestamp, let data):
                await show(codec: codec, key: key, timestamp: timestamp, data: data, watch: w)
                // Shown or dropped, it is answered: the computer sends no more than a few frames ahead of these.
                w.ack(timestamp: timestamp)
            case .inputFailed(let message, _):
                // The computer's own sentence, whatever its code: shown while the tab is held.
                if held { showInputNote(message) }
            case .ended(let reason, _):
                state = .ended(Self.words(reason))
                finish()
                return
            }
        }
        guard g == generation else { return }
        if state == .live || state == .starting { state = .ended(Self.words(.linkLost)) }
        finish()
    }

    private func finish() { stopPointing(); watch = nil; task = nil; held = false; inputNote = nil; inputNoteTask?.cancel() }

    private func show(codec: TabVideoCodec?, key: Bool, timestamp: Int64, data: Data, watch: TabWatching) async {
        switch codec {
        case .h264:
            let waiting = decoder.needsKey
            if let image = await decoder.decode(annexB: data, key: key, timestampUs: timestamp) {
                video.show(image, timestampUs: timestamp)
                shown()
                if framesShown == 1 { video.whenSeen { [weak self, generation] in if self?.generation == generation { self?.seen = true } } }
            } else if !waiting || key {
                // A frame the decoder lost, or a keyframe it couldn't use: the computer is asked for another (a delta
                // frame that merely waits for the first keyframe is not a loss).
                watch.requestKeyframe()
            }
        case .jpeg:
            let image = await Task.detached(priority: .userInitiated) { UIImage(data: data) }.value
            if let image {
                picture = image
                shown()
                seen = true
            }
        case .vp8, nil:
            break
        }
    }

    private func shown() {
        framesShown += 1
        if state != .live { state = .live }
    }

    /// Said while the person holds the tab.
    public static let holdingWords = PhoneBrowserModel.holdingWords

    /// Said above the picture while the link is a slow relay.
    public static let relayWords = "Connected through a slow relay: video is not available"

    static func words(_ reason: TabEndReason) -> String {
        switch reason {
        case .stopped: return "The tab stopped being shared."
        case .closed: return "The tab was closed."
        case .failed: return "Your environment couldn't keep showing this tab."
        case .linkLost: return "The connection to your environment was lost."
        case .broken: return "Your environment sent something this phone couldn't show."
        }
    }
}
