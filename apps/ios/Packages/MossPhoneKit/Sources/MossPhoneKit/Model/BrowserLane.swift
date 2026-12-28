import Foundation

/// The browser's own queue: its messages to and from the computer are worked on here. Swift's shared threads are as many as the phone has cores, and
/// the system can hold every one of them for a while (WebKit has each page on the screen looked up, and waits for the answer on such a thread). A task
/// that prefers this queue goes on meanwhile, also after it waited for a page on the main queue.
public final class BrowserLane: TaskExecutor, SerialExecutor {
    public static let shared = BrowserLane()
    private let queue = DispatchQueue(label: "com.waifucave.moss.browser", qos: .userInitiated)
    private init() {}

    public func enqueue(_ job: consuming ExecutorJob) {
        let job = UnownedJob(job)
        queue.async { job.runSynchronously(isolatedTo: self.asUnownedSerialExecutor(), taskExecutor: self.asUnownedTaskExecutor()) }
    }
    public func asUnownedSerialExecutor() -> UnownedSerialExecutor { UnownedSerialExecutor(ordinary: self) }
}

extension DispatchQueue {
    /// Calls back on the main queue after a while, unless it is cancelled. (A task that sleeps is woken by Swift's shared threads.)
    @MainActor
    static func onMain(after wait: Duration, _ then: @escaping @MainActor () -> Void) -> DispatchWorkItem {
        let work = DispatchWorkItem { MainActor.assumeIsolated { then() } }
        main.asyncAfter(deadline: .now() + wait / .seconds(1), execute: work)
        return work
    }
}
