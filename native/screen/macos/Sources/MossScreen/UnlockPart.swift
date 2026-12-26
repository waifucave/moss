import AppKit
import ScreenCore

/// `--unlock`: this Mac's lock screen, opened with the person's password on their yes for that time, and locked again after the work it was opened for. The
/// engine starts it like the screen helper (it types, so macOS has to see MOSS Screen) and tells it one thing a line; it answers each with one line that
/// says how it went and never a password:
///   {"op":"state"}                                    {"ev":"kept","kept":true}
///   {"op":"enter","password":"…","keep":true}         {"ev":"entered","kept":true}  or {"ev":"wrong"}: checked by macOS, then kept, or held for the next
///                                                     unlock and a minute at most
///   {"op":"forget"}                                   {"ev":"kept","kept":false}
///   {"op":"unlock"}                                   {"ev":"unlocked"|"open"|"wrong"|"none"|"unexpected"|"stayed","kept":…}; "watched":false: macOS
///                                                     doesn't let it see whether the person uses the Mac, so it is locked again in any case
///   {"op":"lock"}                                     {"ev":"locked"}, {"ev":"theirs"}: the person has begun to use it, or {"ev":"open"}: it didn't lock
///   {"op":"watch"}                                    {"ev":"watching"}: one before this process opened it and is gone; this one goes on from there
/// By itself it says {"ev":"used"} once, when the person begins to use what it opened.
/// Its input ends with the engine, however that ended: what it opened is locked again then too, unless the person uses it.
enum UnlockPart {
    static func run() -> Never {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let kept = KeptPassword(service: (Bundle.main.bundleIdentifier ?? "com.waifucave.moss.screen") + ".unlock")
        let awake = Awake(name: "Used by MOSS"), out = DispatchQueue(label: "unlock.out")
        // The engine may be gone while something is said to it: the screen is still locked again after.
        signal(SIGPIPE, SIG_IGN)
        var held: (password: String, turn: Int)?, turn = 0

        func say(_ ev: String, _ more: [String: Any] = [:]) {
            guard let d = try? JSONSerialization.data(withJSONObject: more.merging(["ev": ev]) { $1 }, options: [.sortedKeys]) else { return }
            out.sync { [UInt8](d + Data("\n".utf8)).withUnsafeBytes { _ = write(STDOUT_FILENO, $0.baseAddress, $0.count) } }
        }
        let person = PersonWatch { say("used") }
        var opened = false, watched = true
        /// What it says of itself, in the engine's words.
        func lockAgain() -> String {
            guard opened, !LoginSession.current().locked, !person.hasUsed else { opened = false; person.stop(); return "theirs" }
            guard Unlocker.lock() || Unlocker.lock() else { return "open" }
            opened = false
            person.stop()
            return "locked"
        }

        let work = DispatchQueue(label: "unlock")
        signal(SIGTERM, SIG_IGN)
        let ended = DispatchSource.makeSignalSource(signal: SIGTERM, queue: work)
        ended.setEventHandler { _ = lockAgain(); exit(0) }
        ended.resume()
        Thread.detachNewThread {
            while let line = readLine() {
                work.sync {
                    guard let m = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any], let op = m["op"] as? String else { return say("failed") }
                    switch op {
                    case "state": say("kept", ["kept": kept.has()])
                    case "enter":
                        guard let given = m["password"] as? String, OwnPassword.isRight(given) else { return say("wrong", ["kept": kept.has()]) }
                        if m["keep"] as? Bool == true, kept.keep(given) { held = nil; return say("entered", ["kept": true]) }
                        // For this once: one kept before is no longer wanted.
                        kept.forget()
                        turn += 1
                        let mine = turn
                        held = (given, mine)
                        work.asyncAfter(deadline: .now() + 60) { if held?.turn == mine { held = nil } }
                        say("entered", ["kept": false])
                    case "forget": held = nil; say("kept", ["kept": !kept.forget()])
                    case "unlock":
                        let once = held?.password
                        held = nil
                        let end = Unlocker.here(awake).run(once ?? kept.read())
                        // One that is no longer right is of no use: the next card has its field again.
                        if end == .wrong && once == nil { kept.forget() }
                        if end == .unlocked { opened = true; watched = person.start() }
                        say(end.rawValue, ["kept": kept.has()].merging(watched ? [:] : ["watched": false]) { $1 })
                    case "lock":
                        // (Opened by a process before this one that is gone.)
                        if m["opened"] as? Bool == true { opened = true }
                        say(lockAgain())
                    case "watch":
                        opened = true
                        watched = person.start()
                        say("watching", watched ? [:] : ["watched": false])
                    default: say("failed")
                    }
                }
            }
            work.sync { _ = lockAgain() }
            exit(0)
        }
        withExtendedLifetime(ended) { dispatchMain() }
    }
}
