import Foundation

/// Bounds for the child-driving harness. Each phase gets a budget; a wait that gives up, a phase that runs over its budget and a
/// run that runs over the whole-run bound all end the same way: one `child_timeout` row naming the phase and what it was waiting
/// for, the helper this process started ended (that process only), and a non-zero exit.
enum Watchdog {
    private static let lock = NSLock()
    private static var phase = ""
    private static var doing = ""
    private static var phaseSeconds = 0.0
    private static var phaseDeadline: Date?
    private static var runDeadline: Date?
    private static var runSeconds = 0.0
    private static var children: [Process] = []
    private static var started = false
    private static var firing = false

    /// The whole-run bound, and the watcher thread. Called once.
    static func start(runSeconds: Double) {
        lock.lock()
        if started { lock.unlock(); return }
        started = true
        self.runSeconds = runSeconds
        runDeadline = Date().addingTimeInterval(runSeconds)
        lock.unlock()
        let t = Thread {
            while true {
                usleep(250_000)
                check()
            }
        }
        t.start()
    }

    /// A new phase with its own budget.
    static func enter(_ name: String, seconds: Double) {
        lock.lock()
        phase = name; doing = ""; phaseSeconds = seconds
        phaseDeadline = Date().addingTimeInterval(seconds)
        lock.unlock()
    }

    /// What the phase is doing now, for the row a timeout prints.
    static func step(_ text: String) {
        lock.lock(); doing = text; lock.unlock()
    }

    static func disarm() {
        lock.lock(); phaseDeadline = nil; runDeadline = nil; lock.unlock()
    }

    static func register(_ p: Process) {
        lock.lock(); children.append(p); lock.unlock()
    }

    static func unregister(_ p: Process) {
        lock.lock(); children.removeAll { $0 === p }; lock.unlock()
    }

    private static func check() {
        lock.lock()
        let now = Date()
        var why: String?
        if let d = runDeadline, now > d {
            why = "phase \(phase.isEmpty ? "?" : phase): the whole run passed \(Int(runSeconds)) s\(doing.isEmpty ? "" : " while \(doing)")"
        } else if let d = phaseDeadline, now > d {
            why = "phase \(phase): over its \(Int(phaseSeconds)) s\(doing.isEmpty ? "" : " while \(doing)")"
        }
        lock.unlock()
        if let why = why { fail(why) }
    }

    /// Prints the one `child_timeout` row, ends the helpers this process started, and exits non-zero. Never returns.
    static func fail(_ what: String) -> Never {
        lock.lock()
        if firing { lock.unlock(); while true { sleep(60) } }
        firing = true
        let procs = children
        lock.unlock()
        Harness.row("child_timeout", what)
        for p in procs where p.isRunning { p.terminate() }
        let end = Date().addingTimeInterval(1.5)
        while Date() < end && procs.contains(where: { $0.isRunning }) { usleep(50_000) }
        for p in procs where p.isRunning { kill(p.processIdentifier, SIGKILL) }
        exit(1)
    }

    /// A wait on the helper that gave up: names the phase and the event.
    static func timedOut(phase name: String, waitingFor ev: String, seconds: Double, ended: Bool) -> Never {
        fail("phase \(name): \(ended ? "the helper ended before" : "no") \"\(ev)\"\(ended ? "" : " within \(Int(seconds)) s")")
    }
}
