import CoreGraphics
import Foundation

// What a watched computer offers beside its picture, and how the watch runs, in the desktop's own words
// (`packages/plugin-sdk/src/screen-viewer/numbers.ts`).

/// Something copied on one screen and pasted on the other. Its content is never logged and never shown.
public enum ScreenClip: Sendable, Equatable {
    case text(String)
    /// PNG.
    case picture(Data)
}

/// Which way the link to the watched computer runs.
public enum ScreenPath: String, Sendable { case lan, direct, relay }

/// Why there are no more pictures than there are (`ScreenLimit`).
public enum ScreenLimit: String, Sendable { case relay, shared, preview, encoder, link, busy, quiet }

/// An app there whose sound can be had: what the computer knows it by, and its name.
public struct SoundingApp: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public init(id: String, name: String) { self.id = id; self.name = name }
}

/// Whose sound is heard: everything the computer plays, whichever app is in front there, or one app.
public enum ScreenSoundSource: Sendable, Hashable { case all, front, app(SoundingApp) }

/// Whose sound can be had (`soundFrom`): the apps that play something there now. `gone`: the app this phone chose isn't open there, and nothing is heard.
public struct ScreenSoundOffer: Sendable, Equatable {
    public var apps: [SoundingApp]
    public var gone: Bool
    public init(apps: [SoundingApp], gone: Bool = false) { self.apps = apps; self.gone = gone }
}

/// What the computer offers and what is on its screen (`stats` on the control stream), said when it changes.
public struct ScreenSession: Sendable, Equatable {
    /// It can send what it plays.
    public var sound: Bool
    /// It can send the sound of one app, or of the one in front; nil: all of it or none.
    public var soundFrom: ScreenSoundOffer?
    /// It takes a paste and sends what is copied there.
    public var clip: Bool
    public var path: ScreenPath?
    public var limit: ScreenLimit?
    /// The pictures are of its lock screen.
    public var locked: Bool
    /// Another user's session is on that screen.
    public var otherUser: Bool
    public init(sound: Bool = false, clip: Bool = false, path: ScreenPath? = nil, limit: ScreenLimit? = nil, locked: Bool = false, otherUser: Bool = false, soundFrom: ScreenSoundOffer? = nil) {
        self.soundFrom = soundFrom; self.sound = sound; self.clip = clip; self.path = path; self.limit = limit; self.locked = locked; self.otherUser = otherUser
    }

    /// What to say when that screen doesn't show the person's desktop.
    public var words: String? {
        if otherUser { return "Another user is on that screen." }
        return locked ? "Locked. Type its password as you would there." : nil
    }
}

/// How the watch runs, as this phone sees it.
public struct ScreenNumbers: Sendable, Equatable {
    /// Pictures drawn in the last second.
    public var fps: Double
    /// The size they come in, in pixels.
    public var width: Int
    public var height: Int
    /// From an input to the first picture taken after it, drawn here, in milliseconds: the middle one of the last few.
    public var delayMs: Double?
    /// The time a picture took to decode, the last second's mean.
    public var decodeMs: Double?
    public var path: ScreenPath?
    public var limit: ScreenLimit?

    /// Nothing changes on that screen, so no pictures come: that is no fault.
    private var still: Bool { fps < 1 && (limit == nil || limit == .quiet) }

    /// "31 pictures a second · 45 ms · Direct".
    public var line: String {
        let shown = fps > 0 && fps < 10 ? (fps * 10).rounded() / 10 : fps.rounded()
        let number = shown == shown.rounded() ? String(Int(shown)) : String(shown)
        var parts = [still ? "Screen is still" : "\(number) \(shown == 1 ? "picture" : "pictures") a second"]
        if let delayMs { parts.append("\(Int(delayMs.rounded())) ms") }
        switch path {
        case .lan: parts.append("Same network")
        case .direct: parts.append("Direct")
        case .relay: parts.append("Through a relay")
        case nil: break
        }
        return parts.joined(separator: " · ")
    }

    /// Why it is no better, in one short sentence; nil when nothing holds it back.
    public var why: String? {
        guard !still else { return nil }
        switch limit {
        case .relay: return "Less detail: the connection goes through a relay"
        case .shared: return "Less detail: another device is watching through a relay"
        case .preview: return "Pictures only: this phone can't play the video"
        case .encoder: return "Still pictures: that environment can't make video"
        case .link: return "The connection is slow"
        case .busy: return "That environment is busy"
        case .quiet: return "Little is moving on the screen"
        case nil: return nil
        }
    }
}

/// Measures the watch. The delay is taken on the person's own presses: a mark follows one, the computer answers with the stream's time, and the first
/// picture stamped at or after it closes the measure. Times are in seconds.
struct ScreenMeter {
    static let markMax = 2.0, markEvery = 0.4, delaysKept = 7
    /// The first report for the logs after this many seconds of pictures, then one in every `reportEvery`.
    static let reportFirst = 5, reportEvery = 30

    private var countedAt: Double
    private var drawn = 0
    private var decoded = (n: 0, seconds: 0.0)
    private var counts = 0
    private var mark: (id: UInt32, sent: Double, at: Int64?)?
    private var marks: UInt32 = 0
    private var markedAt = -Double.infinity
    private var delays: [Double] = []

    init(now: Double) { countedAt = now }

    /// The person pressed something: the mark to send, once in a while and one at a time.
    mutating func pressed(now: Double) -> UInt32? {
        guard mark == nil, now - markedAt >= Self.markEvery else { return nil }
        marks += 1
        markedAt = now
        mark = (marks, now, nil)
        return marks
    }

    mutating func answered(id: UInt32, at: Int64) {
        if mark?.id == id { mark?.at = at }
    }

    /// A new stream has a new clock: a mark of the old one has no picture in it.
    mutating func newStream() { mark = nil }

    mutating func drew(timestamp: Int64, tookSeconds: Double, now: Double) {
        drawn += 1
        decoded = (decoded.n + 1, decoded.seconds + tookSeconds)
        guard let m = mark, let at = m.at, timestamp >= at else { return }
        mark = nil
        guard now - m.sent <= Self.markMax else { return }
        delays.append(now - m.sent)
        if delays.count > Self.delaysKept { delays.removeFirst() }
    }

    /// The figures since they were last taken, and whether the computers' logs want them now.
    mutating func count(now: Double, size: CGSize, session: ScreenSession?, relayed: Bool) -> (numbers: ScreenNumbers, report: Bool) {
        let seconds = max(0.001, now - countedAt)
        let n = ScreenNumbers(fps: Double(drawn) / seconds, width: Int(size.width), height: Int(size.height),
                              delayMs: delays.isEmpty ? nil : delays.sorted()[delays.count / 2] * 1000,
                              decodeMs: decoded.n == 0 ? nil : decoded.seconds / Double(decoded.n) * 1000,
                              path: session?.path ?? (relayed ? .relay : nil), limit: session?.limit ?? (relayed ? .relay : nil))
        countedAt = now
        drawn = 0
        decoded = (0, 0)
        if let m = mark, now - m.sent > Self.markMax { mark = nil }
        counts += 1
        return (n, counts == Self.reportFirst || counts % Self.reportEvery == 0)
    }
}

/// Where each piece of sound goes on the player's clock: right after the last, or a little ahead when there was a gap; nil: it came too late to stay near
/// the picture, and is left out. In seconds, as the desktop's.
struct SoundPlayhead {
    static let inHand = 0.08, lagMax = 0.35
    private var next = 0.0

    mutating func place(now: Double, seconds: Double) -> Double? {
        if next < now { next = now + Self.inHand }
        guard next <= now + Self.lagMax else { return nil }
        defer { next += seconds }
        return next
    }
}
