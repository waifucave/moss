import UIKit

/// Something goes in above what is read (earlier messages): the scroll view keeps its distance from the top by itself, so what is read would be pushed down by as much as
/// came in. From `keep` on each change of the content's height moves the view by the same amount, in the layout that shows it; `settle` ends that, a frame later.
/// (`defaultScrollAnchor(.bottom, for: .sizeChanges)` doesn't do this: it holds only while the view is at the end.)
@MainActor final class KeptPlace {
    private weak var scroll: UIScrollView?
    private var watch: NSKeyValueObservation?
    /// The height of the content, and where the view stood in it.
    private var before: (height: CGFloat, offset: CGFloat) = (0, 0)

    func keep(in scroll: UIScrollView?) {
        guard let scroll else { return }
        self.scroll = scroll
        before = (scroll.contentSize.height, scroll.contentOffset.y)
        watch = scroll.observe(\.contentSize, options: [.new]) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.put() }
        }
    }

    func settle() {
        guard watch != nil else { return }
        watch = nil
        // Whatever else was laid out in that frame.
        put()
    }

    private func put() {
        guard let scroll, !scroll.isTracking else { return }
        let offset = before.offset + scroll.contentSize.height - before.height
        if abs(scroll.contentOffset.y - offset) > 0.1 { scroll.contentOffset.y = offset }
    }
}
