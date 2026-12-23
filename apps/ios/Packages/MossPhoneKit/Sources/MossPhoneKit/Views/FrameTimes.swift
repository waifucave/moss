#if DEBUG
import SwiftUI

/// How long the longest frame is when something comes into the open conversation. Off unless the app is launched with `-frameTimes`;
/// with `-scenario botStepsLong -messages 1000` over a conversation as long as asked. The numbers stand at the top of the
/// conversation and in the app's console output.
@MainActor @Observable
final class FrameTimes: NSObject {
    static let shared = FrameTimes()
    let enabled = ProcessInfo.processInfo.arguments.contains("-frameTimes")
    /// The longest frame after each thing that came, in ms.
    private(set) var longest: [Int] = []
    @ObservationIgnored private var came: [Double] = []
    @ObservationIgnored private var frames: [(at: Double, took: Double)] = []
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var before = 0.0
    private static let watched = 0.4, most = 12

    func start() {
        guard enabled, link == nil else { return }
        let l = CADisplayLink(target: self, selector: #selector(frame))
        l.add(to: .main, forMode: .common)
        link = l
    }
    /// Something came at `at` (the system's uptime).
    func arrived(at: Double) { if enabled, longest.count + came.count < Self.most { came.append(at) } }

    @objc private func frame() {
        let now = ProcessInfo.processInfo.systemUptime
        if before > 0 { frames.append((now, now - before)) }
        before = now
        frames.removeAll { $0.at < now - 5 }
        guard let first = came.first, now - first > Self.watched else { return }
        came.removeFirst()
        longest.append(Int((frames.filter { $0.at > first && $0.at - $0.took < first + Self.watched }.map(\.took).max() ?? 0) * 1000))
        print("IW longest frame of arrival \(longest.count): \(longest.last!) ms")
        // For whoever measures without a console (`Scripts/pictures.sh`).
        try? longest.map(String.init).joined(separator: " ").write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-frame-times"), atomically: true, encoding: .utf8)
        if longest.count == Self.most { link?.invalidate(); link = nil }
    }
}

struct FrameTimesReport: View {
    private let times = FrameTimes.shared
    var body: some View {
        Text("Longest frame after each arrival, ms: " + times.longest.map(String.init).joined(separator: " "))
            .font(.caption2.monospaced()).padding(4).background(.background).allowsHitTesting(false)
            .accessibilityIdentifier("frame-times")
            .onAppear { times.start() }
    }
}
#endif
