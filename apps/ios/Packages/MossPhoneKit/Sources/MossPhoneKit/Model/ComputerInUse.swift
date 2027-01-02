import Observation
import OSLog
import UIKit

private let steps = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.waifucave.moss.phone", category: "screen")

/// The computer a bot or a coding session uses now, which its thinking bubble closes round (`AroundScreen`): what the environments tell of it (`screen.works`,
/// `screen_work_changed`), and the newest picture it took there, asked for only while the bubble is looked at.
@MainActor @Observable
final class ComputerInUse {
    /// What it does there; nil: it uses none.
    private(set) var now: ScreenWork? {
        willSet { if (newValue != nil) != uses || (newValue?.taken != nil) != held { changes() } }
        didSet {
            if uses != (now != nil) { uses = now != nil }
            if held != (now?.taken != nil) { held = now?.taken != nil }
        }
    }
    /// The newest picture, kept while no newer one came.
    private(set) var image: UIImage? {
        willSet { if Self.ratio(newValue) != shape { changes() } }
        didSet { let new = Self.ratio(image); if new != shape { shape = new } }
    }
    private static func ratio(_ image: UIImage?) -> CGFloat? { image.map { $0.size.width / max(1, $0.size.height) } }
    /// Whether it uses one, and its picture's width by its height: what the conversation goes by, which isn't drawn anew for each picture.
    private(set) var uses = false
    /// Somebody has control of it: the bot waits.
    private(set) var held = false
    private(set) var shape: CGFloat?
    /// Said just before the screen comes or goes, or somebody takes it: the bubbles make room for it.
    @ObservationIgnored var changes: () -> Void = {}

    @ObservationIgnored let worker: ScreenWorker
    @ObservationIgnored private let client: any EngineClient
    /// It may be at work on two environments at once: the one this phone has in hand, else the one that is shown until it ends there, then the next.
    @ObservationIgnored private var works: [ScreenWork] = []
    @ObservationIgnored private var number: UInt64?
    @ObservationIgnored private var heard = 0
    /// For the log: since when there is a picture to ask for while the card has none, when it was asked for first, and how often that failed.
    @ObservationIgnored private var first: (told: ContinuousClock.Instant, asked: ContinuousClock.Instant?, failed: Int)?
    /// Between two looks: the first picture ends it at once.
    @ObservationIgnored private var pause: Task<Void, Never>?

    init(worker: ScreenWorker, client: any EngineClient) { self.worker = worker; self.client = client }

    /// Asked when the conversation opens and after every gap in the events. What is heard while it is asked is newer: then it is asked again.
    func list() async {
        for _ in 0..<3 {
            let before = heard
            // An older environment doesn't know the call: no card. One that can't be reached now says so after it is there again.
            guard let all = try? await client.screenWorks() else { return }
            if before == heard { return show(all.filter { $0.worker == worker }) }
        }
    }

    func changed(_ whose: ScreenWorker, computer: String, _ work: ScreenWork?) {
        guard whose == worker else { return }
        heard += 1
        var next = works
        let at = next.firstIndex { $0.computer == computer }
        if let work { if let at { next[at] = work } else { next.append(work) } } else if let at { next.remove(at: at) }
        show(next)
    }

    private func show(_ all: [ScreenWork]) {
        works = all
        let next = all.first { $0.taken?.mine == true } ?? all.first { $0.computer == now?.computer } ?? all.first
        // Another environment's pictures have numbers of their own. One that isn't there any more has none.
        if next?.computer != now?.computer || next?.picture == nil { image = nil; number = nil }
        if next != now { now = next }
        if image != nil || now?.picture == nil { first = nil } else if first == nil { first = (.now, nil, 0); pause?.cancel() }
    }

    /// One picture a second at most, and only a new one; the first as soon as there is one.
    func look() async {
        while !Task.isCancelled {
            var wait = Duration.seconds(1)
            if let now, let newest = now.picture, newest != number {
                if first?.asked == nil { first?.asked = .now }
                // A card without any picture asks again sooner than one that has one.
                do { try await picture(of: now) } catch { if image != nil { wait = .seconds(4) }; first?.failed += 1 }
            }
            let nap = Task { [wait] in _ = try? await Task.sleep(for: wait) }
            pause = nap
            await withTaskCancellationHandler { await nap.value } onCancel: { nap.cancel() }
        }
    }
    private func picture(of work: ScreenWork) async throws {
        guard let got = try await client.screenWork(worker, after: number, on: work.computer)?.picture, !Task.isCancelled, now?.computer == work.computer, now?.picture != nil else { return }
        if let new = UIImage(data: got.jpeg) {
            if let w = first, let asked = w.asked {
                steps.notice("computer card: its first picture, asked for \(w.told.duration(to: asked).description, privacy: .public) after it was told, here \(asked.duration(to: .now).description, privacy: .public) later, \(w.failed) failed")
            }
            first = nil
            image = new
        }
        number = got.number
    }

    /// Who uses what, or who has it: read out with the bubble, and on its line while somebody has control.
    func line(_ name: String) -> String { now.map { Self.words(name, $0) } ?? "" }
    static func words(_ name: String, _ work: ScreenWork) -> String {
        let browser = work.on == .browser
        guard let taken = work.taken else { return browser ? phoneText("{0} is using a browser", name) : phoneText("{0} is using {1}", name, work.computer) }
        if taken.mine { return browser ? phoneText("You have control of the browser") : phoneText("You have control of {0}", work.computer) }
        // (The one kind of device that isn't a name; "iPad" and the like, and a device's own name, stay as they are.)
        guard let by = taken.by.map({ $0 == "Android phone" ? phoneText("Android phone") : $0 }) else {
            return browser ? phoneText("Another of your devices has control of the browser") : phoneText("Another of your devices has control of {0}", work.computer)
        }
        return browser ? phoneText("Your {0} has control of the browser", by) : phoneText("Your {0} has control of {1}", by, work.computer)
    }
}
