import Foundation

/// A queue of the app's own, for what a person waits for. Swift's shared threads are as many as the phone has cores, and the system can hold every one
/// of them for a while (WebKit has each page on the screen looked up, and waits for the answer on such a thread). Work that prefers a queue of its own
/// goes on meanwhile, also after it waited for something.
public final class OwnQueue: TaskExecutor, SerialExecutor {
    /// The phone's browser: its messages to and from the computer.
    public static let browser = OwnQueue("com.waifucave.moss.browser")
    /// The link to the computer: what is sent and heard, and what the screens draw of it.
    public static let link = OwnQueue("com.waifucave.moss.link")
    private let queue: DispatchQueue
    private init(_ label: String) { queue = DispatchQueue(label: label, qos: .userInitiated) }

    public func enqueue(_ job: consuming ExecutorJob) {
        let job = UnownedJob(job)
        queue.async { job.runSynchronously(isolatedTo: self.asUnownedSerialExecutor(), taskExecutor: self.asUnownedTaskExecutor()) }
    }
    public func asUnownedSerialExecutor() -> UnownedSerialExecutor { UnownedSerialExecutor(ordinary: self) }

    /// Waits a while. (`Task.sleep` is woken by Swift's shared threads.) A task cancelled meanwhile goes on when the time is over.
    public nonisolated(nonsending) func pause(for wait: Duration) async {
        await withTaskExecutorPreference(self) {
            await withCheckedContinuation { k in queue.asyncAfter(deadline: .now() + wait / .seconds(1)) { k.resume() } }
        }
    }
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
