import SwiftUI
import UIKit

/// The permission card in the message box stays there while a finger is on it (the computers' `card-hold.ts`), and a moment after it lifted: a card
/// that was answered elsewhere or withdrawn meanwhile makes room for the next one only then. What comes into the conversation moves no card:
/// the box stands under it.
@MainActor @Observable final class CardHold {
    /// Gone only after this long: a press is made as the finger lifts, and it may come down again.
    static let left = Duration.milliseconds(250)

    /// The card that is held; none: the one that waits stands there.
    private(set) var card: Card?
    /// The card that waits, whoever has a finger where.
    @ObservationIgnored var asking: Card? {
        // The person answered it: nothing is under a finger any more.
        didSet { if !down, let card, asking?.id != card.id { drop() } }
    }
    /// The person speaks into the message box: a card or a question takes its place when they are done.
    var speaking = false
    @ObservationIgnored private var down = false
    @ObservationIgnored private var leaving: Task<Void, Never>?

    /// A finger came down on the card, or the last one lifted.
    func touched(_ on: Bool) {
        down = on
        leaving?.cancel(); leaving = nil
        if on { if card == nil { card = asking } } else if card != nil {
            leaving = Task { [weak self] in
                await OwnQueue.link.pause(for: Self.left)
                if !Task.isCancelled { self?.drop() }
            }
        }
    }
    func drop() {
        leaving?.cancel(); leaving = nil
        down = false
        if card != nil { card = nil }
    }
}

/// Hears the fingers on the scroll view it stands in (the card's, in the message box), or, where the card doesn't scroll as one, on its own place.
struct CardTouches: UIViewRepresentable {
    var onItsPlace = false
    let changed: (Bool) -> Void
    final class Marker: UIView {
        let watch = TouchWatch()
        var onItsPlace = false
        override func didMoveToWindow() {
            super.didMoveToWindow()
            watch.place = onItsPlace ? self : nil
            let heard: UIView? = onItsPlace ? window : sequence(first: superview, next: { $0?.superview }).lazy.compactMap({ $0 as? UIScrollView }).first
            guard window != nil, let heard else {
                watch.view?.removeGestureRecognizer(watch); return
            }
            if watch.view !== heard { heard.addGestureRecognizer(watch) }
        }
    }
    func makeUIView(context: Context) -> Marker { let m = Marker(); m.isUserInteractionEnabled = false; m.onItsPlace = onItsPlace; updateUIView(m, context: context); return m }
    func updateUIView(_ marker: Marker, context: Context) { marker.watch.changed = { [changed] in changed($0 != nil) } }
}

/// Tells where a finger came down on its view and when the last one lifted, and takes nothing from anyone.
final class TouchWatch: UIGestureRecognizer, UIGestureRecognizerDelegate {
    var changed: ((CGPoint?) -> Void)?
    /// Only what comes down inside this view counts; none: anywhere on the view it listens to.
    weak var place: UIView?
    private var down: Set<UITouch> = []

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesEnded = false
        delegate = self
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        let mine = touches.filter { t in place.map { $0.bounds.contains(t.location(in: $0)) } ?? true }
        down.formUnion(mine)
        for t in mine { changed?(t.location(in: nil)) }
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { lifted(touches) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { lifted(touches) }
    private func lifted(_ touches: Set<UITouch>) {
        down.subtract(touches)
        if down.isEmpty { state = .failed; changed?(nil) }
    }
    override func reset() {
        super.reset()
        if !down.isEmpty { down = []; changed?(nil) }
    }
    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}
