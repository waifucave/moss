import AppKit
import ScreenCore

/// `--awake`: the display on for as long as a bot or an agent works on the screen here. The engine starts it, and it ends with its input. It looks once at
/// its start and at each line on its input, and answers with one line:
///   {"ev":"screen","awake":true,"locked":false}    awake: there is a display and it is on; it stays on until the end
///   {"ev":"screen","awake":true,"locked":true}     only the person can unlock it; the display is let go, and `{"ev":"unlocked"}` follows once they did
/// It takes no picture and presses nothing, so it needs neither of the two permissions.
enum KeepAwake {
    static func run() -> Never {
        // A program macOS knows as one of the session, with no window and no place in the Dock: the display's state reaches it as it changes.
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let work = DispatchQueue(label: "awake")
        let state = State()
        work.async { state.look() }
        Thread.detachNewThread {
            while readLine() != nil { work.async { state.look() } }
            exit(0) // what it holds goes with the process
        }
        dispatchMain()
    }

    /// Used on its own queue alone.
    private final class State: @unchecked Sendable {
        private let awake = Awake(name: "Used by MOSS")
        private var wokenAt: Double?
        private var watching = false

        func look() {
            let found = ScreenLook.take(
                wokenAt: &wokenAt, displayAwake: Awake.displayAwake, wake: { self.awake.ensureAwake() }, locked: { LoginSession.current().locked },
                now: { ProcessInfo.processInfo.systemUptime }, pause: { usleep(100_000) })
            if found.awake && !found.locked { awake.hold() } else { awake.release() }
            say(["ev": "screen", "awake": found.awake, "locked": found.locked])
            if found.locked && !watching { watching = true; again() }
        }

        private func again() {
            DispatchQueue(label: "awake.unlock").asyncAfter(deadline: .now() + 2) {
                // Only a display that is on says it: one that is off reads as locked.
                if LoginSession.current().locked { self.again(); return }
                self.watching = false
                self.say(["ev": "unlocked"])
            }
        }

        private let out = NSLock()
        private func say(_ line: [String: Any]) {
            guard let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]) else { return }
            out.lock(); defer { out.unlock() }
            FileHandle.standardOutput.write(data + Data("\n".utf8))
        }
    }
}
