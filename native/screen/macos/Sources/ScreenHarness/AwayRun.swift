import AppKit
import CoreVideo
import ScreenCore

/// What a person who watches this Mac from elsewhere has when nobody is at it (`screen-harness away`, a runner only): the display asleep, before a
/// watch and during one, and the screen locked. The pictures are printed into the log for a reader.
enum AwayRun {
    static func row(_ k: String, _ v: Any) { Harness.row("away_\(k)", "\(v)") }

    static func run(card: Card) {
        guard let exe = Bundle.main.executableURL else { row("result", "can't run: no executable path"); exit(1) }
        Watchdog.start(runSeconds: 330)
        Watchdog.enter("away (start)", seconds: 60)
        let v: Viewer
        do { v = try Viewer(card: card, helper: exe.deletingLastPathComponent().appendingPathComponent("moss-screen")) } catch { row("result", "can't run: \(error)"); exit(1) }
        v.require("ready", phase: "away (start)")
        var failed = false
        func check(_ k: String, _ ok: Bool, _ detail: String = "") { row(k, "\(ok)\(detail.isEmpty ? "" : " (\(detail))")"); if !ok { failed = true } }

        Watchdog.enter("away: the display asleep before the watch", seconds: 60)
        // Several times: a display that woke without anyone at it showed nothing now and then.
        for turn in 1...5 {
            Watchdog.enter("away: the display asleep before watch \(turn)", seconds: 60)
            if turn > 1 { v.send(["op": "stop"]); _ = v.wait("stopped", seconds: 8) }
            row("display_slept_\(turn)", sleepDisplay())
            start(v)
            check("a_watch_wakes_the_display_\(turn)", Awake.displayAwake())
            let began = Date(), n = count(v)
            let came = waitUntil(12) { count(v) - n > 5 }
            let after = Date().timeIntervalSince(began)
            let more = pictures(v, seconds: 2)
            let said = v.freshStats()
            check("and_shows_pictures_\(turn)", came && more > 5, "after \(String(format: "%.1f", after)) s, \(more) in the 2 s after; captured \(said?["captured"] ?? "?"), statuses \(said?["statuses"] ?? "?"), begun anew \(said?["recaptured"] ?? "?")")
        }
        row("helper_holds_the_display_on", assertions().contains("Watched with MOSS"))

        Watchdog.enter("away: the display put to sleep during the watch", seconds: 60)
        let before = count(v)
        row("display_slept_again", sleepDisplay())
        row("pictures_while_it_slept", count(v) - before)
        v.send(["op": "input", "kind": "move", "x": 300, "y": 300])
        v.send(["op": "input", "kind": "move", "x": 320, "y": 320])
        let woke = waitUntil(12) { Awake.displayAwake() }
        row("the_persons_move_wakes_it", woke)
        check("pictures_go_on_in_the_same_stream", pictures(v, seconds: 4) > 5, "errors \(v.errors.count)\(v.errors.last.map { ": \($0)" } ?? "")")

        Watchdog.enter("away: the screen locked during the watch", seconds: 90)
        let open = look(v)
        show(v, "open")
        // The card out of the way: what is seen is the lock screen's own.
        Harness.onMain { card.window.orderOut(nil) }
        usleep(500_000)
        lockScreen()
        let locked = waitUntil(8) { LoginSession.current().locked }
        row("locked", locked)
        usleep(2_000_000)
        let n = count(v)
        for i in 0..<6 { v.send(["op": "input", "kind": "move", "x": 400 + i * 10, "y": 400]); usleep(200_000) }
        usleep(1_000_000)
        row("pictures_of_the_lock_screen", count(v) - n)
        v.send(["op": "keyframe"])
        usleep(1_000_000)
        let shut = look(v)
        show(v, "locked")
        row("picture_before", open)
        row("picture_locked", shut)
        row("helper_says_locked", v.freshStats()?["locked"] as? Bool ?? false)
        if locked { check("the_lock_screen_is_seen", shut.spread > 4 && v.wait("stopped", seconds: 0.1) == nil) }

        // A watch begun while it is locked.
        v.send(["op": "stop"])
        _ = v.wait("stopped", seconds: 8)
        start(v)
        usleep(2_000_000)
        row("a_watch_begun_while_locked_shows", look(v))
        show(v, "begun-locked")

        if locked {
            // Three characters typed on it, not entered: the picture shows whether they reach its field.
            v.send(["op": "input", "kind": "keyDown", "code": 49]); v.send(["op": "input", "kind": "keyUp", "code": 49])
            usleep(1_500_000)
            for code in [0, 11, 8] { v.send(["op": "input", "kind": "keyDown", "code": code]); v.send(["op": "input", "kind": "keyUp", "code": code]); usleep(100_000) }
            usleep(1_000_000)
            show(v, "typed-on-it")
            check("still_locked", LoginSession.current().locked)
        }
        row("helper_errors", v.errors.joined(separator: " | "))
        v.send(["op": "stop"])
        _ = v.wait("stopped", seconds: 8)
        row("released_after_the_watch", !assertions().contains("Watched with MOSS\" PreventUserIdle"))
        _ = v.finish()
        row("result", failed ? "fail" : "pass")
        exit(failed ? 1 : 0)
    }

    private static func start(_ v: Viewer) {
        v.resetStream()
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "maxKbps": 6000, "fps": 60])
        v.require("started", seconds: 20, phase: "away")
    }

    private static func count(_ v: Viewer) -> Int { v.lock.lock(); defer { v.lock.unlock() }; return v.videoFrames }
    private static func pictures(_ v: Viewer, seconds: Double) -> Int { let n = count(v); usleep(UInt32(seconds * 1e6)); return count(v) - n }

    private static func waitUntil(_ seconds: Double, _ f: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if f() { return true }; usleep(100_000) }
        return f()
    }

    private static func tool(_ path: String, _ args: [String]) -> String {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: path); p.arguments = args; p.standardOutput = out; p.standardError = out
        do { try p.run() } catch { return "\(error)" }
        let d = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: d, as: UTF8.self)
    }

    private static func assertions() -> String {
        tool("/usr/bin/pmset", ["-g", "assertions"]).split(separator: "\n").filter { $0.contains("moss-screen") }.joined(separator: "\n")
    }

    /// Whether the display went to sleep.
    private static func sleepDisplay() -> Bool {
        _ = tool("/usr/bin/pmset", ["displaysleepnow"])
        let slept = waitUntil(6) { !Awake.displayAwake() }
        usleep(2_000_000)
        return slept
    }

    /// Locks the screen as the menu's Lock Screen does.
    private static func lockScreen() {
        guard let h = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_LAZY), let s = dlsym(h, "SACLockScreenImmediate") else {
            row("lock", "can't: no such call here")
            return
        }
        typealias Lock = @convention(c) () -> Int32
        _ = unsafeBitCast(s, to: Lock.self)()
    }

    struct Look: CustomStringConvertible {
        var mean = 0.0, spread = 0.0
        var description: String { String(format: "brightness %.0f, spread %.0f", mean, spread) }
    }

    /// The last picture, printed into the job's log for a reader (the runner's own screen: nothing of a person's).
    private static func show(_ v: Viewer, _ name: String) {
        v.lock.lock(); let pb = v.lastPicture; v.lock.unlock()
        guard let pb = pb, let jpeg = StillEncoder.jpeg(pb, quality: 0.5) else { return }
        printPicture(Data(jpeg), "\(name).jpg")
    }

    static func printPicture(_ data: Data, _ name: String) {
        let text = data.base64EncodedString()
        print("@@BEGIN \(name) \(data.count)")
        var at = text.startIndex
        while at < text.endIndex { let to = text.index(at, offsetBy: 3000, limitedBy: text.endIndex) ?? text.endIndex; print("@@D \(text[at..<to])"); at = to }
        print("@@END \(name)")
        fflush(stdout)
    }

    /// How bright the last picture is, and how much it varies: an empty one varies by nothing.
    private static func look(_ v: Viewer) -> Look {
        v.lock.lock(); let pb = v.lastPicture; v.lock.unlock()
        guard let pb = pb else { return Look() }
        CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pb)?.assumingMemoryBound(to: UInt8.self) else { return Look() }
        let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb), stride = CVPixelBufferGetBytesPerRow(pb)
        var sum = 0.0, squares = 0.0, n = 0.0
        for y in Swift.stride(from: 0, to: h, by: 8) { for x in Swift.stride(from: 0, to: w, by: 8) {
            let q = base + y * stride + x * 4
            let l = 0.114 * Double(q[0]) + 0.587 * Double(q[1]) + 0.299 * Double(q[2])
            sum += l; squares += l * l; n += 1
        } }
        let mean = sum / max(1, n)
        return Look(mean: mean, spread: (squares / max(1, n) - mean * mean).squareRoot())
    }
}
