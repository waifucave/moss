import SwiftUI

/// A list that slides in from the left over the page (MOSS Code's sessions). It opens by its button or a swipe that starts at
/// the very left edge (a 20 pt strip, so the bar's own scroll, wide code and text selection keep every other drag); it closes
/// on a pick, a tap beside it, or a swipe back to the left. While it is open the page under it is dimmed and takes no touches.
public struct SideDrawer<Sidebar: View, Content: View>: View {
    @Binding var open: Bool
    let sidebar: Sidebar
    let content: Content
    @GestureState private var drag: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(open: Binding<Bool>, @ViewBuilder sidebar: () -> Sidebar, @ViewBuilder content: () -> Content) {
        _open = open; self.sidebar = sidebar(); self.content = content()
    }

    /// How far the list is out, from 0 (hidden) to `width` (open), following a drag in progress.
    static func shown(open: Bool, drag: CGFloat, width: CGFloat) -> CGFloat {
        max(0, min(width, (open ? width : 0) + drag))
    }

    /// Where a drag that ended leaves the list: past a third of its width (or flung past half) it goes the drag's way.
    static func settles(open: Bool, translation: CGFloat, predicted: CGFloat, width: CGFloat) -> Bool {
        if open { return !(translation < -width / 3 || predicted < -width / 2) }
        return translation > width / 3 || predicted > width / 2
    }

    public var body: some View {
        GeometryReader { geo in
            let width = min(geo.size.width * 0.86, 360)
            let x = Self.shown(open: open, drag: drag, width: width)
            ZStack(alignment: .leading) {
                content
                    .allowsHitTesting(!open)
                    .accessibilityHidden(open)
                Color.black.opacity(0.28 * x / width)
                    .ignoresSafeArea()
                    .allowsHitTesting(open)
                    .onTapGesture { open = false }
                    .accessibilityHidden(true)
                if !open {
                    // The edge strip: a swipe that starts here pulls the list out.
                    Color.clear.frame(width: 20).contentShape(Rectangle())
                        .gesture(DragGesture(minimumDistance: 8)
                            .updating($drag) { v, s, _ in s = max(0, v.translation.width) }
                            .onEnded { v in open = Self.settles(open: false, translation: v.translation.width, predicted: v.predictedEndTranslation.width, width: width) })
                        .accessibilityHidden(true)
                }
                // Not drawn while it is away: a list's rows and section headers stay in the tree when it is only moved off
                // screen, hidden or transparent.
                if open || x > 0 {
                sidebar
                    .frame(width: width)
                    .frame(maxHeight: .infinity)
                    .background(Color(uiColor: .systemBackground).ignoresSafeArea())
                    .shadow(color: .black.opacity(x > 0 ? 0.12 : 0), radius: 12)
                    .offset(x: x - width)
                    .transition(.move(edge: .leading))
                    .accessibilityHidden(!open)
                    .accessibilityAddTraits(.isModal)
                    .accessibilityIdentifier("sidebar")
                    .simultaneousGesture(DragGesture(minimumDistance: 16)
                        .updating($drag) { v, s, _ in if open, abs(v.translation.width) > abs(v.translation.height) { s = min(0, v.translation.width) } }
                        .onEnded { v in
                            guard open, abs(v.translation.width) > abs(v.translation.height) else { return }
                            open = Self.settles(open: true, translation: v.translation.width, predicted: v.predictedEndTranslation.width, width: width)
                        })
                }
            }
            .animation(reduceMotion ? .none : .snappy(duration: 0.28), value: open)
            .accessibilityAction(.escape) { if open { open = false } }
        }
    }
}

/// The button at a page's top left that opens the sessions list.
public struct SidebarButton: View {
    let action: () -> Void
    public init(action: @escaping () -> Void) { self.action = action }
    public var body: some View {
        Button(action: action) { Image(systemName: "sidebar.leading") }
            .accessibilityLabel("Sessions")
            .accessibilityIdentifier("sidebar-open")
    }
}
