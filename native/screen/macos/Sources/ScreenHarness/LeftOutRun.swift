import AppKit
import CoreVideo
import ScreenCore

/// How many pictures a window of MOSS's that stays out of them is in all the same, seen by a viewer of the helper (`screen-harness leftout [<helper>]`, a
/// runner only; with a path, another build of it is measured). The window is a fixture's with an identifier of MOSS's, over the card, whose picture changes
/// sixty times a second.
enum LeftOutRun {
    static let turns = 12
    /// The window is made, shown, allowed in and left out again that often more, as quickly as a person who changes their mind.
    static let more = 24

    static func run(card: Card, helper: String?) {
        func row(_ k: String, _ v: Any) { Harness.row("leftout_\(k)", "\(v)") }
        Watchdog.start(runSeconds: 360)
        Watchdog.enter("leftout", seconds: 350)
        let exe = Bundle.main.executableURL!
        let v: Viewer
        do { v = try Viewer(card: card, helper: helper.map { URL(fileURLWithPath: $0) } ?? exe.deletingLastPathComponent().appendingPathComponent("moss-screen")) } catch { row("result", "can't run: \(error)"); exit(1) }
        v.require("ready", phase: "leftout")
        let seen = Seen()
        v.onPicture = { seen.take($0, scale: v.scale, origin: v.origin) }
        v.resetStream()
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "maxKbps": 12000, "fps": 60, "window": 4])
        v.require("started", seconds: 20, phase: "leftout")
        usleep(2_000_000)
        let n0 = seen.counts()
        usleep(2_000_000)
        row("pictures_a_second", (seen.counts().all - n0.all) / 2)

        var failed = false
        for says in [true, false] {
            // (A build from before knows no word; an app from before gives none.)
            let arm = says ? "with_the_word" : "without_a_word"
            guard let w = Window(says: says) else { row("result", "can't run: no window"); exit(1) }
            defer { w.end() }
            var ahead: [Int] = [], once: [Int] = [], back: [Int] = [], again: [Int] = []
            for turn in 0..<turns {
                // As MOSS's apps make one: hidden, and shown when its page is there.
                usleep(useconds_t(300_000 + turn * 83_000))
                w.tell("make"); usleep(300_000)
                ahead.append(seen.during { w.tell("show"); usleep(1_400_000) })
                w.tell("close"); usleep(200_000)
                // Made and shown in one.
                usleep(useconds_t(200_000 + turn * 83_000))
                once.append(seen.during { w.tell("make"); w.tell("show"); usleep(1_400_000) })
                // It may be in pictures now, and then not any more.
                let from = Clock.nowNs()
                w.tell("in")
                let came = seen.first(after: from, within: 2)
                if let c = came { back.append(Int((c - from) / 1_000_000)) }
                again.append(seen.during { w.tell("out"); usleep(1_400_000) })
                w.tell("close")
            }
            if says {
                w.tell("make"); w.tell("show"); usleep(800_000)
                for turn in 0..<more {
                    let from = Clock.nowNs()
                    w.tell("in")
                    if let c = seen.first(after: from, within: 2) { back.append(Int((c - from) / 1_000_000)) }
                    usleep(useconds_t(100_000 + turn * 20_000))
                    w.tell("out"); usleep(700_000)
                }
                w.tell("close")
            }
            row("\(arm)_made_then_shown", "\(ahead.reduce(0, +)) pictures in \(turns) times \(ahead)")
            row("\(arm)_made_and_shown_at_once", "\(once.reduce(0, +)) pictures in \(turns) times \(once)")
            row("\(arm)_allowed_in_seen_after_ms", "\(back.sorted()) of \(turns + (says ? more : 0))")
            row("\(arm)_left_out_again", "\(again.reduce(0, +)) pictures in \(turns) times \(again)")
            w.tell("make"); w.tell("show"); usleep(1_500_000)
            let before = ChildHarness.i(v.freshStats(), "refilters")
            for _ in 0..<20 { w.tell("move"); usleep(60_000) }
            usleep(1_200_000)
            let after = ChildHarness.i(v.freshStats(), "refilters")
            row("\(arm)_filters_made_by_20_moves", "\(after - before) (\(after) in all)")
            if helper == nil {
                if after != before { failed = true }
                // Seen before it is shown, where the app says that it made one.
                if says, ahead.reduce(0, +) != 0 || back.count != turns + more { failed = true }
            }
        }
        row("helper_errors", "\(v.errors.count)\(v.errors.first.map { " first=\($0)" } ?? "")")
        v.send(["op": "stop"])
        _ = v.wait("stopped", seconds: 8)
        _ = v.finish()
        Watchdog.disarm()
        row("as_it_should_be", !failed)
        if failed { exit(1) }
    }

    /// The pictures decoded so far, and those with the window in them.
    final class Seen: @unchecked Sendable {
        private let lock = NSLock()
        private var all = 0, with: [UInt64] = []

        func take(_ pb: CVPixelBuffer, scale: Double, origin: CGPoint) {
            CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
            guard let base = CVPixelBufferGetBaseAddress(pb)?.assumingMemoryBound(to: UInt8.self) else { return }
            // The middle of the window, which a move keeps covered.
            let x = Int((origin.x + 484) * scale), y = Int((origin.y + 100) * scale)
            guard x < CVPixelBufferGetWidth(pb), y < CVPixelBufferGetHeight(pb) else { return }
            let q = base + y * CVPixelBufferGetBytesPerRow(pb) + x * 4
            let magenta = Int(q[0]) > 150 && Int(q[2]) > 150 && Int(q[1]) < 110
            lock.lock(); all += 1; if magenta { with.append(Clock.nowNs()) }; lock.unlock()
        }
        func counts() -> (all: Int, with: Int) { lock.lock(); defer { lock.unlock() }; return (all, with.count) }
        func during(_ what: () -> Void) -> Int { let n = counts().with; what(); return counts().with - n }
        func first(after t: UInt64, within seconds: Double) -> UInt64? {
            let end = Date().addingTimeInterval(seconds)
            while Date() < end {
                lock.lock(); let f = with.first { $0 > t }; lock.unlock()
                if let f { return f }
                usleep(2_000)
            }
            return nil
        }
    }

    /// The fixture, told one thing after the other.
    final class Window {
        private let p = Process(), to = Pipe(), from = Pipe()
        init?(says: Bool) {
            let name = says ? "Window" : "Quiet Window"
            guard let app = try? Fixture.bundle(name, id: "com.waifucave.moss.fixture.\(says ? "says" : "quiet")") else { return nil }
            p.executableURL = Fixture.program(app)
            p.arguments = ["window"] + (says ? ["says"] : [])
            p.standardInput = to; p.standardOutput = from
            guard (try? p.run()) != nil else { return nil }
            Watchdog.register(p)
            guard line() == "up" else { return nil }
        }
        private func line() -> String? {
            var out = [UInt8](), c = [UInt8](repeating: 0, count: 1)
            while Darwin.read(from.fileHandleForReading.fileDescriptor, &c, 1) == 1 { if c[0] == 10 { return String(decoding: out, as: UTF8.self) }; out.append(c[0]) }
            return nil
        }
        func tell(_ what: String) { to.fileHandleForWriting.write(Data((what + "\n").utf8)); _ = line() }
        func end() { try? to.fileHandleForWriting.close(); p.waitUntilExit(); Watchdog.unregister(p) }
    }
}
