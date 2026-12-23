#if DEBUG
@preconcurrency import AVFoundation
import SwiftUI
import UIKit

/// When the app is left while it listens: what happened when, in milliseconds (`-measureLeaving`, tests only).
enum LeaveTimes {
    static let enabled = ProcessInfo.processInfo.arguments.contains("-measureLeaving")
    private static let lock = NSLock()
    nonisolated(unsafe) private static var marks: [(String, Double)] = []
    nonisolated(unsafe) private static var watching = false

    /// The first of each since the microphone was opened.
    static func mark(_ what: String) {
        guard enabled else { return }
        // Back is only back after it was left: the answer to the microphone's question makes the app active as well.
        lock.withLock { if !marks.contains(where: { $0.0 == what }), what != "active" || marks.contains(where: { $0.0 == "resign" }) { marks.append((what, ProcessInfo.processInfo.systemUptime * 1000)) } }
    }
    static func opened(_ how: String) {
        guard enabled else { return }
        lock.withLock { marks = [(how, ProcessInfo.processInfo.systemUptime * 1000)] }
        guard !watching else { return }
        watching = true
        for (name, what) in [(UIApplication.willResignActiveNotification, "resign"), (UIApplication.didEnterBackgroundNotification, "background"),
                             (UIApplication.didBecomeActiveNotification, "active")] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in mark(what) }
        }
    }
    static var report: String { lock.withLock { marks.map { "\($0.0)=\(String(format: "%.1f", $0.1))" }.joined(separator: " ") } }
}

struct LeaveTimesLabel: View {
    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { _ in
            Text("Times").font(.caption2).accessibilityIdentifier("leave-times").accessibilityLabel(LeaveTimes.report).allowsHitTesting(false)
        }
    }
}

/// The real microphone with nobody who writes it down (a simulator has no recogniser): the words are the scripted ones. `call`: after two
/// seconds the system says that something else took the microphone.
actor LiveEar: DictationEar {
    private let call: Bool
    private var microphone: OpenMicrophone?
    private var out: AsyncStream<DictationHeard>.Continuation?
    init(call: Bool) { self.call = call }

    func begin(getting: @escaping @MainActor @Sendable () -> Void) async throws -> AsyncStream<DictationHeard> {
        guard await AVAudioApplication.requestRecordPermission() else { throw DictationRefusal.microphone }
        let (heard, out) = AsyncStream<DictationHeard>.makeStream()
        self.out = out
        microphone = try OpenMicrophone(heard: { out.yield(.level(OpenMicrophone.loudness($0))) }, lost: { LeaveTimes.mark("lost"); out.yield(.over) })
        LeaveTimes.opened("open")
        out.yield(.words(kept: "Can you look at the invoice", guess: ""))
        if call {
            Task {
                try? await Task.sleep(for: .seconds(2))
                NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(),
                                                userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue])
            }
        }
        return heard
    }
    func end() async { microphone?.close(); microphone = nil; out?.finish(); out = nil }
}
#endif
