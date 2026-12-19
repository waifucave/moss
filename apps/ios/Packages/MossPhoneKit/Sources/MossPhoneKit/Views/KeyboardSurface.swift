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
        private let fade = CAGradientLayer()
        private var boundsObservation: NSKeyValueObservation?
        private var insetObservation: NSKeyValueObservation?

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
                    fade.colors = [UIColor.clear.cgColor, UIColor.black.cgColor]
                    boundsObservation = scroll.observe(\.bounds, options: [.initial, .new]) { [weak self] _, _ in
                        MainActor.assumeIsolated { self?.updateViewport() }
                    }
                    insetObservation = scroll.observe(\.contentInset, options: [.new]) { [weak self] _, _ in
                        MainActor.assumeIsolated { self?.updateViewport() }
                    }
                    scroll.panGestureRecognizer.addTarget(self, action: #selector(pan(_:)))
                    return
                }
                parent = view.superview
            }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            updateViewport()
        }

        // The scroll view itself owns its insets. Apply the ramp only above the unobscured
        // viewport, without adding any material or touching the composer or its actions.
        private func updateViewport() {
            guard let scroll = transcript else { return }
            if let lock, scroll.contentOffset.y < lock - 0.1 {
                scroll.contentOffset.y = lock
                return
            }
            guard scroll.layer.mask == nil || scroll.layer.mask === fade else { return }
            let top = min(scroll.bounds.height, max(0, scroll.adjustedContentInset.top))
            let height = max(1, scroll.bounds.height)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            fade.frame = scroll.bounds
            fade.startPoint = CGPoint(x: 0.5, y: max(0, top - 48) / height)
            fade.endPoint = CGPoint(x: 0.5, y: top / height)
            scroll.layer.mask = top > 1 ? fade : nil
            CATransaction.commit()
        }

        func detach() {
            boundsObservation = nil
            insetObservation = nil
            if transcript?.layer.mask === fade { transcript?.layer.mask = nil }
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
