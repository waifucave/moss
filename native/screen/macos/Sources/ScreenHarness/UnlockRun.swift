import AppKit
import ScreenCore

/// MOSS Screen's own unlocking on the lock screen of the user who is signed in (`screen-harness unlock`, a runner only). Nobody knows a runner's own password,
/// so it isn't opened here: what is shown is macOS's check, on an account made for the run; that a password it refuses is never typed; and, with the check
/// answered by a stand-in, that the lock screen is found, typed into and left locked by a password that isn't its own. The made-up passwords are in no row.
enum UnlockRun {
    static func row(_ k: String, _ v: Any) { Harness.row("unlock_\(k)", "\(v)") }

    static func run(card: Card) {
        let env = ProcessInfo.processInfo.environment
        guard let user = env["MOSS_RUN_USER"], let password = env["MOSS_RUN_PASSWORD"], !password.isEmpty else { row("result", "can't run: no account made for it"); exit(1) }
        unsetenv("MOSS_RUN_PASSWORD")
        Watchdog.start(runSeconds: 240)
        Watchdog.enter("unlock: the check", seconds: 60)
        var failed = false
        func check(_ k: String, _ ok: Bool, _ detail: String = "") { row(k, "\(ok)\(detail.isEmpty ? "" : " (\(detail))")"); if !ok { failed = true } }
        row("accessibility", AXIsProcessTrusted())
        check("check_says_right", OwnPassword.isRight(password, of: user))
        check("check_says_wrong", !OwnPassword.isRight(password + "x", of: user))

        let awake = Awake(name: "Used by MOSS")
        var typed = 0, returns = 0
        var here = Unlocker.here(awake)
        let type = here.type, enter = here.enter
        here.type = { typed += 1; type($0) }
        here.enter = { returns += 1; enter() }

        row("open", "\(LockSigns.now())")
        var open = here
        open.check = { _ in true }
        check("open_screen_has_nothing_to_type", open.run(password, signsFor: 0) == .open && typed == 0)
        check("locks", Unlocker.lock())
        // The lock screen as it comes up, and once more after the display slept.
        for turn in 0..<2 {
            Watchdog.enter("unlock: turn \(turn)", seconds: 80)
            if turn == 1 { shell("/usr/bin/pmset", ["displaysleepnow"]); usleep(3_000_000); row("1_display_slept", !Awake.displayAwake()) }
            row("\(turn)_locked", "\(LockSigns.now())")

            typed = 0; returns = 0
            let wrong = here.run(password)
            check("\(turn)_a_wrong_password_is_never_typed", wrong == .wrong && typed == 0 && returns == 0, wrong.rawValue)

            var stands = here
            stands.check = { _ in true }
            let began = Date(), end = stands.run(password, openFor: 4)
            check("\(turn)_typed_into_the_lock_screen_it_stays_locked", end == .stayed && typed == password.count && returns == 1 && LoginSession.current().locked,
                  "\(end.rawValue), \(typed) of \(password.count), \(String(format: "%.1f", Date().timeIntervalSince(began))) s")
            row("\(turn)_after", "\(LockSigns.now())")
        }
        let person = PersonWatch()
        row("may_listen", CGPreflightListenEventAccess())
        check("watches_for_the_person", person.start())
        let source = CGEventSource(stateID: .hidSystemState)
        for x in 0..<5 { CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: 200 + x * 10, y: 200), mouseButton: .left)?.post(tap: .cghidEventTap); usleep(50_000) }
        check("a_programs_input_is_not_the_persons", !person.hasUsed)
        person.stop()
        row("result", failed ? "fail" : "pass")
        exit(failed ? 1 : 0)
    }

    private static func shell(_ path: String, _ args: [String]) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path); p.arguments = args
        guard (try? p.run()) != nil else { return }
        p.waitUntilExit()
    }
}
