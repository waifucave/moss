import SwiftUI
import UIKit

extension EnvironmentValues {
    @Entry var threadPresented = false
    @Entry var drawerFacesPaused = false
    /// The panel is on its way: its faces hold their first pose until it stands.
    @Entry var drawerMoving = false
    @Entry var drawerCoversPage = false
    /// The panel stands beside the page for good (a wide window): nothing opens or closes it.
    @Entry var drawerDocked = false
    /// The room the window's own buttons take at its top left (an iPad's window that isn't the whole screen); nothing otherwise.
    @Entry var windowControls = CGSize.zero
    /// What the window's top edge takes (the clock's row): the drawer lays its page out up to the edge, and only the system's own pages keep clear of it.
    @Entry var windowTop: CGFloat = 0
}

/// Decide once, before the page starts moving. A horizontal scroller with room to
/// travel in this direction, an editor, or an active text selection keeps its pan.
/// A row of photos keeps it at its start too, but for a swipe from the screen's edge (`KeepsItsSwipes`).
/// With `past` one keeps it at its end too: who swipes through photos and goes on once more means the photos.
/// How far a swipe went counts from where the finger went down: the system's own distance begins only where it recognised the
/// swipe, and what the finger did before is missing from it, most of a quick swipe when the app was busy just then.
struct HorizontalPan: UIGestureRecognizerRepresentable {
    let leftward: Bool
    let enabled: Bool
    var past = false
    /// How far down the finger went down, in the window, as the swipe begins.
    var from: ((CGFloat) -> Void)? = nil
    /// `moved` since the swipe was recognised, for what moves with the finger; `gone` since the finger went down, for what it decides.
    let changed: (_ moved: CGFloat, _ gone: CGFloat) -> Void
    /// `gone` as above, and where its speed would take it.
    let ended: (_ gone: CGFloat, _ predicted: CGFloat) -> Void

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var leftward = false
        var enabled = true
        var past = false
        /// When it went down, by the finger's own time. The app's is behind when it was busy just then, and a quick swipe looked like a slow one.
        var began: TimeInterval = 0
        /// Where the finger went down, in the window: what it lies on may move.
        var down = CGPoint.zero
        private weak var touch: UITouch?

        /// The finger swipes, so it presses nothing: what waits for its press (a card's button, a link, a hold) lets go of it. What moves with
        /// a finger (a list, the system's own swipes) keeps it.
        func pressNothing(but own: UIGestureRecognizer) {
            for other in touch?.gestureRecognizers ?? [] where other !== own && other.isEnabled && !(other is UIPanGestureRecognizer) && other.view != nil && !(other.view is UIWindow) {
                other.isEnabled = false
                other.isEnabled = true
            }
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard enabled else { return false }
            if gestureRecognizer.numberOfTouches == 0 { down = touch.location(in: nil); began = touch.timestamp; self.touch = touch }
            #if DEBUG
            DispatchQueue.main.async { TouchHold.shared.hold() }
            #endif
            var ancestor = touch.view
            while let view = ancestor {
                if view is UISegmentedControl || view is PhoneTabStrip { return false }
                if let input = view as? UITextInput, view.isFirstResponder || input.selectedTextRange?.isEmpty == false { return false }
                if let scroll = view as? UIScrollView, scroll.isScrollEnabled {
                    let inset = scroll.adjustedContentInset
                    let left = -inset.left
                    let right = scroll.contentSize.width + inset.right - scroll.bounds.width
                    let canScroll = leftward ? scroll.contentOffset.x < right - 1 : scroll.contentOffset.x > left + 1
                    if right > left + 1, canScroll || past || KeepsItsSwipes.rows.contains(scroll) && down.x > KeepsItsSwipes.edge {
                        return false
                    }
                }
                ancestor = view.superview
            }
            return true
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer, let touch, touch.timestamp - began < StillPress.time else { return false }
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
        context.coordinator.past = past
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let gone = recognizer.location(in: nil).x - context.coordinator.down.x
        switch recognizer.state {
        case .began:
            context.coordinator.pressNothing(but: recognizer)
            from?(context.coordinator.down.y)
            changed(recognizer.translation(in: recognizer.view).x, gone)
        case .changed: changed(recognizer.translation(in: recognizer.view).x, gone)
        case .ended: ended(gone, gone + recognizer.velocity(in: recognizer.view).x * 0.15)
        case .cancelled, .failed: ended(0, 0)
        default: break
        }
    }
}

/// Inside a row that is swiped through: who pulls it back at its start means the row, not the side panel. From the screen's edge that still comes.
struct KeepsItsSwipes: UIViewRepresentable {
    static let edge: CGFloat = 32
    @MainActor static let rows = NSHashTable<UIScrollView>.weakObjects()
    final class Mark: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            var up = superview
            while let at = up, !(at is UIScrollView) { up = at.superview }
            if window != nil, let row = up as? UIScrollView { KeepsItsSwipes.rows.add(row) }
        }
    }
    func makeUIView(context: Context) -> Mark { let v = Mark(); v.isUserInteractionEnabled = false; return v }
    func updateUIView(_ view: Mark, context: Context) {}
}

/// The width a conversation keeps in a wide window: the words, the cards and the message box stand in one column, the box as wide as
/// the desktop's (768).
enum ReadingColumn {
    static let width: CGFloat = 768 + 2 * ComposerMetrics.chatSide
}

extension View {
    /// Keeps this in the page's reading column, in its middle; a phone's page is narrower than that and stays as it is.
    func inReadingColumn() -> some View { frame(maxWidth: ReadingColumn.width).frame(maxWidth: .infinity) }
}

/// What a docked page has at its other side: a strip as the panel's, which takes the panel's place while it stands open.
struct DockedSide {
    let open: Bool
    let width: CGFloat
    /// Over the whole page, which stays as it is under it.
    var full = false
    let view: AnyView
}
#if DEBUG
/// The app busy for a moment right after a finger went down, once: `-holdAfterTouch` with the milliseconds.
@MainActor final class TouchHold {
    static let shared = TouchHold()
    private var ms = UserDefaults.standard.integer(forKey: "holdAfterTouch")
    func hold() {
        guard ms > 0 else { return }
        Thread.sleep(forTimeInterval: Double(min(ms, 1_000)) / 1_000)
        ms = 0
    }
}
#endif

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
    /// From this window width on, the panel stands beside the page for good (nil: never).
    let docksFrom: CGFloat?
    var side: DockedSide?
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
    @Environment(\.threadPresented) private var threadPresented
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    init(open: Binding<Bool>, width: CGFloat? = nil, side: DockedSide? = nil, fullWidth: Bool = false, docksFrom: CGFloat? = nil, edge: Bool = true, ground: Color? = nil, @ViewBuilder sidebar: () -> Sidebar, @ViewBuilder content: () -> Content) {
        _displayedOpen = State(initialValue: open.wrappedValue)
        _open = open; fixedWidth = width; self.fullWidth = fullWidth; self.docksFrom = docksFrom; self.side = side; self.edge = edge; self.ground = ground ?? Theme.panel; self.sidebar = sidebar(); self.content = content()
    }

    /// A swipe either opens or closes the panel, all the way: this far in its direction decides it, or a quick flick.
    static var swipe: CGFloat { 18 }
    static var flick: CGFloat { 40 }

    /// Whether a swipe that went this far (and would end there by its speed) opens a closed panel, or closes an open one.
    static func swipes(open: Bool, dx: CGFloat, predicted: CGFloat) -> Bool {
        let way: CGFloat = open ? -1 : 1
        return dx * way >= swipe || (dx * way > 0 && predicted * way >= flick)
    }

    /// The window's own safe area at its foot, without the keys.
    @State private var foot: CGFloat = 0

    public var body: some View {
        // Photos in the keyboard's place: the page doesn't shrink for the keys a search brings up over them. The open panel does, for its own search.
        let photos = PhotoKeys.shared.open && !open
        GeometryReader { safe in
            let frame = safe.frame(in: .global)
            let insets = safe.safeAreaInsets
            let docked = !PhoneOrientation.turnedForScreen && (docksFrom.map { frame.width >= $0 } ?? false)
            let swapped = docked && side?.open == true
            let before = docked && !swapped ? (fixedWidth ?? 0) : 0
            let beside = before + (swapped && side?.full != true ? side?.width ?? 0 : 0)
            let controls = safe.containerCornerInsets.topLeading
            // The page's words keep a readable width: what is measured from the page counts from that column.
            let column = docked ? min(frame.width - beside, ReadingColumn.width) : frame.width
            layers(insets: insets, docked: docked, lowered: docked ? min(controls.height, 40) : 0)
                // This reader already occupies the safe rectangle in window coordinates.
                .environment(\.pageBounds, CGRect(x: frame.minX + before + (frame.width - beside - column) / 2, y: frame.minY, width: column, height: frame.height))
                .environment(\.windowControls, controls)
                .background {
                    Color.clear.onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { foot = $0 }
                        .ignoresSafeArea(.keyboard)
                }
                .ignoresSafeArea(photos ? .all : .container)
        }
        .ignoresSafeArea(photos ? .keyboard : [], edges: .bottom)
    }

    /// `lowered`: how far the panel starts lower, under the window's own buttons.
    private func layers(insets: EdgeInsets, docked: Bool, lowered: CGFloat) -> some View {
        GeometryReader { geo in
            // Resolve against the stationary window. A concentric shape on the moving
            // page loses its leading radius as its distance from the edge increases.
            let measured = geo.concentricCornerRadii?.topLeading ?? 0
            let fallback = min(geo.size.width, geo.size.height) * 0.13
            let radius = measured > 0 ? measured : fallback
            // Beside the panel only the page's near side is rounded, with the window's own corner, as on the desktop; its far side is the window's.
            let swapped = docked && side?.open == true, aside = side?.width ?? 0
            let own = measured > 0 ? measured : 26
            let near = docked ? (swapped ? 0 : own) : radius, far = docked ? (swapped ? own : 0) : radius
            let card = UnevenRoundedRectangle(topLeadingRadius: near, bottomLeadingRadius: near, bottomTrailingRadius: far, topTrailingRadius: far, style: .continuous)
            let width = fullWidth ? geo.size.width - insets.leading - insets.trailing : fixedWidth ?? min(geo.size.width * 0.82, 340)
            // Reduce Motion: the page stays in place and the panel fades in over it, nothing slides.
            let travel = fullWidth ? geo.size.width : width
            let x = docked || reduceMotion ? 0 : (displayedOpen ? travel : 0)
            let out = docked || (reduceMotion ? displayedOpen : x > 0)
            let covers = open && !docked
            // The strips beside the page stay where they are when the keys come up: these lie over their foot.
            let still = EdgeInsets(top: insets.top, leading: insets.leading, bottom: foot, trailing: insets.trailing)
            // Closed, nothing of the panel's colour shows round the page's corners.
            let shows = out || open || settling
            ZStack(alignment: .leading) {
                shows ? ground : Theme.panel
                // Keep the portraits available behind the page until a closing snap finishes.
                if fixedWidth != nil || shows {
                    sidebar
                        .frame(width: width)
                        .frame(maxHeight: .infinity)
                        .padding(.top, lowered)
                        // Code's full-width navigation already avoids the keyboard. Using its
                        // height as padding again obscures the first result on a short phone.
                        .padding(docked || fullWidth ? still : insets)
                        .background(ground)
                        .ignoresSafeArea(docked ? .keyboard : [])
                        .environment(\.drawerFacesPaused, threadPresented || (!out && !settling))
                        .environment(\.drawerMoving, settling)
                        .allowsHitTesting(!threadPresented && !swapped && (open || docked))
                        .accessibilityElement(children: .contain)
                        .accessibilityHidden(threadPresented || swapped || (!open && !docked))
                        .accessibilityAddTraits(covers ? .isModal : [])
                        .accessibilityIdentifier("sidebar")
                        .opacity((reduceMotion ? displayedOpen || docked : shows) ? 1 : 0)
                        .offset(x: swapped ? -width : 0)
                        .zIndex(reduceMotion && !docked ? 2 : 0)
                        .transition(reduceMotion ? .opacity : .asymmetric(insertion: .identity, removal: .opacity))
                }
                content
                    .environment(\.drawerCoversPage, covers)
                    .environment(\.drawerDocked, docked)
                    .environment(\.windowTop, insets.top)
                    .allowsHitTesting(!covers && !(swapped && side?.full == true))
                    .accessibilityHidden(true, isEnabled: covers || (swapped && side?.full == true))
                    .background(Theme.panel)
                    // The page steps back behind a light veil while the panel is open; it comes and goes with the slide.
                    .overlay { Color.white.opacity(displayedOpen && !docked ? (scheme == .dark ? 0.12 : 0.55) : 0).allowsHitTesting(false) }
                    .overlay {
                        // The card while the panel is open: a tap or a swipe back closes it.
                        if covers {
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
                    .wholeWithAttachedKeys()
                    .offset(x: x)
                    .padding(.leading, docked && !swapped ? insets.leading + width : 0)
                    .padding(.trailing, swapped && side?.full != true ? insets.trailing + aside : 0)
                    .zIndex(1)
                // iPadOS still lists a scrolled-off strip's buttons even when its outer container is
                // accessibilityHidden. Keep the space and selection, but not the controls, under a thread.
                if docked, let side, !threadPresented {
                    let whole = swapped && side.full
                    side.view.frame(width: whole ? geo.size.width - insets.leading - insets.trailing : aside).frame(maxHeight: .infinity).padding(whole ? still : EdgeInsets(top: still.top, leading: 0, bottom: still.bottom, trailing: still.trailing))
                        .background { if whole { ground } }
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .ignoresSafeArea(.keyboard)
                        .offset(x: swapped ? 0 : aside + insets.trailing)
                        .zIndex(whole ? 2 : 0)
                        .accessibilityHidden(!swapped)
                        .allowsHitTesting(swapped)
                }
            }
            .animation(reduceMotion || Motion.stillForTests ? nil : .smooth(duration: 0.32), value: swapped ? (side?.full == true ? geo.size.width : aside) : 0)
            .gesture(HorizontalPan(leftward: open, enabled: !threadPresented && !docked && (open || edge), changed: { _, gone in
                guard !swiped, Self.swipes(open: open, dx: gone, predicted: gone) else { return }
                swiped = true
                open.toggle()
            }, ended: { gone, predicted in
                if !swiped, Self.swipes(open: open, dx: gone, predicted: predicted) { open.toggle() }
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
    @Environment(\.drawerDocked) private var docked
    public init(label: String = "Open the side panel", rail: Bool = false, action: @escaping () -> Void) { self.label = label; self.rail = rail; self.action = action }
    public var body: some View {
        if !docked {
            Button(action: action) { if rail { RailChevrons() } else { MossGlyph(.sidebar, size: 22) } }
                .accessibilityLabel(phoneText(label))
                .accessibilityIdentifier("sidebar-open")
        }
    }
}
