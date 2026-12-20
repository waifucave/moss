#if DEBUG
import SwiftUI
import UIKit

/// Read the presentation tree, not the final frames UIKit installs at animation start.
@MainActor @Observable
final class KeyboardTrace: NSObject {
    static let shared = KeyboardTrace()
    let enabled = ProcessInfo.processInfo.arguments.contains("-measureKeyboard")
    @ObservationIgnored private var keyboardTop: CGFloat = -1
    @ObservationIgnored weak var message: UIView?
    @ObservationIgnored weak var composer: UIView?
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var samples = [String]()
    private(set) var report = ""

    func begin(_ notification: Notification) {
        if let rect = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
           let window = composer?.window {
            keyboardTop = window.convert(rect, from: window.screen.coordinateSpace).minY
        }
        guard link == nil else { return }
        samples.removeAll()
        report = ""
        let timer = CADisplayLink(target: self, selector: #selector(sample))
        timer.add(to: .main, forMode: .common)
        link = timer
        sample()
    }

    @objc private func sample() {
        guard let message, let composer, let window = message.window, window === composer.window,
              let root = window.layer.presentation(), let m = message.layer.presentation(),
              let c = composer.layer.presentation() else { return }
        let bottom = m.convert(m.bounds, to: root).maxY
        let top = c.convert(c.bounds, to: root).minY
        samples.append(String(format: "%.4f,%.2f,%.2f,%.2f", CACurrentMediaTime(), bottom, top, keyboardTop))
        if samples.count > 2400 { finish() }
    }

    func finish() {
        link?.invalidate()
        link = nil
        report = samples.joined(separator: "|")
    }
}

struct KeyboardMarker: UIViewRepresentable {
    let composer: Bool
    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.isUserInteractionEnabled = false
        return v
    }
    func updateUIView(_ uiView: UIView, context: Context) {
        if composer { KeyboardTrace.shared.composer = uiView }
        else { KeyboardTrace.shared.message = uiView }
    }
}

struct KeyboardReport: View {
    private let trace = KeyboardTrace.shared
    var body: some View {
        Text("Frames").font(.caption2).allowsHitTesting(false)
            .accessibilityIdentifier("keyboard-frames")
            .accessibilityLabel(trace.report.isEmpty ? "Waiting" : trace.report)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { event in trace.begin(event) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in trace.finish() }
            .onDisappear { trace.finish() }
    }
}

/// Independent of SwiftUI’s pageBounds: this is the physical window's safe rectangle.
struct WindowEdgeProbe: UIViewRepresentable {
    func makeUIView(context: Context) -> Marker { Marker() }
    func updateUIView(_ uiView: Marker, context: Context) { uiView.setNeedsLayout() }

    final class Marker: UIView {
        override func layoutSubviews() {
            super.layoutSubviews()
            guard let window else { return }
            let safe = window.safeAreaLayoutGuide.layoutFrame
            isAccessibilityElement = true
            accessibilityIdentifier = "window-safe-edges"
            accessibilityLabel = "\(safe.minY),\(safe.maxY)"
        }
    }
}
#endif
