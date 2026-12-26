import AppKit
import ScreenCore

/// `--unlock`: this Mac's lock screen, opened with the person's password on their yes for that time, and locked again after the work it was opened for. The
/// engine starts it like the screen helper (it types, so macOS has to see MOSS Screen) and tells it one thing a line; it answers each with one line that
/// says how it went and never a password:
///   {"op":"state"}                                    {"ev":"kept","kept":true}
///   {"op":"keep","password":"…"}                      {"ev":"kept","kept":true}  or {"ev":"wrong"}
///   {"op":"forget"}                                   {"ev":"kept","kept":false}
///   {"op":"unlock"}  or with "password" and "keep"    {"ev":"unlocked"|"open"|"wrong"|"none"|"unexpected"|"stayed","kept":…}; "watched":false: macOS
///                                                     doesn't let it see whether the person uses the Mac, so it is locked again in any case
///   {"op":"lock"}                                     {"ev":"locked"}  or {"ev":"theirs"}: the person has begun to use it
/// Its input ends with the engine: what it opened is locked again then too, unless the person uses it.
enum UnlockPart {
    static func run() -> Never {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let kept = KeptPassword(service: (Bundle.main.bundleIdentifier ?? "com.waifucave.moss.screen") + ".unlock")
        let awake = Awake(name: "Used by MOSS"), person = PersonWatch()
        var opened = false, watched = true

        func say(_ ev: String, _ more: [String: Any] = [:]) {
            guard let d = try? JSONSerialization.data(withJSONObject: more.merging(["ev": ev]) { $1 }, options: [.sortedKeys]) else { return }
            FileHandle.standardOutput.write(d + Data("\n".utf8))
        }
        func lockAgain() -> Bool {
            defer { opened = false; person.stop() }
            return opened && !person.hasUsed && Unlocker.lock()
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
                    let given = m["password"] as? String
                    switch op {
                    case "state": say("kept", ["kept": kept.has()])
                    case "keep":
                        guard let given = given, OwnPassword.isRight(given) else { return say("wrong") }
                        say("kept", ["kept": kept.keep(given)])
                    case "forget": say("kept", ["kept": !kept.forget()])
                    case "unlock":
                        let end = Unlocker.here(awake).run(given ?? kept.read())
                        // One that is no longer right is of no use: the next card has its field again.
                        if end == .wrong && given == nil { kept.forget() }
                        if end == .unlocked {
                            if let given = given, m["keep"] as? Bool == true { kept.keep(given) }
                            opened = true
                            watched = person.start()
                        }
                        say(end.rawValue, ["kept": kept.has()].merging(watched ? [:] : ["watched": false]) { $1 })
                    case "lock": say(lockAgain() ? "locked" : "theirs")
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
