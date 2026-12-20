import SwiftUI
import UIKit

/// A short transcript can still dismiss the keyboard interactively, but its rubber band must
/// not drag the last bubble through the field. Leave actual scrolling and long histories alone.
struct TranscriptPan: UIViewRepresentable {
    let edge: TranscriptHeaderEdge
    func makeUIView(context: Context) -> Marker {
        let marker = Marker()
        marker.edge = edge
        return marker
    }
    func updateUIView(_ uiView: Marker, context: Context) {}
    static func dismantleUIView(_ uiView: Marker, coordinator: ()) { uiView.detach() }

    final class Marker: UIView {
        weak var edge: TranscriptHeaderEdge?
        private weak var transcript: UIScrollView?
        private var lock: CGFloat?
        private var boundsObservation: NSKeyValueObservation?
        private var insetObservation: NSKeyValueObservation?
        private let titleFade = CAGradientLayer()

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
                    scroll.topEdgeEffect.isHidden = false
                    edge?.interaction.scrollView = scroll
                    titleFade.colors = [UIColor.clear.cgColor, UIColor.black.cgColor]
                    insetObservation = scroll.observe(\.contentInset, options: [.new]) { [weak self] _, _ in
                        MainActor.assumeIsolated { self?.updateViewport() }
                    }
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
            guard let scroll = transcript else { return }
            if let lock, scroll.contentOffset.y < lock - 0.1 {
                scroll.contentOffset.y = lock
                return
            }
            // UIKit's soft effect follows individual controls. Beside a narrow name it
            // leaves text legible. Finish the fade across the covered strip only, ending
            // before the first readable pixel. The bottom remains entirely system-owned.
            let height = scroll.bounds.height
            let top = scroll.adjustedContentInset.top
            guard scroll.layer.mask == nil || scroll.layer.mask === titleFade else { return }
            guard height > top, top > 20 else {
                if scroll.layer.mask === titleFade { scroll.layer.mask = nil }
                return
            }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            titleFade.frame = scroll.bounds
            titleFade.startPoint = CGPoint(x: 0.5, y: (top - 20) / height)
            titleFade.endPoint = CGPoint(x: 0.5, y: top / height)
            if scroll.layer.mask == nil { scroll.layer.mask = titleFade }
            CATransaction.commit()
        }

        func detach() {
            boundsObservation = nil
            insetObservation = nil
            if transcript?.layer.mask === titleFade { transcript?.layer.mask = nil }
            transcript?.panGestureRecognizer.removeTarget(self, action: #selector(pan(_:)))
            if edge?.interaction.scrollView === transcript { edge?.interaction.scrollView = nil }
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
