import AppKit
import ScreenCore

/// The helper asked for each of its videos the way the engine asks: what the config says, that every picture decodes, how old a picture is, that a keyframe
/// asked for comes, a still screen, a relay's limits, and going from HEVC to H.264 under a viewer that goes on looking. A row that isn't so is red.
enum CodecRun {
    private static var red = false
    private static func row(_ k: String, _ v: String) { Harness.row("codecs_\(k)", v) }
    private static func must(_ k: String, _ ok: Bool, _ detail: String) { row(k, "\(ok) (\(detail))"); if !ok { red = true } }
    private static func f(_ v: Double) -> String { Stats.fmt(v) }

    static func run(card: Card) {
        guard let exe = Bundle.main.executableURL else { row("run", "can't run: no executable path"); exit(2) }
        Watchdog.start(runSeconds: 800)
        Watchdog.enter("start", seconds: 60)
        func helper() -> Viewer {
            do {
                let v = try Viewer(card: card, helper: exe.deletingLastPathComponent().appendingPathComponent("moss-screen"))
                v.require("ready", phase: "start")
                return v
            } catch { row("run", "can't run: \(error)"); exit(2) }
        }
        let display = Int(CGMainDisplayID())
        // The first stream of a helper just begun, where the system makes its encoder ready: as a person meets it who opens a screen.
        for (name, codecs) in [("baseline", []), ("hevc", ["hevc"]), ("baseline", []), ("hevc", ["hevc"])] as [(String, [String])] {
            Watchdog.enter("fresh", seconds: 60)
            let first = helper()
            first.resetStream()
            let asked = Clock.nowNs()
            first.send(["op": "start", "display": display, "maxKbps": 6000, "fps": 60, "window": 8, "codecs": codecs])
            let st = first.require("started", seconds: 30, phase: "start")
            let end = Date().addingTimeInterval(10)
            while Date() < end { first.lock.lock(); let n = first.pictureNs.count; first.lock.unlock(); if n > 0 { break }; usleep(1000) }
            first.lock.lock(); let came = first.pictureNs.first; first.lock.unlock()
            row("fresh_\(name)", "encoder \(st["encoderMs"] ?? "") ms, first picture after \(came.map { f(Double($0 - asked) / 1e6) } ?? "none") ms")
            _ = first.finish()
        }
        let v = helper()
        func start(_ codecs: [String], _ more: [String: Any] = [:]) -> [String: Any] {
            var o: [String: Any] = ["op": "start", "display": display, "maxKbps": 6000, "fps": 60, "window": 8]
            if !codecs.isEmpty { o["codecs"] = codecs }
            v.send(o.merging(more) { $1 })
            return v.require("started", seconds: 20, phase: "start")
        }
        func stop() { v.send(["op": "stop"]); v.require("stopped", phase: "stop") }
        func heavy(_ on: Bool, moving: Bool = true) { Harness.onMain { card.heavy = on; card.running = moving } }
        func pictures(_ n: Int, seconds: Double) { let end = Date().addingTimeInterval(seconds); while Date() < end { v.lock.lock(); let c = v.g2g.count; v.lock.unlock(); if c >= n { return }; usleep(20_000) } }
        /// How long a keyframe takes to come once it is asked for, in ms; nil after five seconds.
        func key() -> Double? {
            let t0 = Clock.nowNs()
            v.send(["op": "keyframe"])
            while Clock.nowNs() - t0 < 5_000_000_000 {
                v.lock.lock(); let came = v.keyNs.last; v.lock.unlock()
                if let c = came, c > t0 { return Double(c - t0) / 1e6 }
                usleep(1000)
            }
            return nil
        }
        func keys(_ tag: String, _ n: Int, every: useconds_t, within: Double) {
            let took = (0..<n).map { _ -> Double? in usleep(every); return key() }
            let came = took.compactMap { $0 }
            must("\(tag)_keyframes_come", came.count == n && (came.max() ?? 0) <= within, "\(came.count) of \(n), ms \(came.map(f).joined(separator: " "))")
        }

        for (name, codecs, says) in [("baseline", [], "h264 avc1.42"), ("high", ["h264-high"], "h264 avc1.64"), ("hevc", ["hevc", "h264-high"], "hevc hev1.1.")] as [(String, [String], String)] {
            Watchdog.enter(name, seconds: 150)
            heavy(false)
            v.resetStream()
            let st = start(codecs)
            row("\(name)_encoder", "\(st["codec"] ?? "") \(st["encoder"] ?? "") hardware=\(st["hardware"] ?? "") made in \(st["encoderMs"] ?? "") ms")
            pictures(300, seconds: 30)
            v.lock.lock(); let said = v.said, n = v.nextN, shown = v.pictureNs.count, errors = v.decoder?.errors ?? -1; v.lock.unlock()
            v.lock.lock(); let sets = v.sets; v.lock.unlock()
            row("\(name)_parameter_sets", sets.map { $0.map { String(format: "%02x", $0) }.joined() }.joined(separator: " "))
            must("\(name)_config", said.count == 1 && said[0].hasPrefix(says), said.joined(separator: ", "))
            must("\(name)_every_picture_decodes", errors == 0 && shown > 200 && Int(n) - shown <= 8, "\(shown) of \(n), errors \(errors)")
            ChildHarness.report(v, "codecs_\(name)_g2g")
            keys(name, 5, every: 300_000, within: 300)

            // A screen that stands still is sharpened, and then sends nothing more; a keyframe asked for is made from the last picture.
            heavy(true); usleep(1_500_000); heavy(true, moving: false); usleep(4_000_000)
            v.lock.lock(); let b0 = v.videoBytes; v.lock.unlock()
            usleep(2_000_000)
            v.lock.lock(); let b1 = v.videoBytes; v.lock.unlock()
            must("\(name)_still_screen_sends_nothing", b1 - b0 < 40_000, "\(b1 - b0) bytes in 2 s, after \(b0)")
            keys("\(name)_still", 2, every: 300_000, within: 300)
            // Then not a byte: every picture is as sharp as it gets, and none follows.
            var quiet = -1.0
            let from = Date()
            while quiet < 0, Date().timeIntervalSince(from) < 20 {
                v.lock.lock(); let a = v.videoBytes; v.lock.unlock()
                usleep(2_000_000)
                v.lock.lock(); let b = v.videoBytes; v.lock.unlock()
                if a == b { quiet = Date().timeIntervalSince(from) - 2 }
            }
            must("\(name)_still_screen_goes_quiet", quiet >= 0, quiet < 0 ? "still sending after 20 s" : "nothing for 2 s, from \(f(quiet)) s on")
            stop()

            // The relay's size, rate and ceiling (packages/core/src/screen/host.ts), on a link that carries no more, everything moving.
            heavy(true)
            v.resetStream()
            v.lock.lock(); v.linkKbps = 740; v.ackDelayMs = 60; v.lock.unlock()
            let narrow = start(codecs, ["maxKbps": 600, "fps": 20, "window": 4, "maxWidth": 1280])
            usleep(2_000_000)
            v.lock.lock(); let c0 = v.videoBytes, p0 = v.pictureNs.count; v.lock.unlock()
            let t0 = Date()
            usleep(8_000_000)
            v.lock.lock(); let c1 = v.videoBytes, p1 = v.pictureNs.count; v.lock.unlock()
            let secs = Date().timeIntervalSince(t0), kbps = Double(c1 - c0) * 8 / secs / 1000
            must("\(name)_relay_keeps_its_limits", ChildHarness.i(narrow, "width") <= 1280 && kbps <= 660 && p1 > p0, "\(ChildHarness.i(narrow, "width")) wide, \(f(kbps)) kbps, \(f(Double(p1 - p0) / secs)) pictures a second")
            // (With a picture every 50 ms: some pictures, and the 100 ms that are at most between two tries. The next whole second would be too late.)
            keys("\(name)_relay", 10, every: 700_000, within: 500)
            row("\(name)_relay_keyframes_left_out_and_asked_again", "\(ChildHarness.i(v.freshStats(), "keysLeftOut"))")
            v.lock.lock(); v.linkKbps = 0; v.ackDelayMs = 0; v.lock.unlock()
            stop()
        }

        // How old a picture is, once more and one right after the other: what differs between two goes of the same video is the machine's.
        for (name, codecs) in [("baseline", []), ("high", ["h264-high"]), ("hevc", ["hevc"]), ("baseline", []), ("high", ["h264-high"]), ("hevc", ["hevc"])] as [(String, [String])] {
            Watchdog.enter("again", seconds: 60)
            heavy(false)
            v.resetStream()
            let begun = Clock.nowNs()
            _ = start(codecs)
            pictures(300, seconds: 30)
            v.lock.lock(); let ms = v.g2g, coder = v.statsHistory.filter { $0.ns > begun }.compactMap { JSONWire.number($0.s["coderMs"]) }; v.lock.unlock()
            row("again_\(name)", "encoder alone \(f(Stats.percentile(coder, 0.5))) ms a picture (each second's mean: \(coder.map(f).joined(separator: " "))), picture's age p50 \(f(Stats.percentile(ms, 0.5))) ms")
            stop()
        }

        // One joins that knows no HEVC: the capture is started again over the running one. The viewer keeps its last picture meanwhile; how long is said.
        Watchdog.enter("going over", seconds: 60)
        heavy(false)
        v.resetStream()
        _ = start(["hevc", "h264-high"])
        pictures(120, seconds: 20)
        let asked = Clock.nowNs()
        _ = start([])
        usleep(3_000_000)
        v.lock.lock(); let said = v.said, times = v.pictureNs, errors = v.decoder?.errors ?? -1; v.lock.unlock()
        let gap = zip(times.dropFirst(), times).filter { $0.0 > asked }.map { Double($0.0 - $0.1) / 1e6 }.max() ?? -1
        must("going_over", said.count == 2 && said[0].hasPrefix("hevc") && said[1].hasPrefix("h264 avc1.42") && errors == 0, "\(said.joined(separator: ", then ")), errors \(errors)")
        must("going_over_goes_on", gap > 0 && gap < 1500 && (times.last ?? 0) > asked + 2_000_000_000, "no new picture for \(f(gap)) ms")
        // And up again, when that one has left.
        Watchdog.enter("going up", seconds: 60)
        let up = Clock.nowNs()
        _ = start(["hevc", "h264-high"])
        usleep(3_000_000)
        v.lock.lock(); let went = v.said, seen = v.pictureNs, bad = v.decoder?.errors ?? -1; v.lock.unlock()
        let wait = zip(seen.dropFirst(), seen).filter { $0.0 > up }.map { Double($0.0 - $0.1) / 1e6 }.max() ?? -1
        must("going_up", went.count == 3 && went[2].hasPrefix("hevc") && bad == 0 && wait > 0 && wait < 1500, "\(went.last ?? ""), no new picture for \(f(wait)) ms, errors \(bad)")
        stop()
        v.lock.lock(); let wrong = v.errors; v.lock.unlock()
        must("helper_says_no_error", wrong.isEmpty, wrong.first ?? "none")
        row("helper_exit_status", "\(v.finish())")
        Watchdog.disarm()
        row("done", "\(!red)")
        exit(red ? 1 : 0)
    }
}
