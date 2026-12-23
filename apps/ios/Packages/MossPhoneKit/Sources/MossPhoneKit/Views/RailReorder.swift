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
struct MenuDoor: UIViewRepresentable {
    struct Item { let id: String; let title: String; let icon: MossIcon; let act: @MainActor () -> Void }
    let items: [Item]
    let closed: @MainActor () -> Void

    final class Door: UIButton {
        var closed: (@MainActor () -> Void)?
        private var opened = false
        /// The menu grows out of the row, so it opens once the door has its place there.
        override func layoutSubviews() {
            super.layoutSubviews()
            guard !opened, window != nil, !bounds.isEmpty else { return }
            opened = true
            DispatchQueue.main.async { [weak self] in self?.performPrimaryAction() }
        }
        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration,
                                             animator: (any UIContextMenuInteractionAnimating)?) {
            super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
            // Taken away only when the menu has gone back into it.
            if let animator { animator.addCompletion { [closed] in closed?() } } else { closed?() }
        }
    }

    func makeUIView(context: Context) -> Door {
        let door = Door(type: .custom)
        door.showsMenuAsPrimaryAction = true
        door.isAccessibilityElement = false
        return door
    }

    func updateUIView(_ door: Door, context: Context) {
        door.closed = closed
        door.menu = UIMenu(children: items.map { item in
            let action = UIAction(title: item.title, image: item.icon.template(side: 20).withRenderingMode(.alwaysTemplate)) { _ in item.act() }
            action.accessibilityIdentifier = item.id
            return action
        })
    }
}
