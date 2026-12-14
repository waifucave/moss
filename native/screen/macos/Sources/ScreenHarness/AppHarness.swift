import AppKit
import CoreGraphics
import ScreenCore

/// The beta level-1 rows (native/screen/macos/Beta/level1.sh): the helper of MOSS Screen.app started the way the engine starts it,
/// through the spawn trampoline on a Bun (`launch` is the launcher and its arguments: `<bun> <flags…> <spawn.mjs> <helper>`, with
/// the trampoline's own environment), in the person's logged-in session. Every row prints as `[screen] <runner> <row>=<value>`.
///
/// The first row is `responsible`; when it is false nothing more runs, because the grants would not be MOSS Screen's own.
/// `permissions` is read only (the `ask` op is never sent from here). The rows that capture and drive the screen run only when both
/// grants are given.
enum AppHarness {
    static func row(_ k: String, _ v: String) { Harness.row(k, v) }

    static func run(card: Card, launch: [String]) {
        guard let first = launch.first else { row("app", "can't run: no launcher given"); return }
        // The trampoline reads its start from these three and nothing else: an empty environment for the helper, the descriptors it
        // keeps (the wire's three), and a PATH only for the Bun itself.
        let env = ["MOSS_SPAWN_ENV": "{}", "MOSS_SPAWN_FDS": "0,1,2", "PATH": "/usr/bin:/bin"]
        Watchdog.start(runSeconds: 300)
        Watchdog.enter("app (start)", seconds: 240)
        let v: Viewer
        do { v = try Viewer(card: card, helper: URL(fileURLWithPath: first), arguments: Array(launch.dropFirst()), environment: env) } catch { row("app", "can't run: \(error)"); return }
        guard let ready = v.wait("ready", seconds: 20) else { row("app", "can't run: no ready event"); Watchdog.timedOut(phase: "app (start)", waitingFor: "ready", seconds: 20, ended: false) }
        let responsible = ready["responsible"] as? Bool ?? false
        row("responsible", "\(responsible)")
        if !responsible {
            row("app_stopped", "the helper is not its own responsible process, so macOS would judge it as whatever started it; nothing more was run")
            _ = v.finish()
            return
        }
        v.send(["op": "permissions"])
        guard let p = v.wait("permissions", seconds: 5) else { row("app", "can't run: no permissions answer"); Watchdog.timedOut(phase: "app (start)", waitingFor: "permissions", seconds: 5, ended: false) }
        let screenRecording = p["screenRecording"] as? Bool ?? false
        let accessibility = p["accessibility"] as? Bool ?? false
        row("screenRecording", "\(screenRecording)")
        row("accessibility", "\(accessibility)")
        guard screenRecording && accessibility else {
            row("app_stopped", "both grants are needed for the rest; none was asked for")
            _ = v.finish()
            return
        }

        v.send(["op": "displays"])
        let listed = (v.wait("displays", seconds: 10)?["displays"] as? [[String: Any]])?.count ?? 0
        row("displays", "\(listed)")
        row("displays_at_least_one", "\(listed >= 1)")

        Harness.onMain { card.heavy = false; card.running = true }
        v.resetStream()
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "maxKbps": 6000, "fps": 60])
        guard let st = v.wait("started", seconds: 20) else {
            row("app_start", "can't run: \(v.errors.first ?? "no started event")")
            Watchdog.timedOut(phase: "app (start)", waitingFor: "started", seconds: 20, ended: false)
        }
        row("app_started", "\(ChildHarness.i(st, "width"))x\(ChildHarness.i(st, "height")) codec=\(st["codec"] ?? "")")
        let begin = Date()
        while Date().timeIntervalSince(begin) < 20 {
            v.lock.lock(); let ok = v.configs >= 1 && v.keyframesSeen >= 1 && v.samples >= 1; v.lock.unlock()
            if ok { break }
            usleep(50_000)
        }
        v.lock.lock()
        let configs = v.configs, keys = v.keyframesSeen, decoded = v.samples
        v.lock.unlock()
        row("app_config_frames", "\(configs)")
        row("app_keyframes", "\(keys)")
        row("app_decoded_keyframe", "\(configs >= 1 && keys >= 1 && decoded >= 1)")

        let clicks0 = Harness.onMain { card.view.clicks }
        ChildHarness.clickTest(v, card: card, clicks: 3)
        let clicks1 = Harness.onMain { card.view.clicks }
        row("app_click_reached_window", "\(clicks1 > clicks0)")

        v.send(["op": "stop"])
        row("app_stop", "\(v.wait("stopped", seconds: 10) != nil)")
        row("app_helper_errors", "\(v.errors.count)\(v.errors.first.map { " first=\($0)" } ?? "")")
        row("app_exit_status", "\(v.finish())")
        Watchdog.disarm()
    }
}
