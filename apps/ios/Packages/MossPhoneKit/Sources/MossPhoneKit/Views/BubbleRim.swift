import SwiftUI
import UIKit

/// The thin rim of what stands on a bot's ground beside its words: a coding session, a table, a block of code. One and the same line around
/// all of them, following the bubble's corners: what is changed here changes on each.
enum BubbleRim {
    /// How much of the text's colour it takes: a step darker than the ground on light, lighter on dark.
    static let strength: CGFloat = 0.16
    static let width: CGFloat = 1
    /// Its colour as it stands on the bubble's ground. Solid, so that where two of its lines lie on each other they are one.
    static let colour = Color(uiColor: UIColor { traits in
        func parts(_ color: UIColor) -> (CGFloat, CGFloat, CGFloat) {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            color.resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a)
            return (r, g, b)
        }
        let ground = parts(UIColor(Theme.botBubble)), ink = parts(.label)
        return UIColor(red: ground.0 + (ink.0 - ground.0) * strength, green: ground.1 + (ink.1 - ground.1) * strength, blue: ground.2 + (ink.2 - ground.2) * strength, alpha: 1)
    })
    @MainActor static var shape: RoundedRectangle { RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous) }
    /// The line itself, as large as its room.
    @MainActor static var line: some View { shape.strokeBorder(colour, lineWidth: width).allowsHitTesting(false).accessibilityHidden(true) }
}

extension View {
    /// The rim around something with the bubble's corners.
    func bubbleRim(_ on: Bool = true) -> some View { overlay { if on { BubbleRim.line } } }
    /// The same rim on a card with corners of its own.
    func cardRim(_ radius: CGFloat) -> some View {
        overlay { RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(BubbleRim.colour, lineWidth: BubbleRim.width).allowsHitTesting(false).accessibilityHidden(true) }
    }
}
