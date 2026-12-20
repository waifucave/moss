import SwiftUI
import UIKit

extension EnvironmentValues {
    @Entry var drawerFacesPaused = false
    @Entry var drawerCoversPage = false
}

/// Decide once, before the page starts moving. A horizontal scroller with room to
/// travel in this direction, an editor, or an active text selection keeps its pan.
struct HorizontalPan: UIGestureRecognizerRepresentable {
    let leftward: Bool
    let enabled: Bool
    let changed: (CGFloat) -> Void
    let ended: (CGFloat, CGFloat) -> Void
    var excludesTabs = false

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var leftward = false
        var enabled = true
        var began: TimeInterval = 0
        var excludesTabs = false

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard enabled else { return false }
            if excludesTabs, let window = touch.window {
                let p = touch.location(in: window)
                let bottom = window.bounds.maxY - window.safeAreaInsets.bottom
                if abs(p.x - window.bounds.midX) <= 126, p.y >= bottom - 50 { return false }
            }
            began = ProcessInfo.processInfo.systemUptime
            var ancestor = touch.view
            while let view = ancestor {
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
        context.coordinator.excludesTabs = excludesTabs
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
/// with the display's rounded corners (the system's concentric shape) and a soft edge shadow, and the panel shows on the darker ground behind it. It opens by its button or
/// a rightward swipe across the page; it closes on
/// a pick, a tap on the card, or a swipe back. The motion follows the finger; Reduce Motion gives a plain cross-fade. While it is
/// open the card takes no touches but the one that closes it, and VoiceOver reads the panel.
public struct SideDrawer<Sidebar: View, Content: View>: View {
    @Binding var open: Bool
    /// The panel's width (nil: most of the screen, for a list; MOSS's host rail passes its own thin width).
    let fixedWidth: CGFloat?
    let fullWidth: Bool
    /// Whether a swipe opens it: off while a page is pushed, where that swipe is the system's Back.
    let edge: Bool
    let sidebar: Sidebar
    let content: Content
    @State private var drag: CGFloat = 0
    @State private var displayedOpen: Bool
    @State private var settling = false
    @State private var snapID = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(open: Binding<Bool>, width: CGFloat? = nil, fullWidth: Bool = false, edge: Bool = true, @ViewBuilder sidebar: () -> Sidebar, @ViewBuilder content: () -> Content) {
        _displayedOpen = State(initialValue: open.wrappedValue)
        _open = open; fixedWidth = width; self.fullWidth = fullWidth; self.edge = edge; self.sidebar = sidebar(); self.content = content()
    }

    /// How far the page is moved aside, from 0 (closed) to `width` (open), following a drag in progress.
    static func shown(open: Bool, drag: CGFloat, width: CGFloat) -> CGFloat {
        max(0, min(width, (open ? width : 0) + drag))
    }

    /// Where a drag that ended leaves the panel: past a third of its width (or flung past half) it goes the drag's way.
    static func settles(open: Bool, translation: CGFloat, predicted: CGFloat, width: CGFloat) -> Bool {
        if open { return !(translation < -width / 3 || predicted < -width / 2) }
        return translation > width / 3 || predicted > width / 2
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
            let ground = Theme.panel
            let width = fullWidth ? geo.size.width - insets.leading - insets.trailing : fixedWidth ?? min(geo.size.width * 0.82, 340)
            // Reduce Motion: the page stays in place and the panel fades in over it, nothing slides.
            let travel = fullWidth ? geo.size.width : width
            let x = reduceMotion ? 0 : Self.shown(open: displayedOpen, drag: drag, width: travel)
            let out = reduceMotion ? displayedOpen : x > 0
            ZStack(alignment: .leading) {
                ground
                // Keep the portraits available behind the page until a closing snap finishes.
                if fixedWidth != nil || out || open || settling {
                    sidebar
                        .frame(width: width)
                        .frame(maxHeight: .infinity)
                        .padding(insets)
                        .background(ground)
                        .environment(\.drawerFacesPaused, !out && !settling)
                        .allowsHitTesting(open)
                        .accessibilityElement(children: .contain)
                        .accessibilityHidden(!open)
                        .accessibilityAddTraits(open ? .isModal : [])
                        .accessibilityIdentifier("sidebar")
                        .opacity(reduceMotion && !displayedOpen ? 0 : 1)
                        .zIndex(reduceMotion ? 2 : 0)
                        .transition(reduceMotion ? .opacity : .asymmetric(insertion: .identity, removal: .opacity))
                }
                content
                    .environment(\.drawerCoversPage, open)
                    .allowsHitTesting(!open)
                    .accessibilityHidden(open)
                    .background(Color(uiColor: .systemBackground))
                    .overlay {
                        // The card while the panel is open: a tap or a swipe back closes it.
                        if open {
                            Color.primary.opacity(0.055).contentShape(Rectangle())
                                .onTapGesture { open = false }
                                .accessibilityElement()
                                .accessibilityLabel("Close the side panel")
                                .accessibilityAddTraits(.isButton)
                        }
                    }
                    .clipShape(card)
                    .overlay { card.strokeBorder(out ? Theme.drawerRim : Color.clear, lineWidth: 1).allowsHitTesting(false) }
                    .shadow(color: .black.opacity(out ? 0.24 : 0), radius: 16, x: -4)
                    .offset(x: x)
                    .zIndex(1)
            }
            .gesture(HorizontalPan(leftward: open, enabled: open || edge, changed: { dx in
                if settling {
                    snapID += 1
                    settling = false
                }
                if !reduceMotion { drag = open ? min(0, dx) : max(0, dx) }
            }, ended: { dx, predicted in
                let next = Self.settles(open: open, translation: dx, predicted: predicted, width: travel)
                if next != open {
                    open = next
                } else {
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.32)) { drag = 0 }
                }
            }, excludesTabs: !open))
            .onChange(of: open) { _, isOpen in
                snapID += 1
                let request = snapID
                let impact = UIImpactFeedbackGenerator(style: isOpen ? .medium : .light)
                if UIApplication.shared.applicationState == .active { impact.prepare() }
                settling = true
                withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .smooth(duration: 0.32),
                              completionCriteria: .logicallyComplete) {
                    displayedOpen = isOpen
                    drag = 0
                } completion: {
                    guard request == snapID else { return }
                    settling = false
                    guard open == isOpen, UIApplication.shared.applicationState == .active else { return }
                    impact.impactOccurred()
                }
            }
            .onDisappear { snapID += 1; settling = false }
            .accessibilityAction(.escape) { if open { open = false } }
        }
    }
}

/// The button at a page's top left that opens the sessions list.
public struct SidebarButton: View {
    let label: String
    let action: () -> Void
    public init(label: String = "Open the side panel", action: @escaping () -> Void) { self.label = label; self.action = action }
    public var body: some View {
        Button(action: action) { Image(systemName: "chevron.backward.2") }
            .accessibilityLabel(label)
            .accessibilityIdentifier("sidebar-open")
    }
}
