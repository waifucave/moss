import SwiftUI
import UIKit

extension View {
    /// Tests only (`-restWatch`): of each ten seconds since the start, how much of the processor the app used and what still moved at their end.
    func restWatched() -> some View {
        #if DEBUG
        modifier(RestWatched())
        #else
        self
        #endif
    }
}

#if DEBUG
private struct RestWatched: ViewModifier {
    func body(content: Content) -> some View {
        let asked = ProcessInfo.processInfo.arguments
        if asked.contains("-restWatch") {
            Group { if asked.contains("-emptyPage") { EmptyMenuPage() } else { content } }.overlay(alignment: .top) { RestLabel() }
        } else { content }
    }
}

/// A page of the system's own parts alone, with a menu: what the simulator does by itself.
private struct EmptyMenuPage: View {
    var body: some View {
        NavigationStack {
            Text(verbatim: "Empty")
                .toolbar { ToolbarItem(placement: .topBarTrailing) { Menu {
                    Button("One") {}
                    Button("Two") {}
                    // As the sessions' list has them: menus within the menu, in a part of its own.
                    if ProcessInfo.processInfo.arguments.contains("-menusWithin") {
                        Section {
                            Menu("Three") { Button("Four") {} }
                            Menu("Five") { Button("Six") {} }
                            Button("Seven") {}
                        }
                    }
                } label: { Image(systemName: "ellipsis") }.accessibilityIdentifier("empty-menu") } }
        }
    }
}

private struct RestLabel: View {
    @State private var said: [String] = []
    var body: some View {
        Text(verbatim: "Rest").font(.caption2).opacity(0.02).accessibilityIdentifier("rest-watch").accessibilityLabel(said.joined(separator: "\n")).allowsHitTesting(false)
            .task {
                var used = RestWatch.used(), faces = FaceProbe.work.withLock { $0 }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(10))
                    let now = RestWatch.used(), drawn = FaceProbe.work.withLock { $0 }
                    said.append(String(format: "cpu=%.1f%% ", (now - used) * 10)
                        + String(format: "faces=%d/10s work=%.1f%% ", drawn.pictures - faces.pictures, Double(drawn.nanoseconds - faces.nanoseconds) / 100_000_000) + RestWatch.moves())
                    faces = drawn
                    used = RestWatch.used()
                }
            }
    }
}

@MainActor private enum RestWatch {
    /// The app's own processor time, in seconds.
    static func used() -> Double {
        var r = rusage()
        getrusage(RUSAGE_SELF, &r)
        return Double(r.ru_utime.tv_sec + r.ru_stime.tv_sec) + Double(r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1_000_000
    }
    /// Each layer that carries an animation: whose it is, which, how long and how often.
    static func moves() -> String {
        var seen: [String: Int] = [:]
        func walk(_ layer: CALayer, _ owner: String) {
            let owner = (layer.delegate as? UIView).map { String(describing: type(of: $0)).prefix(60) }.map(String.init) ?? owner
            for key in layer.animationKeys() ?? [] {
                guard let a = layer.animation(forKey: key) else { continue }
                seen["\(owner)/\(key):\(String(format: "%.1f", a.duration))s x\(a.repeatCount.isInfinite || a.repeatCount > 1e6 ? "always" : String(format: "%.0f", a.repeatCount))\(layer.isHidden || layer.opacity == 0 ? " unseen" : "")", default: 0] += 1
            }
            for sub in layer.sublayers ?? [] { walk(sub, owner) }
        }
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) { for window in scene.windows { walk(window.layer, "window") } }
        return "moves=" + (seen.isEmpty ? "none" : seen.sorted { $0.key < $1.key }.prefix(24).map { "\($0.key) (\($0.value))" }.joined(separator: "; "))
    }
}
#endif
