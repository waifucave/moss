import SwiftUI

/// A side panel revealed behind the page (ours: the SDK has no slide-aside container on a phone; its split view and sidebar
/// tab view collapse to a stack at compact width): the whole page (its bars, list, composer) slides to the right as one card
/// with the display's rounded corners (the system's concentric shape) and a soft edge shadow, and the panel shows on the darker ground behind it. It opens by its button or
/// a swipe that starts at the very left edge (a 20 pt strip, so wide code and text selection keep every other drag); it closes on
/// a pick, a tap on the card, or a swipe back. The motion follows the finger; Reduce Motion gives a plain cross-fade. While it is
/// open the card takes no touches but the one that closes it, and VoiceOver reads the panel.
public struct SideDrawer<Sidebar: View, Content: View>: View {
    @Binding var open: Bool
    /// The panel's width (nil: most of the screen, for a list; MOSS's host rail passes its own thin width).
    let fixedWidth: CGFloat?
    /// Whether a swipe from the very left edge opens it: off while a page is pushed, where that swipe is the system's Back.
    let edge: Bool
    let sidebar: Sidebar
    let content: Content
    @GestureState private var drag: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(open: Binding<Bool>, width: CGFloat? = nil, edge: Bool = true, @ViewBuilder sidebar: () -> Sidebar, @ViewBuilder content: () -> Content) {
        _open = open; fixedWidth = width; self.edge = edge; self.sidebar = sidebar(); self.content = content()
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
        GeometryReader { geo in
            let width = fixedWidth ?? min(geo.size.width * 0.82, 340)
            // Reduce Motion: the page stays in place and the panel fades in over it, nothing slides.
            let x = reduceMotion ? 0 : Self.shown(open: open, drag: drag, width: width)
            let out = reduceMotion ? open : x > 0
            ZStack(alignment: .leading) {
                // The ground behind the card, and the panel on it (drawn only while it shows: a list kept off screen stays in
                // the accessibility tree).
                Color(uiColor: .secondarySystemBackground)
                if out || open {
                    sidebar
                        .frame(width: width)
                        .frame(maxHeight: .infinity)
                        .background(reduceMotion ? Color(uiColor: .secondarySystemBackground) : Color.clear)
                        .accessibilityAddTraits(.isModal)
                        .accessibilityIdentifier("sidebar")
                        .zIndex(reduceMotion ? 2 : 0)
                        .transition(.opacity)
                }
                content
                    .allowsHitTesting(!open)
                    .accessibilityHidden(open)
                    // The system's concentric shape: full screen, its corners are the display's own.
                    .clipShape(out && !reduceMotion ? AnyShape(ConcentricRectangle()) : AnyShape(Rectangle()))
                    .shadow(color: .black.opacity(out && !reduceMotion ? 0.18 : 0), radius: 18, x: -4)
                    .overlay {
                        // The card while the panel is open: a tap or a swipe back closes it.
                        if open {
                            Color.clear.contentShape(Rectangle())
                                .onTapGesture { open = false }
                                .accessibilityHidden(true)
                        }
                    }
                    .offset(x: x)
                    .zIndex(1)
                if !open && edge {
                    // The edge strip: a swipe that starts here pulls the page aside.
                    Color.clear.frame(width: 20).contentShape(Rectangle())
                        .gesture(DragGesture(minimumDistance: 8)
                            .updating($drag) { v, s, _ in s = max(0, v.translation.width) }
                            .onEnded { v in open = Self.settles(open: false, translation: v.translation.width, predicted: v.predictedEndTranslation.width, width: width) })
                        .accessibilityHidden(true)
                        .zIndex(3)
                }
            }
            .simultaneousGesture(DragGesture(minimumDistance: 16)
                .updating($drag) { v, s, _ in if open, abs(v.translation.width) > abs(v.translation.height) { s = min(0, v.translation.width) } }
                .onEnded { v in
                    guard open, abs(v.translation.width) > abs(v.translation.height) else { return }
                    open = Self.settles(open: true, translation: v.translation.width, predicted: v.predictedEndTranslation.width, width: width)
                })
            .animation(reduceMotion ? .easeInOut(duration: 0.2) : .smooth(duration: 0.32), value: open)
            .accessibilityAction(.escape) { if open { open = false } }
        }
        // The card covers the whole display (under the status bar and the home indicator too), so its corners are the screen's;
        // what is inside still keeps to the safe area.
        .ignoresSafeArea()
    }
}

/// The button at a page's top left that opens the sessions list.
public struct SidebarButton: View {
    let label: String
    let action: () -> Void
    public init(label: String = "Sessions", action: @escaping () -> Void) { self.label = label; self.action = action }
    public var body: some View {
        Button(action: action) { Image(systemName: "sidebar.leading") }
            .accessibilityLabel(label)
            .accessibilityIdentifier("sidebar-open")
    }
}
