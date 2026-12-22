import Foundation

/// A bound on how long the helper may take to end: whatever way it is told to stop (a stop signal, `shutdown`, its stdin closing because
/// the engine died), an exit is scheduled first on a global queue, so a capture that never finishes stopping, or a main queue that is
/// stuck, cannot keep it up. The exit is a closure so a test can see it was scheduled without ending the test process.
public enum ExitBackstop {
    public static let afterMs = 1000

    public static func schedule(afterMs: Int = ExitBackstop.afterMs, run: @escaping () -> Void = { _exit(0) }) {
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(afterMs), execute: run)
    }
}
