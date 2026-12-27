import SwiftUI
import UIKit

/// A short transcript can still dismiss the keyboard interactively, but its rubber band must
/// not drag the last bubble through the field. Leave actual scrolling and long histories alone.
/// And the conversation goes as far as the finger: the system counts from where it recognised the drag, and when the app was busy as the finger went down
/// most of a short drag was missing (as `HorizontalPan` says of a swipe).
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
        private let touch = TouchDown()
        /// What the drag was short of when it was recognised, until the system has gone it.
        private var owed: CGFloat = 0
        /// Where the conversation stood then.
        private var stood: CGFloat = 0
        /// Whether this drag was put right, and when its finger last moved, by its own time.
        private var righted = false
        private var moved: TimeInterval = 0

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
                    scroll.addGestureRecognizer(touch)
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
            transcript?.removeGestureRecognizer(touch)
            if edge?.top.scrollView === transcript { edge?.top.scrollView = nil }
            if edge?.bottom.scrollView === transcript { edge?.bottom.scrollView = nil }
            transcript = nil
            NotificationCenter.default.removeObserver(self, name: UIResponder.keyboardWillShowNotification, object: nil)
            NotificationCenter.default.removeObserver(self, name: UIResponder.keyboardDidHideNotification, object: nil)
            keyboardVisible = false
            dismissing = false
        }

        /// From the conversation's top to its end.
        private func way(_ scroll: UIScrollView) -> ClosedRange<CGFloat> {
            let top = -scroll.adjustedContentInset.top
            return top...max(top, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height)
        }

        @objc private func pan(_ gesture: UIPanGestureRecognizer) {
            // (The system takes what was put right for speed, and threw the conversation on from under a finger that had come to rest.)
            defer {
                if gesture.state == .began || gesture.state == .changed { moved = touch.time }
                // (Past its end it springs back by itself.)
                else if gesture.state == .ended, righted, touch.time - moved > 0.1, let scroll = transcript, way(scroll).contains(scroll.contentOffset.y) {
                    scroll.setContentOffset(scroll.contentOffset, animated: false)
                }
            }
            if gesture.state == .began {
                righted = false
                dismissing = keyboardVisible && gesture.velocity(in: gesture.view).y > 0
                let gone = gesture.translation(in: nil)
                let missing = gesture.location(in: nil).y - touch.down.y - gone.y
                // (A short way is always missing, by which the system tells a drag from a press.)
                if gesture.numberOfTouches <= 1, abs(missing) > TouchDown.slack {
                    gesture.setTranslation(CGPoint(x: gone.x, y: gone.y + missing), in: nil)
                    righted = true
                    owed = missing
                    stood = transcript?.contentOffset.y ?? 0
                } else { owed = 0 }
            } else if gesture.state == .changed {
                // (The system went that way itself, with the finger's next step.)
                owed = 0
            } else if gesture.state == .ended, owed != 0, let scroll = transcript {
                // The finger was up before the app had caught up, and no step of it came. At times the system goes the way as it ends.
                defer { owed = 0 }
                guard abs(scroll.contentOffset.y - stood) < abs(owed) / 2 else { return updateViewport() }
                let way = way(scroll)
                scroll.contentOffset.y = min(max(scroll.contentOffset.y - owed, way.lowerBound), way.upperBound)
            }
            updateViewport()
            if gesture.state != .began && gesture.state != .changed { dismissing = false }
        }
    }
}

/// Where a finger went down, in the window, and the time of what it did last. It recognises nothing.
private final class TouchDown: UIGestureRecognizer {
    static let slack: CGFloat = 20
    private(set) var down = CGPoint.zero
    private weak var finger: UITouch?
    var time: TimeInterval { finger?.timestamp ?? 0 }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if let touch = touches.first { down = touch.location(in: nil); finger = touch }
        state = .failed
    }
}
