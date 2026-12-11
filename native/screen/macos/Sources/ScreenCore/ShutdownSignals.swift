import Foundation

/// Runs `handler` when the process is told to stop (SIGTERM, SIGINT): the engine ends the helper with SIGTERM after a broken wire, and a
/// helper that just died would leave a button or key a viewer held down on this computer. The default action of each signal is turned
/// off for the process; the handler is on `queue`, and is expected to let go of what is held and exit.
public enum ShutdownSignals {
    /// The sources, which must be kept alive for as long as the signals should be heard.
    public static func install(_ signals: [Int32] = [SIGTERM, SIGINT], queue: DispatchQueue = .main, handler: @escaping (Int32) -> Void) -> [DispatchSourceSignal] {
        signals.map { sig in
            Foundation.signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: queue)
            source.setEventHandler { handler(sig) }
            source.resume()
            return source
        }
    }
}
