import SwiftUI
import UIKit

extension EnvironmentValues {
    @Entry var drawerFacesPaused = false
    /// The panel is on its way: its faces hold their first pose until it stands.
    @Entry var drawerMoving = false
    @Entry var drawerCoversPage = false
}

/// Decide once, before the page starts moving. A horizontal scroller with room to
/// travel in this direction, an editor, or an active text selection keeps its pan.
struct HorizontalPan: UIGestureRecognizerRepresentable {
    let leftward: Bool
    let enabled: Bool
    let changed: (CGFloat) -> Void
    let ended: (CGFloat, CGFloat) -> Void

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var leftward = false
        var enabled = true
        var began: TimeInterval = 0

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard enabled else { return false }
            began = ProcessInfo.processInfo.systemUptime
            var ancestor = touch.view
            while let view = ancestor {
                if view is UISegmentedControl || view is PhoneTabStrip { return false }
                if let input = view as? UITextInput, view.isFirstResponder || input.selectedTextRange?.isEmpty == false { return false }
                if let scroll = view as? UIScrollView, scroll.isScrollEnabled {
                    let inset = scroll.adjustedContentInset
                    let left = -inset.left
                    let right = scroll.contentSize.width + inset.right - scroll.bounds.width
                    let canScroll = leftward ? scroll.contentOffset.x < right - 1 : scroll.contentOffset.x > left + 1
                    if right > left + 1, canScroll {
                        return false
                    }
                }
                ancestor = view.superview
            }
            return true
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer,
                  ProcessInfo.processInfo.systemUptime - began < 0.35 else { return false }
            let v = pan.velocity(in: pan.view)
            return (leftward ? -v.x : v.x) > abs(v.y) * 1.4
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let recognizer = UIPanGestureRecognizer()
        recognizer.maximumNumberOfTouches = 1
        recognizer.cancelsTouchesInView = false
        recognizer.delegate = context.coordinator
        updateUIGestureRecognizer(recognizer, context: context)
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        context.coordinator.leftward = leftward
        context.coordinator.enabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let dx = recognizer.translation(in: recognizer.view).x
        switch recognizer.state {
        case .began, .changed: changed(dx)
        case .ended: ended(dx, dx + recognizer.velocity(in: recognizer.view).x * 0.15)
        case .cancelled, .failed: ended(0, 0)
        default: break
        }
    }
}

/// A side panel revealed behind the page (ours: the SDK has no slide-aside container on a phone; its split view and sidebar
/// tab view collapse to a stack at compact width): the whole page (its bars, list, composer) slides to the right as one card
/// with the display's rounded corners (the system's concentric shape) and a soft edge shadow, and the panel shows on the ground behind it. It opens by its button or
/// a rightward swipe across the page, always all the way (it never follows the finger or stops halfway); it closes on
/// a pick, a tap on the card, or a swipe back. Reduce Motion gives a plain cross-fade. While it is
/// open the card takes no touches but the one that closes it, and VoiceOver reads the panel.
public struct SideDrawer<Sidebar: View, Content: View>: View {
    @Binding var open: Bool
    /// The panel's width (nil: most of the screen, for a list; MOSS's host rail passes its own thin width).
    let fixedWidth: CGFloat?
    let fullWidth: Bool
    /// Whether a swipe opens it: off while a page is pushed, where that swipe is the system's Back.
    let edge: Bool
    /// What lies behind the page (the panel's own colour).
    let ground: Color
    let sidebar: Sidebar
    let content: Content
    /// This swipe has done its work: the rest of the finger's way changes nothing.
    @State private var swiped = false
    @State private var displayedOpen: Bool
    @State private var settling = false
    @State private var snapID = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    public init(open: Binding<Bool>, width: CGFloat? = nil, fullWidth: Bool = false, edge: Bool = true, ground: Color? = nil, @ViewBuilder sidebar: () -> Sidebar, @ViewBuilder content: () -> Content) {
        _displayedOpen = State(initialValue: open.wrappedValue)
        _open = open; fixedWidth = width; self.fullWidth = fullWidth; self.edge = edge; self.ground = ground ?? Theme.panel; self.sidebar = sidebar(); self.content = content()
    }

    /// A swipe either opens or closes the panel, all the way: this far in its direction decides it, or a quick flick.
    static var swipe: CGFloat { 18 }
    static var flick: CGFloat { 40 }

    /// Whether a swipe that went this far (and would end there by its speed) opens a closed panel, or closes an open one.
    static func swipes(open: Bool, dx: CGFloat, predicted: CGFloat) -> Bool {
        let way: CGFloat = open ? -1 : 1
        return dx * way >= swipe || (dx * way > 0 && predicted * way >= flick)
    }

    public var body: some View {
        GeometryReader { safe in
            let frame = safe.frame(in: .global)
            let insets = safe.safeAreaInsets
            layers(insets: insets)
                // This reader already occupies the safe rectangle in window coordinates.
                .environment(\.pageBounds, frame)
                .ignoresSafeArea(.container)
        }
    }

    private func layers(insets: EdgeInsets) -> some View {
        GeometryReader { geo in
            // Resolve against the stationary window. A concentric shape on the moving
            // page loses its leading radius as its distance from the edge increases.
            let measured = geo.concentricCornerRadii?.topLeading ?? 0
            let fallback = min(geo.size.width, geo.size.height) * 0.13
            let radius = measured > 0 ? measured : fallback
            let card = RoundedRectangle(cornerRadius: radius, style: .continuous)
            let width = fullWidth ? geo.size.width - insets.leading - insets.trailing : fixedWidth ?? min(geo.size.width * 0.82, 340)
            // Reduce Motion: the page stays in place and the panel fades in over it, nothing slides.
            let travel = fullWidth ? geo.size.width : width
            let x = reduceMotion ? 0 : (displayedOpen ? travel : 0)
            let out = reduceMotion ? displayedOpen : x > 0
            // Closed, nothing of the panel's colour shows round the page's corners.
            let shows = out || open || settling
            ZStack(alignment: .leading) {
                shows ? ground : Theme.panel
                // Keep the portraits available behind the page until a closing snap finishes.
                if fixedWidth != nil || shows {
                    sidebar
                        .frame(width: width)
                        .frame(maxHeight: .infinity)
                        .padding(insets)
                        .background(ground)
                        .environment(\.drawerFacesPaused, !out && !settling)
                        .environment(\.drawerMoving, settling)
                        .allowsHitTesting(open)
                        .accessibilityElement(children: .contain)
                        .accessibilityHidden(!open)
                        .accessibilityAddTraits(open ? .isModal : [])
                        .accessibilityIdentifier("sidebar")
                        .opacity((reduceMotion ? displayedOpen : shows) ? 1 : 0)
                        .zIndex(reduceMotion ? 2 : 0)
                        .transition(reduceMotion ? .opacity : .asymmetric(insertion: .identity, removal: .opacity))
                }
                content
                    .environment(\.drawerCoversPage, open)
                    .allowsHitTesting(!open)
                    .accessibilityHidden(open)
                    .background(Theme.panel)
                    // The page steps back behind a light veil while the panel is open; it comes and goes with the slide.
                    .overlay { Color.white.opacity(displayedOpen ? (scheme == .dark ? 0.12 : 0.55) : 0).allowsHitTesting(false) }
                    .overlay {
                        // The card while the panel is open: a tap or a swipe back closes it.
                        if open {
                            Color.clear.contentShape(Rectangle())
                                .onTapGesture { open = false }
                                .accessibilityElement()
                                .accessibilityLabel("Close the side panel")
                                .accessibilityAddTraits(.isButton)
                        }
                    }
                    .clipShape(card)
                    .overlay { card.strokeBorder(out ? Theme.drawerRim : Color.clear, lineWidth: 1).allowsHitTesting(false) }
                    .shadow(color: .black.opacity(out ? (scheme == .dark ? 0.24 : 0.07) : 0), radius: 14, x: -3)
                    .offset(x: x)
                    .zIndex(1)
            }
            .gesture(HorizontalPan(leftward: open, enabled: open || edge, changed: { dx in
                guard !swiped, Self.swipes(open: open, dx: dx, predicted: dx) else { return }
                swiped = true
                open.toggle()
            }, ended: { dx, predicted in
                if !swiped, Self.swipes(open: open, dx: dx, predicted: predicted) { open.toggle() }
                swiped = false
            }))
            .onChange(of: open) { _, isOpen in
                snapID += 1
                let request = snapID
                let impact = UIImpactFeedbackGenerator(style: isOpen ? .medium : .light)
                if UIApplication.shared.applicationState == .active { impact.prepare() }
                settling = true
                #if DEBUG
                FaceProbe.shared.panel(moving: true, open: isOpen)
                #endif
                withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .smooth(duration: 0.32),
                              completionCriteria: .logicallyComplete) {
                    displayedOpen = isOpen
                } completion: {
                    guard request == snapID else { return }
                    settling = false
                    #if DEBUG
                    FaceProbe.shared.panel(moving: false, open: isOpen)
                    #endif
                    guard open == isOpen, UIApplication.shared.applicationState == .active else { return }
                    impact.impactOccurred()
                }
            }
            .onDisappear { snapID += 1; settling = false }
            .accessibilityAction(.escape) { if open { open = false } }
        }
    }
}

/// MOSS's sign for its thin rail of bots: two chevrons, pointing the way the page moves.
struct RailChevrons: View {
    static let size: CGFloat = 18
    @Environment(\.drawerCoversPage) private var open
    static func icon(open: Bool) -> MossIcon { open ? .chevronsLeft : .chevronsRight }
    var body: some View { MossGlyph(Self.icon(open: open), size: Self.size) }
}

/// The button at a page's top left that opens the side panel: MOSS's rail (`rail`), or MOSS Code's sessions list.
public struct SidebarButton: View {
    let label: String
    let rail: Bool
    let action: () -> Void
    public init(label: String = "Open the side panel", rail: Bool = false, action: @escaping () -> Void) { self.label = label; self.rail = rail; self.action = action }
    public var body: some View {
        Button(action: action) { if rail { RailChevrons() } else { MossGlyph(.sidebar, size: 22) } }
            .accessibilityLabel(label)
            .accessibilityIdentifier("sidebar-open")
    }
}
