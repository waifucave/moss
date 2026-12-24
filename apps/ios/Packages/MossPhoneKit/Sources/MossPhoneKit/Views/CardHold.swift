import SwiftUI
import UIKit

/// A permission card someone has a finger on stays where it is (the computers' `card-hold.ts`): while the finger is down, and a
/// moment after it lifted, the conversation is drawn as it was when the finger came. What comes in meanwhile stands there once they
/// let go. Their own scrolling goes on as always, and their own message ends it. A question stands in the box's place, where nothing
/// that comes in moves it.
@MainActor @Observable final class CardHold {
    /// Gone only after this long: a press is made as the finger lifts, and it may come down again.
    static let left = Duration.milliseconds(250)

    /// What the conversation draws.
    struct Look {
        var messages: [ChatMessage], cards: [Card], question: AskQuestion?, writing: Bool
    }
    /// What is drawn while a card is held; none: what there is.
    private(set) var look: Look?
    @ObservationIgnored private(set) var held: String?
    /// What there is now, and the cards that still wait for an answer.
    @ObservationIgnored var live: Look?
    @ObservationIgnored var open: [String] = [] {
        didSet { if let held, !open.contains(held) { drop() } }
    }
    @ObservationIgnored private var leaving: Task<Void, Never>?

    /// Where a finger came down, in the window; none: the last one lifted.
    func touched(_ at: CGPoint?) {
        if let at {
            guard let card = open.first(where: { frames[$0]?.contains(at) == true }) else { return }
            leaving?.cancel(); leaving = nil
            guard look == nil, let live else { return }
            held = card
            look = live
        } else if look != nil {
            leaving?.cancel()
            leaving = Task { [weak self] in
                try? await Task.sleep(for: Self.left)
                if !Task.isCancelled { self?.drop() }
            }
        }
    }
    func drop() {
        leaving?.cancel(); leaving = nil
        held = nil
        if look != nil { look = nil }
    }

    // MARK: A card nobody touches

    /// Where a card stands: in the conversation, and on the screen.
    struct Stand: Equatable { var content: CGFloat, screen: CGRect }
    @ObservationIgnored private var frames: [String: CGRect] = [:]
    @ObservationIgnored private var newest = ""
    @ObservationIgnored private var cameAt = 0.0

    /// What came in above the cards doesn't push them down: the view goes the same way. `newest` names the newest message as it is now;
    /// `goes`: the conversation goes to its end anyway.
    func stands(_ id: String, _ was: Stand, _ now: Stand, newest: String, goes: Bool, in scroll: UIScrollView?) {
        let time = ProcessInfo.processInfo.systemUptime
        if newest != self.newest { cameAt = self.newest.isEmpty ? 0 : time; self.newest = newest }
        defer { frames[id] = now.screen }
        guard !goes, time - cameAt < 0.5, abs(now.content - was.content) > 0.5, let scroll, !scroll.isDragging, !scroll.isDecelerating else { return }
        let sight = scroll.convert(scroll.bounds.inset(by: scroll.adjustedContentInset), to: nil)
        // The cards stand together: the first one in sight speaks for all.
        guard open.first(where: { id2 in (id2 == id ? was.screen : frames[id2] ?? .null).intersects(sight) }) == id else { return }
        let by = now.screen.minY - was.screen.minY
        if abs(by) > 0.5 { scroll.contentOffset.y += by }
    }
}

/// Tells where a finger came down on the conversation and when the last one lifted, and takes nothing from anyone.
final class TouchWatch: UIGestureRecognizer, UIGestureRecognizerDelegate {
    var changed: ((CGPoint?) -> Void)?
    private var down: Set<UITouch> = []

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesEnded = false
        delegate = self
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        down.formUnion(touches)
        for t in touches { changed?(t.location(in: nil)) }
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
