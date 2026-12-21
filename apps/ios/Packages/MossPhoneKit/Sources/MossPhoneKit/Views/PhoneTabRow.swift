import SwiftUI
import UIKit

struct PhoneTabRow<Choice: Hashable>: UIViewRepresentable {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    var shardChoice: Choice? = nil
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale
    @Environment(\.personalShard) private var design
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeUIView(context: Context) -> PhoneTabStrip {
        PhoneTabStrip(titles: items.map { $0.1 })
    }

    func updateUIView(_ strip: PhoneTabStrip, context: Context) {
        strip.choose = { selection = items[$0].0 }
        strip.reduceMotion = reduceMotion || Motion.stillForTests
        if strip.renderedScheme != scheme || strip.renderedScale != scale || strip.renderedDesign != design {
            let config = UIImage.SymbolConfiguration(pointSize: 19, weight: .medium)
            for (index, item) in items.enumerated() {
                if item.0 == shardChoice {
                    let renderer = ImageRenderer(content: ShardFrame(size: 23, time: nil)
                        .environment(\.personalShard, design).environment(\.colorScheme, scheme))
                    renderer.scale = scale
                    let image = renderer.uiImage?.withRenderingMode(.alwaysOriginal) ?? UIImage(systemName: item.2)
                    strip.setIcon(index, outline: image, filled: image)
                } else {
                    let icon = UIImage(systemName: item.2, withConfiguration: config)
                    let filled = UIImage(systemName: item.2 + ".fill", withConfiguration: config)
                    strip.setIcon(index, outline: icon, filled: filled ?? icon)
                }
            }
            strip.renderedScheme = scheme
            strip.renderedScale = scale
            strip.renderedDesign = design
        }
        if let index = items.firstIndex(where: { $0.0 == selection }) {
            strip.select(index)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PhoneTabStrip, context: Context) -> CGSize? {
        CGSize(width: min(proposal.width ?? 252, 252), height: 44)
    }
}

/// The glass travels across fixed buttons, revealing a magnified, filled
/// version of just the parts of the icons inside its edge.
final class PhoneTabStrip: UIView {
    var choose: ((Int) -> Void)?
    var reduceMotion = false
    var renderedScheme: ColorScheme?
    var renderedScale: CGFloat?
    var renderedDesign: ShardDesign?

    private static let restingSize = CGSize(width: 66, height: 41)
    private let buttons: [UIButton]
    private let filledIcons: [UIImageView]
    private let outlines = UIView()
    private let cutout = UIImageView()
    private let mark = UIView()
    private let lens = UIVisualEffectView(effect: nil)
    private lazy var feedback = UISelectionFeedbackGenerator(view: self)
    private var selected = 0
    private var preview: Int?

    init(titles: [String]) {
        buttons = titles.map { title in
            let button = UIButton(type: .custom)
            button.tintColor = .label
            button.accessibilityLabel = title
            return button
        }
        filledIcons = titles.map { _ in UIImageView() }
        super.init(frame: .zero)
        accessibilityIdentifier = "phone-tabs"
        accessibilityContainerType = .semanticGroup
        accessibilityElements = buttons
        outlines.mask = cutout
        addSubview(outlines)
        for (index, button) in buttons.enumerated() {
            button.isSelected = index == selected
            button.addAction(UIAction { [weak self] _ in self?.choose?(index) }, for: .primaryActionTriggered)
            outlines.addSubview(button)
        }
        mark.isUserInteractionEnabled = false
        mark.clipsToBounds = true
        mark.cornerConfiguration = .capsule()
        mark.tintColor = .label
        mark.backgroundColor = .secondarySystemFill
        for icon in filledIcons { mark.addSubview(icon) }
        // Let the glass refract the page and the edges of the outlines.
        // Putting it over the artwork also blurs and reflects the centre.
        lens.isUserInteractionEnabled = false
        lens.cornerConfiguration = .capsule()
        addSubview(lens)
        addSubview(mark)

        // Claim the touch immediately. VoiceOver and keyboard activation
        // still use each button's primary action without needing a drag.
        let press = UILongPressGestureRecognizer(target: self, action: #selector(track(_:)))
        press.minimumPressDuration = 0
        press.delaysTouchesBegan = true
        addGestureRecognizer(press)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func setIcon(_ index: Int, outline: UIImage?, filled: UIImage?) {
        buttons[index].setImage(outline, for: .normal)
        filledIcons[index].image = filled
        filledIcons[index].sizeToFit()
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !bounds.isEmpty else { return }
        outlines.alpha = traitCollection.accessibilityContrast == .high ? 0.75 : 0.5
        if outlines.frame != bounds {
            outlines.frame = bounds
            // The inverse of the moving capsule hides the thin outlines
            // beneath the magnified artwork, including at the lens edge.
            let size = CGSize(width: bounds.width * 2, height: bounds.height * 2)
            let rest = Self.restingSize
            let hole = CGRect(x: (size.width - rest.width) / 2, y: (size.height - rest.height) / 2,
                              width: rest.width, height: rest.height)
            cutout.image = UIGraphicsImageRenderer(size: size).image { context in
                context.fill(CGRect(origin: .zero, size: size))
                UIBezierPath(roundedRect: hole, cornerRadius: hole.height / 2).fill(with: .clear, alpha: 1)
            }
            cutout.bounds.size = size
        }
        let width = bounds.width / CGFloat(buttons.count)
        let rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
        for (index, button) in buttons.enumerated() {
            let slot = rtl ? buttons.count - 1 - index : index
            button.frame = CGRect(x: CGFloat(slot) * width, y: 0, width: width, height: bounds.height)
            filledIcons[index].center = button.center
        }
        if preview == nil { place(at: buttons[selected].center.x, lifted: false) }
    }

    func select(_ index: Int) {
        guard selected != index else { return }
        buttons[selected].isSelected = false
        selected = index
        buttons[selected].isSelected = true
        if preview == nil && !bounds.isEmpty { settle() }
    }

    private func place(at x: CGFloat, lifted: Bool) {
        let rest = Self.restingSize
        let slot = buttons[selected].bounds.width
        let width = min(rest.width, slot)
        // The lens stretches between slots and relaxes over each icon.
        let distance = buttons.lazy.map { abs($0.center.x - x) }.min() ?? 0
        let stretch = reduceMotion ? 0 : min(1, distance / (slot / 2))
        let size = lifted ? CGSize(width: width + 12 + 6 * stretch, height: 52 - 3 * stretch)
                          : CGSize(width: width, height: rest.height)
        let rect = CGRect(x: x - size.width / 2, y: bounds.midY - size.height / 2, width: size.width, height: size.height)
        // Moving the bounds origin along with the frame keeps the two sets of
        // icons registered. Even a partially covered icon changes at the rim.
        mark.bounds = rect
        mark.center = CGPoint(x: x, y: bounds.midY)
        lens.frame = rect
        cutout.center = mark.center
        cutout.transform = CGAffineTransform(scaleX: size.width / rest.width, y: size.height / rest.height)
    }

    private func lift(_ lifted: Bool, at x: CGFloat) {
        let opaque = UIAccessibility.isReduceTransparencyEnabled
        let liftedFill: UIColor = traitCollection.userInterfaceStyle == .light ? .black.withAlphaComponent(0.035) : .clear
        UIView.animate(withDuration: reduceMotion ? 0 : (lifted ? 0.2 : 0.32), delay: 0,
                       usingSpringWithDamping: 0.79, initialSpringVelocity: 0,
                       options: [.allowUserInteraction, .beginFromCurrentState]) {
            self.place(at: x, lifted: lifted)
            self.lens.effect = lifted ? UIGlassEffect(style: opaque ? .regular : .clear) : nil
            self.mark.backgroundColor = lifted ? liftedFill : .secondarySystemFill
            let zoom: CGFloat = lifted && !self.reduceMotion ? 1.15 : 1
            for icon in self.filledIcons { icon.transform = CGAffineTransform(scaleX: zoom, y: zoom) }
        }
    }

    private func settle() {
        preview = nil
        lift(false, at: buttons[selected].center.x)
    }

    @objc private func track(_ press: UILongPressGestureRecognizer) {
        let point = press.location(in: self)
        guard let nearest = buttons.indices.min(by: {
            abs(buttons[$0].center.x - point.x) < abs(buttons[$1].center.x - point.x)
        }) else { return }
        switch press.state {
        case .began, .changed:
            let half = buttons[nearest].bounds.width / 2
            let clamped = min(bounds.maxX - half, max(half, point.x))
            // A little resistance past the end icons, then spring home.
            let overrun = point.x - clamped
            let x = clamped + (reduceMotion ? 0 : 10 * overrun / (32 + abs(overrun)))
            if preview == nil {
                feedback.prepare()
                lift(true, at: x)
            } else {
                // No easing or snapping while the finger is down.
                place(at: x, lifted: true)
                if preview != nearest { feedback.selectionChanged() }
            }
            preview = nearest
        case .ended:
            if bounds.insetBy(dx: -22, dy: -22).contains(point) {
                select(nearest)
                choose?(nearest)
            }
            settle()
        case .cancelled, .failed:
            settle()
        default:
            break
        }
    }
}

extension EnvironmentValues {
    @Entry var pageBounds: CGRect = .zero
    @Entry var phoneTabTop: CGFloat? = nil
}

/// A full-bleed transcript can extend through the outer safe area. Reserve only
/// the part of its composer that would otherwise overlap the tab row.
struct PhoneBar<Accessory: View>: View {
    @Environment(\.phoneTabTop) private var tabTop
    @State private var overlap: CGFloat = 0
    @ViewBuilder let accessory: () -> Accessory

    var body: some View {
        let top = tabTop
        accessory()
            .frame(maxWidth: .infinity)
            .padding(.bottom, top == nil ? 0 : overlap)
            .onGeometryChange(for: CGFloat.self, of: { geo in
                guard let top else { return 0 }
                return max(0, geo.frame(in: .global).maxY - top)
            }) { overlap = $0 }
    }
}

extension View {
    func phoneTabs<T: Hashable>(_ selection: Binding<T>, items: [(T, String, String)], shardChoice: T? = nil) -> some View {
        modifier(PhoneTabInset(selection: selection, items: items, shardChoice: shardChoice))
    }
}

/// One bar outside the changing destinations. Its position depends only on
/// the window, never on a tab's navigation stack, list or composer.
private struct PhoneTabInset<Choice: Hashable>: ViewModifier {
    @Binding var selection: Choice
    let items: [(Choice, String, String)]
    let shardChoice: Choice?
    @Environment(\.pageBounds) private var bounds
    @State private var keyboard = false

    func body(content: Content) -> some View {
        GeometryReader { page in
            let bottom = page.frame(in: .global).maxY
            let clearance = bounds.isEmpty ? 0 : min(24, max(0, bottom - bounds.maxY))
            // The bar must participate in the page proposal. Giving the destination
            // the entire window height first would put the bar below the window.
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .environment(\.phoneTabTop, keyboard ? nil : bottom - clearance - 44)
                .safeAreaBar(edge: .bottom, spacing: 0) {
                    if !keyboard {
                        PhoneTabRow(selection: $selection, items: items, shardChoice: shardChoice)
                            .padding(.bottom, clearance)
                    }
                }
                .frame(width: page.size.width, height: page.size.height, alignment: .bottom)
        }
        .ignoresSafeArea(.container, edges: .bottom)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
    }
}
