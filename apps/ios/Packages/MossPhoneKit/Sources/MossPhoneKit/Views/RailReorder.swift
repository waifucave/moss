import SwiftUI
import UIKit

/// Where the side panel's bots stand, and where a held one would land: rows of one height under each other, a thin line under the
/// pinned ones. Worked out over the list as it stood when the hold began, so nothing wanders while a bot is on its way.
struct RailPlaces: Equatable {
    static let row: CGFloat = 56, gap: CGFloat = 10, top: CGFloat = 8
    /// What the line adds between the two groups.
    static let line: CGFloat = 11
    let count: Int
    let pinned: Int
    /// The line stands: some are pinned and some aren't.
    let lined: Bool

    init(count: Int, pinned: Int) { self.count = count; self.pinned = pinned; lined = pinned > 0 && pinned < count }

    /// The middle of the row at `i`, with `pinned` rows above the line.
    func middle(_ i: Int, pinned: Int) -> CGFloat {
        Self.top + CGFloat(i) * (Self.row + Self.gap) + (lined && i >= pinned ? Self.line : 0) + Self.row / 2
    }
    private var lineY: CGFloat { Self.top + CGFloat(pinned) * (Self.row + Self.gap) + Self.line / 2 - Self.gap / 2 }

    struct Landing: Equatable { var at: Int; var place: BotOrder.Place }

    /// The row at `from` is held with its middle at `y`.
    func landing(from: Int, y: CGFloat) -> Landing {
        let at = (0..<count).filter { $0 != from && y > middle($0, pinned: pinned) }.count
        let above = pinned - (from < pinned ? 1 : 0)
        // Right at the line the line decides. With nothing pinned there is none, and nothing to join.
        let top = at < above || (at == above && (lined ? y < lineY : pinned > 0 && from < pinned))
        return Landing(at: at, place: BotOrder.Place(pinned: top, index: top ? at : at - above))
    }

    /// How fast the list moves on with the finger at `y`, in points a second: faster towards an edge.
    static func drift(y: CGFloat, top: CGFloat, bottom: CGFloat, reach: CGFloat = 56) -> CGFloat {
        if y < top + reach { return -min(1, (top + reach - y) / reach) * 540 }
        if y > bottom - reach { return min(1, (y - bottom + reach) / reach) * 540 }
        return 0
    }
}

/// Held for a moment the bot is lifted, and from then on it follows the finger; a finger that moves sooner scrolls the list or
/// swipes the panel, as ever.
struct HoldToMove: UIGestureRecognizerRepresentable {
    static let hold: TimeInterval = 0.38
    let began: (CGPoint) -> Void
    let moved: (CGPoint) -> Void
    let ended: (_ cancelled: Bool) -> Void

    /// The row's own button is in play from the first touch, and would keep a hold from ever being one. A scroll is the other way
    /// round: whichever is first keeps the finger.
    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            !(other is UIPanGestureRecognizer)
        }
    }
    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let recognizer = UILongPressGestureRecognizer()
        recognizer.minimumPressDuration = Self.hold
        recognizer.allowableMovement = 8
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        let point = context.converter.location(in: .named(HostRail.space))
        switch recognizer.state {
        case .began: began(point)
        case .changed: moved(point)
        case .ended: ended(false)
        case .cancelled, .failed: ended(true)
        default: break
        }
    }
}

/// The system's own menu, opened by us: a hold opens it only once the finger is lifted without having moved. It stands behind its
/// row only while its menu is up, so at rest there is no second, unnamed button behind a bot.
///
/// The menu is SwiftUI's: one that a `UIButton` of ours opens keeps the system's animations going, at every picture of the display, for as long as it stands
/// open (not each time: in two of six launches). SwiftUI opens one for a finger alone, and the button it makes for that is a `UIButton` too, which can be told to.
struct MenuDoor: UIViewRepresentable {
    struct Item { let id: String; let title: String; let icon: MossIcon; let act: @MainActor () -> Void }
    let items: [Item]
    let closed: @MainActor () -> Void

    struct Choices: View {
        let items: [Item]
        var body: some View {
            Menu {
                ForEach(items, id: \.id) { item in
                    Button(action: item.act) { Label { Text(verbatim: item.title) } icon: { Image(uiImage: item.icon.template(side: 20).withRenderingMode(.alwaysTemplate)) } }
                        .accessibilityIdentifier(item.id)
                }
            } label: { Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(.rect) }
                .menuStyle(.button).buttonStyle(.plain)
        }
    }

    final class Door: UIView {
        var closed: (@MainActor () -> Void)?
        private let host: UIHostingController<Choices>
        private var opens: Task<Void, Never>?

        init(_ items: [Item]) {
            host = UIHostingController(rootView: Choices(items: items))
            super.init(frame: .zero)
            host.safeAreaRegions = []
            host.view.backgroundColor = .clear
            host.view.frame = bounds
            host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            addSubview(host.view)
            accessibilityElementsHidden = true
        }
        required init?(coder: NSCoder) { nil }

        func offers(_ items: [Item]) {
            guard items.map({ $0.id + $0.title }) != host.rootView.items.map({ $0.id + $0.title }) else { return }
            host.rootView = Choices(items: items)
        }
        /// The menu grows out of the row, so it opens once the door has its place there.
        override func layoutSubviews() {
            super.layoutSubviews()
            guard opens == nil, window != nil, !bounds.isEmpty else { return }
            opens = Task { [weak self] in await self?.goes() }
        }
        private func goes() async {
            // (SwiftUI makes its button, and hands it the menu, as it draws the door for the first time.)
            for _ in 0..<60 where button(in: host.view)?.menu == nil { host.view.layoutIfNeeded(); try? await Task.sleep(for: .milliseconds(16)) }
            CalmWatch.note("door: button \(button(in: host.view) != nil) menu \(button(in: host.view)?.menu != nil)")
            guard let button = button(in: host.view) else { closed?(); return }
            button.performPrimaryAction()
            CalmWatch.note("door: opened, held \(button.isHeld)")
            // Nobody but its own button hears that it closes: it is asked while the menu is up. The door is taken away only when the menu has gone back into it.
            for _ in 0..<20 where !button.isHeld { try? await Task.sleep(for: .milliseconds(100)) }
            while button.isHeld, window != nil { try? await Task.sleep(for: .milliseconds(100)) }
            try? await Task.sleep(for: .milliseconds(350))
            CalmWatch.note("door: closed")
            closed?()
        }
        private func button(in view: UIView) -> UIButton? {
            if let it = view as? UIButton { return it }
            for under in view.subviews { if let it = button(in: under) { return it } }
            return nil
        }
    }

    func makeUIView(context: Context) -> Door { Door(items) }
    func updateUIView(_ door: Door, context: Context) { door.closed = closed; door.offers(items) }
    static func dismantleUIView(_ door: Door, coordinator: ()) { door.closed = nil }
}
