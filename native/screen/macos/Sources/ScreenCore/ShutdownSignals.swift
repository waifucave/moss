import Foundation

/// Runs `handler` when the process is told to stop (SIGTERM, SIGINT): the engine ends the helper with SIGTERM after a broken wire, and a
/// helper that just died would leave a button or key a viewer held down on this computer. The default action of each signal is turned
/// off, so the stop must still end the process: the source lives on a PRIVATE queue (the main queue may be busy, and a stop that waits
/// behind it would be ignored), and before the handler runs a backstop is scheduled that exits the process `backstopMs` later whatever
/// the handler does. The handler is expected to let go of what is held and exit; the backstop is only for when it cannot.
public enum ShutdownSignals {
    public static let backstopMs = 1000

    /// The sources, which must be kept alive for as long as the signals should be heard.
    public static func install(
        _ signals: [Int32] = [SIGTERM, SIGINT],
        backstopMs: Int = ShutdownSignals.backstopMs,
        backstop: @escaping () -> Void = { _exit(0) },
        handler: @escaping (Int32) -> Void
    ) -> [DispatchSourceSignal] {
        let queue = DispatchQueue(label: "moss-screen.signals", qos: .userInitiated)
        return signals.map { sig in
            Foundation.signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: queue)
            source.setEventHandler {
                // The backstop first, on a global queue of its own: it does not depend on the main queue, nor on the handler returning.
                DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(backstopMs), execute: backstop)
                handler(sig)
            }
            source.resume()
            return source
        }
    }
}
