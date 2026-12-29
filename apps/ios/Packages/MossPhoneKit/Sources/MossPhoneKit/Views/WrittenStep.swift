import SwiftUI
import UIKit

/// How a bot's step takes the place of the one before: the old words blur away while the new ones come into focus, each
/// where it stands (Apple's own Blur Replace also shrinks and grows them), and the bubble goes to their width in the same movement. Then they stand, and a soft light runs through them while the bot is still at
/// it. The desktop's `writtenStep.ts` holds the same times.
enum WrittenStep {
    /// How long the change takes (ms).
    static let change = 400.0
    static var animation: Animation { .smooth(duration: change / 1000) }
    /// The light: how long it takes through the words, how long it is away (s), and how wide it is, as a part of the words.
    enum Light { static let sweep = 1.7, rest = 0.9, band: CGFloat = 0.5 }
}

/// Out of focus and gone, or in focus and there.
struct BlurFade: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        content.blur(radius: phase.isIdentity ? 0 : 7).opacity(phase.isIdentity ? 1 : 0)
    }
}

/// The soft light that runs through a step's words. The system moves it by itself: the app draws nothing for it, and there is none while
/// the bubble is out of sight. It is a cover in the bubble's own colour, seen only where there are letters: on dark it keeps them grey
/// and lets them through where the light is; on light it lets them be and makes them paler there.
struct StepLight: UIViewRepresentable {
    func makeUIView(context: Context) -> Cover { Cover() }
    func updateUIView(_ view: Cover, context: Context) {}

    final class Cover: UIView {
        private let light = CAGradientLayer()
        private var made = CGSize.zero
        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            clipsToBounds = true
            accessibilityElementsHidden = true
            light.startPoint = CGPoint(x: 0, y: 0.5); light.endPoint = CGPoint(x: 1, y: 0.5)
            layer.addSublayer(light)
            colour()
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: Cover, _) in view.colour() }
        }
        required init?(coder: NSCoder) { nil }

        private func colour() {
            let dark = traitCollection.userInterfaceStyle == .dark, ground = UIColor(Theme.botBubble).resolvedColor(with: traitCollection)
            let kept = ground.withAlphaComponent(dark ? Theme.stepCover : 0).cgColor, lit = ground.withAlphaComponent(dark ? 0 : 0.62).cgColor
            light.colors = [kept, kept, lit, kept, kept]
        }
        override func layoutSubviews() {
            super.layoutSubviews()
            guard bounds.size != made, bounds.width > 0 else { return }
            made = bounds.size
            // It covers the words wherever the light in its middle is.
            let w = bounds.width, band = w * WrittenStep.Light.band, all = 2 * w + band
            CATransaction.begin(); CATransaction.setDisableActions(true)
            light.frame = CGRect(x: -(w + band), y: 0, width: all, height: bounds.height)
            light.locations = [0, NSNumber(value: Double(w / all)), 0.5, NSNumber(value: Double((w + band) / all)), 1]
            CATransaction.commit()
            let sweep = CABasicAnimation(keyPath: "position.x")
            sweep.fromValue = light.position.x; sweep.toValue = light.position.x + w + band
            sweep.beginTime = WrittenStep.Light.rest; sweep.duration = WrittenStep.Light.sweep
            let again = CAAnimationGroup()
            again.animations = [sweep]
            again.duration = WrittenStep.Light.rest + WrittenStep.Light.sweep
            again.repeatCount = .infinity
            again.isRemovedOnCompletion = false
            again.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
            light.add(again, forKey: "light")
        }
    }
}
