import SwiftUI
import UIKit

/// Only the preview views observe changes of slot. The real page keeps its
/// scroll position, draft and navigation stack until a destination is chosen.
@Observable
final class PhoneTabScrub {
    struct Hover {
        let index: Int
        let slotOffset: CGFloat
    }
    var hover: Hover?
}

/// The rounded MOSS Code app tile, using the same master as the launch screen.
@MainActor
func codeAppIcon(side: CGFloat, scale: CGFloat) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = scale
    let size = CGSize(width: side, height: side)
    return UIGraphicsImageRenderer(size: size, format: format).image { renderer in
        let context = renderer.cgContext
        let rect = CGRect(origin: .zero, size: size)
        let radius = side * 0.225
        context.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
        context.setFillColor(UIColor(Theme.color(hex: "#221D1C")).cgColor)
        context.fillPath()
        context.translateBy(x: side * 0.14, y: side * 0.14)
        context.scaleBy(x: side * 0.0072, y: side * 0.0072)
        StartMark.drawGold(.code, in: context)
    }.withRenderingMode(.alwaysOriginal)
}

struct PhoneTabRow<Choice: Hashable>: UIViewRepresentable {
    @Binding var selection: Choice
    let items: [(Choice, String, MossIcon)]
    var codeHome: Choice? = nil
    let scrub: PhoneTabScrub
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeUIView(context: Context) -> PhoneTabStrip {
        PhoneTabStrip(titles: items.map { $0.1 }, scrub: scrub)
    }

    func updateUIView(_ strip: PhoneTabStrip, context: Context) {
        strip.choose = { selection = items[$0].0 }
        strip.reduceMotion = reduceMotion || Motion.stillForTests
        if strip.renderedScheme != scheme || strip.renderedScale != scale {
            for (index, item) in items.enumerated() {
                if item.0 == codeHome {
                    let image = codeAppIcon(side: 23, scale: scale)
                    strip.setIcon(index, outline: image, filled: image)
                } else {
                    let icon = item.2.template(side: 22, scale: scale)
                    let filled = item.2.template(side: 22, scale: scale, selectedTab: true)
                    strip.setIcon(index, outline: icon, filled: filled)
                }
            }
            strip.renderedScheme = scheme
            strip.renderedScale = scale
        }
        if let index = items.firstIndex(where: { $0.0 == selection }) {
            strip.select(index)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PhoneTabStrip, context: Context) -> CGSize? {
        let whole: CGFloat = items.count < 4 ? 252 : CGFloat(items.count) * 68
        return CGSize(width: min(proposal.width ?? whole, whole), height: 44)
    }
}

/// The same strip with words in the icons' place, for the tabs inside a sheet: thin and faint at rest, stronger under the capsule.
struct WordTabRow<Choice: Hashable>: UIViewRepresentable {
    @Binding var selection: Choice
    let items: [(Choice, String)]
    /// A finger or the pointer went down on the row, the chosen tab's included.
    var pressed: (() -> Void)? = nil
    @Environment(\.displayScale) private var scale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeUIView(context: Context) -> PhoneTabStrip {
        PhoneTabStrip(titles: items.map(\.1), scrub: PhoneTabScrub(), resting: CGSize(width: 78, height: 41))
    }
    func updateUIView(_ strip: PhoneTabStrip, context: Context) {
        strip.choose = { selection = items[$0].0 }
        strip.pressed = pressed
        strip.reduceMotion = reduceMotion || Motion.stillForTests
        if strip.renderedScale != scale {
            for (index, item) in items.enumerated() {
                strip.setIcon(index, outline: word(item.1, .regular), filled: word(item.1, .semibold))
            }
            strip.renderedScale = scale
        }
        if let index = items.firstIndex(where: { $0.0 == selection }) { strip.select(index) }
    }
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PhoneTabStrip, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 440, height: 44)
    }
    private func word(_ text: String, _ weight: UIFont.Weight) -> UIImage {
        let words = NSAttributedString(string: text, attributes: [.font: UIFont.systemFont(ofSize: 15, weight: weight), .foregroundColor: UIColor.black])
        let size = words.size(), format = UIGraphicsImageRendererFormat()
        format.scale = scale
        return UIGraphicsImageRenderer(size: CGSize(width: size.width.rounded(.up), height: size.height.rounded(.up)), format: format)
            .image { _ in words.draw(at: .zero) }.withRenderingMode(.alwaysTemplate)
    }
}

/// The glass travels across fixed buttons, revealing a magnified, filled
/// version of just the parts of the icons inside its edge.
final class PhoneTabStrip: UIView {
    var choose: ((Int) -> Void)?
    var pressed: (() -> Void)?
    var reduceMotion = false
    var renderedScheme: ColorScheme?
    var renderedScale: CGFloat?

    private let restingSize: CGSize
    private let buttons: [UIButton]
    private let filledIcons: [UIImageView]
    private let outlines = UIView()
    private let cutout = UIImageView()
    private let mark = UIView()
    private let lens = UIVisualEffectView(effect: nil)
    private lazy var feedback = UISelectionFeedbackGenerator(view: self)
    private var selected = 0
    private let scrub: PhoneTabScrub
    private var preview: Int?
    private var startX: CGFloat = 0
    private var hold: Task<Void, Never>?

    init(titles: [String], scrub: PhoneTabScrub, resting: CGSize = CGSize(width: 66, height: 41)) {
        self.scrub = scrub
        restingSize = resting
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
            let rest = restingSize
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
        let rest = restingSize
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

    private func showPreview(_ index: Int) {
        guard scrub.hover?.index != index else { return }
        scrub.hover = .init(index: index, slotOffset: buttons[index].center.x - bounds.midX)
    }

    private func settle() {
        hold?.cancel()
        hold = nil
        scrub.hover = nil
        preview = nil
        lift(false, at: buttons[selected].center.x)
    }

    @objc private func track(_ press: UILongPressGestureRecognizer) {
        if press.state == .began { pressed?() }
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
                // Light the lens on touch-down, but don't flash a page
                // preview for a quick tap. Movement starts it immediately.
                startX = point.x
                hold = Task { [weak self] in
                    do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
                    guard let self, let index = self.preview else { return }
                    self.showPreview(index)
                }
            } else {
                // No easing or snapping while the finger is down.
                place(at: x, lifted: true)
                if preview != nearest { feedback.selectionChanged() }
                if scrub.hover != nil || abs(point.x - startX) >= 5 {
                    hold?.cancel()
                    hold = nil
                    showPreview(nearest)
                }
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

/// Scrubbing across a tab previews its symbol without opening that page.
/// Returning to the starting tab reveals the still-live page underneath.
private struct PhoneTabPreview<Choice: Hashable>: View {
    let scrub: PhoneTabScrub
    let items: [(Choice, String, MossIcon)]
    let selected: Choice
    let codeHome: Choice?
    let bottom: CGFloat
    @Environment(\.displayScale) private var scale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let hover = scrub.hover
        let still = reduceMotion || Motion.stillForTests
        ZStack {
            if let hover {
                let item = items[hover.index]
                Color(uiColor: .systemBackground)
                    .ignoresSafeArea()
                    .opacity(item.0 == selected ? 0.6 : 1)
                if item.0 != selected {
                    Group {
                        if item.0 == codeHome {
                            Image(uiImage: codeAppIcon(side: 100, scale: scale)).saturation(0)
                        } else {
                            Image(uiImage: item.2.template(side: 96, selectedTab: true)).renderingMode(.template)
                        }
                    }
                    .foregroundStyle(.primary)
                    .frame(width: 112, height: 112)
                    .opacity(0.14)
                    // The page ends above the tab row: as much again at the top puts the icon in the screen's middle.
                    .padding(.top, bottom)
                    .id(hover.index)
                    .transition(.opacity)
                }
            }
        }
        .animation(still ? nil : .easeOut(duration: 0.14), value: hover?.index)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct PhoneTabName<Choice: Hashable>: View {
    let scrub: PhoneTabScrub
    let items: [(Choice, String, MossIcon)]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let hover = scrub.hover
        let still = reduceMotion || Motion.stillForTests
        ZStack {
            if let hover {
                Text(items[hover.index].1)
                    .font(.footnote.weight(.semibold))
                    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                    .fixedSize()
                    .padding(.horizontal, 14)
                    .frame(minWidth: 58, minHeight: 30)
                    .foregroundStyle(Color(uiColor: .systemBackground))
                    .background(Color.primary, in: Capsule())
                    .offset(x: hover.slotOffset, y: -44)
                    .transition(.opacity.combined(with: .scale(scale: 0.9, anchor: .bottom)))
            }
        }
        .animation(still ? nil : .spring(duration: 0.24, bounce: 0.1), value: hover?.index)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

extension EnvironmentValues {
    @Entry var pageBounds: CGRect = .zero
    @Entry var phoneTabTop: CGFloat? = nil
}

/// The tab row and the most that stands under it.
enum PhoneTabMetrics { static let row: CGFloat = 44, under: CGFloat = 24, room = row + under }

extension CGFloat {
    /// A place on the screen that a view's own room is set by, measured again: taken only when it moved. Set anew for a rounding's difference, the view is
    /// laid out again, measured again and so on without an end: at some text sizes the message box's foot went between 874 and 873.9999999999999 some 400
    /// times a second, and the app never came to rest.
    mutating func moves(to place: CGFloat) { if abs(place - self) >= 0.1 { self = place } }
    /// A height that something under or over it goes by, and so moves it: taken only when it is another by a whole point. Everything stands on whole pixels, and from another place the same
    /// box measures up to half a point more or less. The photos took that up, moved the box, it measured something else again, some seventy times a second without an end: the app never came to
    /// rest (MOSS Code's open message box with pictures over the photos, on the smallest iPhone with the largest letters).
    mutating func grows(to height: CGFloat) { if abs(height - self) >= 1 { self = height } }
}

/// A full-bleed transcript can extend through the outer safe area. Reserve only
/// the part of its composer that would otherwise overlap the tab row.
struct PhoneBar<Accessory: View>: View {
    /// The page of a list that ends here (`endsAtTabs`): its rows go into this colour behind the bar instead of being cut off.
    var fadesInto: Color? = nil
    @Environment(\.phoneTabTop) private var tabTop
    /// Where this ends in the window.
    @State private var foot: CGFloat = 0
    @ViewBuilder let accessory: () -> Accessory

    var body: some View {
        // Never more than the row and the room under it: a page that was away while the iPad was turned still has the old height.
        accessory()
            .frame(maxWidth: .infinity)
            .background(alignment: .bottom) {
                if let fadesInto, tabTop != nil { FadeInto(page: fadesInto).frame(height: FadeInto.height).accessibilityHidden(true).allowsHitTesting(false) }
            }
            .padding(.bottom, tabTop.map { min(PhoneTabMetrics.room, max(0, foot - $0)) } ?? 0)
            .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).maxY }) { foot.moves(to: $0) }
    }
}

/// The page's colour, with a soft start.
private struct FadeInto: View {
    static let height: CGFloat = 28
    let page: Color
    var body: some View {
        LinearGradient(stops: [.init(color: page.opacity(0), location: 0), .init(color: page.opacity(0.7), location: 0.5), .init(color: page, location: 1)], startPoint: .top, endPoint: .bottom)
    }
}

/// A list that ends at the tab row: what scrolls fades out above the row's icons instead of running through them, and its end rests free of them. The
/// list goes on to the window's edge, under the row, so its bar is as tall as what the row covers, as a composer's is. The system draws no edge for a
/// bar with nothing in it (the tab row stands outside the page), so the fade is drawn, inside the bar: the list's last line never lies under it.
private struct FadesUnderTabs: ViewModifier {
    let page: Color
    func body(content: Content) -> some View {
        content
            .safeAreaBar(edge: .bottom, spacing: 0) {
                PhoneBar { Color.clear.frame(height: FadeInto.height) }
                    .background {
                        VStack(spacing: 0) { FadeInto(page: page).frame(height: FadeInto.height); page }.ignoresSafeArea(.container, edges: .bottom)
                    }
                    .accessibilityHidden(true).allowsHitTesting(false)
            }
            .scrollEdgeEffectStyle(.soft, for: .bottom)
    }
}

/// A list with a bar of its own over the tab row: it ends where the row begins, and nothing of it lies under the row's icons or beside them.
private struct EndsAtTabs: ViewModifier {
    @Environment(\.phoneTabTop) private var tabTop
    /// Where the page ends in the window.
    @State private var end: CGFloat = 0
    func body(content: Content) -> some View {
        content
            // Its bar draws the fade (`fadesInto`). With the system's own over it a text half behind the bar was too pale to read.
            .scrollEdgeEffectHidden(tabTop != nil, for: .bottom)
            .padding(.bottom, tabTop.map { min(PhoneTabMetrics.room, max(0, end - $0)) } ?? 0)
            .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).maxY }) { end.moves(to: $0) }
            .ignoresSafeArea(.container, edges: tabTop == nil ? [] : .bottom)
    }
}

extension View {
    func endsAtTabs() -> some View { modifier(EndsAtTabs()) }
    /// `under`: whether a tab row stands there; in the iPad's right sidebar none does. `page`: the ground it fades into.
    @ViewBuilder func fadesUnderTabs(_ under: Bool = true, page: Color = Color(uiColor: .systemBackground)) -> some View { if under { modifier(FadesUnderTabs(page: page)) } else { self } }
    func phoneTabs<T: Hashable>(_ selection: Binding<T>, items: [(T, String, MossIcon)], codeHome: T? = nil) -> some View {
        modifier(PhoneTabInset(selection: selection, items: items, codeHome: codeHome))
    }
}

/// One bar outside the changing destinations. Its position depends only on
/// the window, never on a tab's navigation stack, list or composer.
private struct PhoneTabInset<Choice: Hashable>: ViewModifier {
    @Environment(\.threadPresented) private var threadPresented
    @Binding var selection: Choice
    let items: [(Choice, String, MossIcon)]
    let codeHome: Choice?
    @Environment(\.pageBounds) private var bounds
    @State private var keys = false
    /// The photos opened or closed: counted, so that this is asked again once they have.
    @State private var photosTurned = 0
    @State private var scrub = PhoneTabScrub()

    func body(content: Content) -> some View {
        // The keyboard stands at the foot, or the photos in its place. Asked here, once, for everything below.
        let photos = photosTurned >= 0 && PhotoKeys.shared.open, keyboard = keys || photos
        return GeometryReader { page in
            let bottom = page.frame(in: .global).maxY
            let clearance = bounds.isEmpty ? 0 : min(PhoneTabMetrics.under, max(0, bottom - bounds.maxY))
            // The bar must participate in the page proposal. Giving the destination
            // the entire window height first would put the bar below the window.
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay {
                    if !keyboard && !threadPresented {
                        PhoneTabPreview(scrub: scrub, items: items, selected: selection,
                                        codeHome: codeHome, bottom: clearance + 44)
                    }
                }
                .environment(\.phoneTabTop, keyboard ? nil : bottom - clearance - PhoneTabMetrics.row)
                // Reserve space without adding a scroll edge to the multiline
                // Message field. Each destination owns its own scroll effects.
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if !keyboard && !threadPresented {
                        PhoneTabRow(selection: $selection, items: items, codeHome: codeHome, scrub: scrub)
                            // Other tabs, another strip.
                            .id(items.map(\.1))
                            .overlay(alignment: .top) { PhoneTabName(scrub: scrub, items: items) }
                            .padding(.bottom, clearance)
                            // Gone at once, as under the keyboard: fading, it could be left standing under the photos that come up over it.
                            .transition(.identity)
                    } else if !keyboard {
                        // Keep the composer in place. The UIKit buttons themselves must leave the tree.
                        Color.clear.frame(height: PhoneTabMetrics.row + clearance).accessibilityHidden(true)
                    }
                }
                .frame(width: page.size.width, height: page.size.height, alignment: .bottom)
        }
        .ignoresSafeArea(photos ? .all : .container, edges: .bottom)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { note in
            guard AttachedKeyboard.bringsKeys(note) else { return }
            scrub.hover = nil
            keys = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keys = false }
        .onReceive(NotificationCenter.default.publisher(for: PhotoKeys.changed).receive(on: RunLoop.main)) { _ in photosTurned += 1 }
    }
}
