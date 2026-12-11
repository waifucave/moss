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
        /// The computer encoded the tab in a form an iPhone can't decode (VP8, when it has no hardware H.264 encoder).
        case unsupported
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
    /// Frames shown so far.
    public private(set) var framesShown = 0

    @ObservationIgnored public let video = TabVideoView()
    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var watch: TabWatching?
    @ObservationIgnored private let decoder = H264TabDecoder()
    /// Which start a run belongs to: a run of an earlier start (stopped, then started again) changes nothing.
    @ObservationIgnored private var generation = 0

    public init(tab: ViewableTab, client: EngineClient) {
        self.tab = tab; self.client = client
        if tab.width > 0, tab.height > 0 { size = CGSize(width: tab.width, height: tab.height) }
    }

    /// Starts watching (once). Safe to call again after `stop`.
    public func start() {
        guard task == nil else { return }
        state = .starting
        generation += 1
        let g = generation
        task = Task { [weak self] in await self?.run(g) }
    }

    /// Stops watching: the computer is told, the stream ends.
    public func stop() {
        generation += 1
        task?.cancel(); task = nil
        watch?.stop(); watch = nil
    }

    /// Watches again after an end or a failure.
    public func retry() {
        stop()
        picture = nil; showsVideo = false; framesShown = 0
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
        do { w = try await client.watchTab(id: tab.id) } catch {
            if g == generation { state = .failed("This tab can't be watched right now."); task = nil }
            return
        }
        guard g == generation else { w.stop(); return }
        watch = w
        relayed = w.relayed
        var codec: TabVideoCodec?
        while let piece = await w.nextPiece() {
            guard g == generation else { return }
            switch piece {
            case .config(let c, let width, let height, _):
                codec = c
                if c == .vp8 {
                    // No decoder for it on an iPhone, and none is added: said plainly, and the stream is let go.
                    state = .unsupported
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

    private func finish() { watch = nil; task = nil }

    private func show(codec: TabVideoCodec?, key: Bool, timestamp: Int64, data: Data, watch: TabWatching) async {
        switch codec {
        case .h264:
            let waiting = decoder.needsKey
            if let image = await decoder.decode(annexB: data, key: key, timestampUs: timestamp) {
                video.show(image, timestampUs: timestamp)
                shown()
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
            }
        case .vp8, nil:
            break
        }
    }

    private func shown() {
        framesShown += 1
        if state != .live { state = .live }
    }

    /// Said above the picture while the link is a slow relay.
    public static let relayWords = "Connected through a slow relay: video is not available"

    static func words(_ reason: TabEndReason) -> String {
        switch reason {
        case .stopped: return "The tab stopped being shared."
        case .closed: return "The tab was closed."
        case .failed: return "Your computer couldn't keep showing this tab."
        case .linkLost: return "The connection to your computer was lost."
        case .broken: return "Your computer sent something this phone couldn't show."
        }
    }
}
