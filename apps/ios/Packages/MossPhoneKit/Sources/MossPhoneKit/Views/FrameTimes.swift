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

    /// All that is measured has come: the sample conversation falls silent then, so an app that is behind catches up and can be read.
    var hasAll: Bool { enabled && longest.count + came.count >= Self.most }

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
        // For whoever measures without a console (`Scripts/pictures.sh`), or without asking an app that is behind (`-frameTimesFile`).
        let file = UserDefaults.standard.string(forKey: "frameTimesFile").map { URL(fileURLWithPath: $0) } ?? FileManager.default.temporaryDirectory.appendingPathComponent("moss-frame-times")
        try? longest.map(String.init).joined(separator: " ").write(to: file, atomically: true, encoding: .utf8)
        if longest.count == Self.most { link?.invalidate(); link = nil }
    }
}

/// Reads back through the open conversation by itself, `-readBack` with the points a second, for four seconds after it has settled: how
/// long the frames took, and whether a far block's empty space was ever in sight.
struct ReadsBack: ViewModifier {
    let sight: BlockSight
    @State private var position = ScrollPosition()
    @State private var said = ""
    @State private var place = Place()
    private struct Shape: Equatable { var y: CGFloat, content: CGFloat, height: CGFloat }
    @MainActor private final class Place { var shape = Shape(y: 0, content: 0, height: 0) }
    private static let speed = UserDefaults.standard.double(forKey: "readBack")
    /// Seconds before it begins (`-readBackAfter`): longer where something is to stand first.
    private static let after = UserDefaults.standard.double(forKey: "readBackAfter")
    func body(content: Content) -> some View {
        if Self.speed > 0 {
            content
                .scrollPosition($position)
                .onScrollGeometryChange(for: Shape.self) { .init(y: $0.contentOffset.y, content: $0.contentSize.height, height: $0.containerSize.height) } action: { _, now in place.shape = now }
                .overlay(alignment: .top) { Text("Read back: " + said).font(.caption2.monospaced()).background(.background).allowsHitTesting(false).accessibilityIdentifier("read-back") }
                .task { await read() }
        } else { content }
    }
    private func read() async {
        try? await Task.sleep(for: .seconds(max(8, Self.after)))
        let from = place.shape.y, start = ProcessInfo.processInfo.systemUptime
        var before = start, took: [Double] = [], empties = 0, most: CGFloat = 0
        while before - start < 4, place.shape.y > 1 {
            position.scrollTo(y: max(0, from - CGFloat((before - start) * Self.speed)))
            await FrameClock.presented()
            let now = ProcessInfo.processInfo.systemUptime, s = place.shape
            took.append(now - before)
            before = now
            let empty = sight.empty(above: s.content - s.y - s.height, height: s.height)
            if empty > 1 { empties += 1; most = max(most, empty) }
        }
        let sorted = took.sorted()
        func ms(_ s: Double) -> Int { Int(s * 1000) }
        said = "went \(Int(from - place.shape.y)) of \(Int(from)) in \(took.count) steps; ms middle \(ms(sorted.isEmpty ? 0 : sorted[sorted.count / 2])) most \(ms(sorted.last ?? 0)) over 50: \(took.filter { $0 > 0.05 }.count); empty in sight \(empties) times, most \(Int(most)) points"
        print("IW read back at \(Int(Self.speed)): \(said)")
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
