import SwiftUI
import UIKit

/// A short transcript can still dismiss the keyboard interactively, but its rubber band must
/// not drag the last bubble through the field. Leave actual scrolling and long histories alone.
struct TranscriptPan: UIViewRepresentable {
    func makeUIView(context: Context) -> Marker { Marker() }
    func updateUIView(_ uiView: Marker, context: Context) {}
    static func dismantleUIView(_ uiView: Marker, coordinator: ()) { uiView.detach() }

    final class Marker: UIView {
        private weak var transcript: UIScrollView?
        private var lock: CGFloat?
        private var boundsObservation: NSKeyValueObservation?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            detach()
            guard window != nil else { return }
            var parent = superview
            while let view = parent {
                if let scroll = view as? UIScrollView {
                    transcript = scroll
                    #if DEBUG
                    if KeyboardTrace.shared.enabled { KeyboardTrace.shared.surface = window }
                    #endif
                    scroll.keyboardLayoutGuide.keyboardDismissPadding = ComposerView.restingHeight + ComposerMetrics.lift
                    scroll.bottomEdgeEffect.style = .soft
                    scroll.topEdgeEffect.style = .soft
                    boundsObservation = scroll.observe(\.bounds, options: [.initial, .new]) { [weak self] _, _ in
                        MainActor.assumeIsolated { self?.updateViewport() }
                    }
                    scroll.panGestureRecognizer.addTarget(self, action: #selector(pan(_:)))
                    return
                }
                parent = view.superview
            }
        }

        private func updateViewport() {
            if let scroll = transcript, let lock, scroll.contentOffset.y < lock - 0.1 {
                scroll.contentOffset.y = lock
            }
        }

        func detach() {
            boundsObservation = nil
            transcript?.panGestureRecognizer.removeTarget(self, action: #selector(pan(_:)))
            transcript = nil
            lock = nil
        }

        @objc private func pan(_ gesture: UIPanGestureRecognizer) {
            guard let scroll = transcript else { return }
            if gesture.state == .began {
                let insets = scroll.adjustedContentInset
                let fits = scroll.contentSize.height + insets.top + insets.bottom <= scroll.bounds.height + 1
                let up = window.map { $0.keyboardLayoutGuide.layoutFrame.height > $0.safeAreaInsets.bottom + 1 } ?? false
                lock = fits && up && gesture.velocity(in: scroll).y > 0 ? -insets.top : nil
            }
            if let lock, scroll.contentOffset.y < lock { scroll.contentOffset.y = lock }
            if gesture.state != .began && gesture.state != .changed { lock = nil }
        }
    }
}
