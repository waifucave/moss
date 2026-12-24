import SwiftUI
import UIKit

/// A short transcript can still dismiss the keyboard interactively, but its rubber band must
/// not drag the last bubble through the field. Leave actual scrolling and long histories alone.
struct TranscriptPan: UIViewRepresentable {
    let edge: TranscriptEdges
    func makeUIView(context: Context) -> Marker {
        let marker = Marker()
        marker.edge = edge
        return marker
    }
    func updateUIView(_ uiView: Marker, context: Context) {}
    static func dismantleUIView(_ uiView: Marker, coordinator: ()) { uiView.detach() }

    final class Marker: UIView {
        weak var edge: TranscriptEdges?
        private weak var transcript: UIScrollView?
        private var keyboardVisible = false
        private var dismissing = false
        private var boundsObservation: NSKeyValueObservation?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            detach()
            guard window != nil else { return }
            var parent = superview
            while let view = parent {
                if let scroll = view as? UIScrollView {
                    transcript = scroll
                    NotificationCenter.default.addObserver(self, selector: #selector(keyboardShown(_:)),
                        name: UIResponder.keyboardWillShowNotification, object: nil)
                    NotificationCenter.default.addObserver(self, selector: #selector(keyboardHidden(_:)),
                        name: UIResponder.keyboardDidHideNotification, object: nil)
                    scroll.keyboardLayoutGuide.keyboardDismissPadding = ComposerView.restingHeight + ComposerMetrics.lift
                    scroll.bottomEdgeEffect.style = .soft
                    scroll.bottomEdgeEffect.isHidden = false
                    scroll.topEdgeEffect.style = .soft
                    scroll.topEdgeEffect.isHidden = false
                    edge?.top.scrollView = scroll
                    edge?.bottom.scrollView = scroll
                    boundsObservation = scroll.observe(\.bounds, options: [.initial, .new]) { [weak self] _, _ in
                        MainActor.assumeIsolated { self?.updateViewport() }
                    }
                    scroll.panGestureRecognizer.addTarget(self, action: #selector(pan(_:)))
                    if let touches = edge?.touches, touches.view !== scroll { scroll.addGestureRecognizer(touches) }
                    return
                }
                parent = view.superview
            }
        }

        @objc private func keyboardShown(_ notification: Notification) { keyboardVisible = true }
        @objc private func keyboardHidden(_ notification: Notification) {
            keyboardVisible = false
            dismissing = false
        }

        private func updateViewport() {
            guard dismissing, let scroll = transcript else { return }
            // Only clamp pull-past-the-top. Account for the changing alignment
            // inset of a short transcript throughout interactive dismissal.
            let minimum = -scroll.adjustedContentInset.top
            if scroll.contentOffset.y < minimum - 0.1 { scroll.contentOffset.y = minimum }
        }

        func detach() {
            boundsObservation = nil
            transcript?.panGestureRecognizer.removeTarget(self, action: #selector(pan(_:)))
            if edge?.top.scrollView === transcript { edge?.top.scrollView = nil }
            if edge?.bottom.scrollView === transcript { edge?.bottom.scrollView = nil }
            transcript = nil
            NotificationCenter.default.removeObserver(self, name: UIResponder.keyboardWillShowNotification, object: nil)
            NotificationCenter.default.removeObserver(self, name: UIResponder.keyboardDidHideNotification, object: nil)
            keyboardVisible = false
            dismissing = false
        }

        @objc private func pan(_ gesture: UIPanGestureRecognizer) {
            if gesture.state == .began {
                dismissing = keyboardVisible && gesture.velocity(in: gesture.view).y > 0
            }
            updateViewport()
            if gesture.state != .began && gesture.state != .changed { dismissing = false }
        }
    }
}
