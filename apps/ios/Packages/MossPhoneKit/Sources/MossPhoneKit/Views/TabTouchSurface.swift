import SwiftUI
import UIKit

/// The touches over the picture of a tab the person holds, and the system keyboard for typing into it. Both are plain
/// UIKit gesture recognisers and a key-input view; they report in the surface's own points and the model scales them.

/// A tap, a one-finger drag and a two-finger pan, reported as `TabGesture`s.
struct TabTouchSurface: UIViewRepresentable {
    var active: Bool
    /// A drag is said to begin where the finger came down, not where it was first seen to move.
    var fromStart = false
    var onGesture: (TabGesture, CGSize) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.backgroundColor = .clear
        let c = context.coordinator
        let tap = UITapGestureRecognizer(target: c, action: #selector(Coordinator.tapped(_:)))
        let drag = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.dragged(_:)))
        drag.minimumNumberOfTouches = 1; drag.maximumNumberOfTouches = 1
        let scroll = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.scrolled(_:)))
        scroll.minimumNumberOfTouches = 2; scroll.maximumNumberOfTouches = 2
        for g in [tap, drag, scroll] { v.addGestureRecognizer(g) }
        return v
    }

    func updateUIView(_ v: UIView, context: Context) {
        v.isUserInteractionEnabled = active
        context.coordinator.parent = self
    }

    final class Coordinator: NSObject {
        var parent: TabTouchSurface?
        private var lastScroll: CGPoint = .zero

        private func report(_ g: TabGesture, _ v: UIView?) {
            guard let v, let parent, parent.active else { return }
            parent.onGesture(g, v.bounds.size)
        }
        @objc func tapped(_ r: UITapGestureRecognizer) {
            if r.state == .ended { report(.tap(r.location(in: r.view)), r.view) }
        }
        @objc func dragged(_ r: UIPanGestureRecognizer) {
            let p = r.location(in: r.view)
            switch r.state {
            case .began:
                let moved = parent?.fromStart == true ? r.translation(in: r.view) : .zero
                report(.dragBegan(CGPoint(x: p.x - moved.x, y: p.y - moved.y)), r.view)
            case .changed: report(.dragMoved(p), r.view)
            case .ended, .cancelled, .failed: report(.dragEnded(p), r.view)
            default: break
            }
        }
        @objc func scrolled(_ r: UIPanGestureRecognizer) {
            let t = r.translation(in: r.view)
            switch r.state {
            case .began: lastScroll = .zero
            case .changed:
                report(.scroll(at: r.location(in: r.view), dx: Double(t.x - lastScroll.x), dy: Double(t.y - lastScroll.y)), r.view)
                lastScroll = t
            default: break
            }
        }
    }
}

/// An invisible view that takes the system keyboard while the tab is held, and hands what is typed to the model: text as
/// it is committed (a keyboard's IME included), return and backspace as keys.
struct TabKeyboard: UIViewRepresentable {
    var active: Bool
    var onText: (String) -> Void
    var onReturn: () -> Void
    var onBackspace: () -> Void

    func makeUIView(context: Context) -> KeyInputView { KeyInputView() }

    func updateUIView(_ v: KeyInputView, context: Context) {
        v.onText = onText; v.onReturn = onReturn; v.onBackspace = onBackspace
        v.wants(active)
    }

    final class KeyInputView: UIView, UIKeyInput {
        private var wanted = false
        /// Takes the keyboard, or lets it go. When its turn comes it looks again: by then a question may have opened, whose fields have the keyboard.
        func wants(_ on: Bool) {
            wanted = on
            if on, !isFirstResponder { DispatchQueue.main.async { [weak self] in if let self, self.wanted { _ = self.becomeFirstResponder() } } }
            if !on, isFirstResponder { _ = resignFirstResponder() }
        }
        var onText: (String) -> Void = { _ in }
        var onReturn: () -> Void = {}
        var onBackspace: () -> Void = {}
        override var canBecomeFirstResponder: Bool { true }
        var hasText: Bool { true }
        var keyboardType: UIKeyboardType = .default
        var autocorrectionType: UITextAutocorrectionType = .no
        var autocapitalizationType: UITextAutocapitalizationType = .none
        func insertText(_ text: String) { if text == "\n" { onReturn() } else { onText(text) } }
        func deleteBackward() { onBackspace() }
    }
}
