import SwiftUI

/// The session's menu, in the system's popover: as tall as its entries, where the system's own menu stops at a part of the screen.
/// It scrolls only where the screen or the letters are too large for it, and then its edge fades.
struct SessionMenu: View {
    struct Entry: Identifiable {
        var id: String { title }
        let title: String
        let icon: MossIcon
        var removes = false
        var off = false
        /// The entries it opens in the menu's place, as the system's own menus do.
        var inner: [Entry] = []
        let act: () -> Void

        /// One row for all of them. A single one needs no row before it.
        static func folded(_ title: String, icon: MossIcon, _ entries: [Entry]) -> [Entry] {
            entries.count < 2 ? entries : [Entry(title: title, icon: icon, inner: entries) {}]
        }
    }
    struct Group: Identifiable {
        let id: Int
        var title: String?
        let entries: [Entry]
        /// These share one row where the letters let them.
        var beside: [Entry] = []
    }
    let groups: [Group]
    /// The room there is for it.
    let height: CGFloat
    let choose: (Entry) -> Void
    @Environment(\.dynamicTypeSize) private var letters
    @State private var inside: Entry?

    var body: some View {
        AsTallAsItsOwn(limit: height) {
            ViewThatFits(in: .vertical) {
                rows
                ScrollView(.vertical) { rows }.scrollIndicators(.hidden).modifier(FadesWhereItGoesOn())
            }
            // What an entry opens begins at its top, however far the menu was scrolled.
            .id(inside?.id)
        }
        // At the accessibility sizes it takes the room there is, so a word stays whole.
        .frame(width: letters.isAccessibilitySize ? 340 : 260)
        .accessibilityElement(children: .contain).accessibilityIdentifier("session-menu")
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let inside {
                row(inside, trailing: .chevronDown) { self.inside = nil }
                    .fontWeight(.semibold).accessibilityHint(phoneText("Back")).accessibilityIdentifier("session-menu-back")
                line
                ForEach(inside.inner) { entry in row(entry) { choose(entry) } }
            } else {
                ForEach(groups) { group in
                    if group.id != groups.first?.id { line }
                    if let title = group.title {
                        Text(title).font(.footnote.weight(.medium)).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
                            .padding(.horizontal, 24).frame(minHeight: 26).accessibilityAddTraits(.isHeader)
                    }
                    ForEach(group.entries) { entry in
                        row(entry, trailing: entry.inner.isEmpty ? nil : .chevronRight) {
                            if entry.inner.isEmpty { choose(entry) } else { inside = entry }
                        }
                    }
                    if !group.beside.isEmpty {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 0) { ForEach(group.beside) { entry in row(entry, half: true) { choose(entry) }.lineLimit(1) }; Spacer(minLength: 0) }
                            VStack(spacing: 0) { ForEach(group.beside) { entry in row(entry) { choose(entry) } } }
                        }
                    }
                }
            }
        }
        .padding(.vertical, 10)
    }

    private var line: some View { Divider().padding(.horizontal, 24).padding(.vertical, 8) }

    private func row(_ entry: Entry, trailing: MossIcon? = nil, half: Bool = false, press: @escaping () -> Void) -> some View {
        Button(action: press) {
            HStack(spacing: half ? 10 : 14) {
                MossGlyph(entry.icon, size: 20).accessibilityHidden(true)
                Text(entry.title).font(.body).foregroundStyle(entry.removes ? Color.red : Color.primary)
                // Beside another one it is as wide as its word: of two equal halves the longer word lost its end.
                if !half { Spacer(minLength: 0) }
                if let trailing { MossGlyph(trailing, size: 16).accessibilityHidden(true) }
            }
            .padding(.leading, 24).padding(.trailing, half ? 8 : 24).frame(maxWidth: half ? nil : .infinity, minHeight: 42, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(entry.off).accessibilityLabel(entry.title)
    }
}

/// Its content's own height, and never more than the limit or the room offered. (A frame's `maxHeight` takes all the room it is offered.)
struct AsTallAsItsOwn: Layout {
    let limit: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let own = subviews.first?.sizeThatFits(.init(width: proposal.width, height: nil)) ?? .zero
        return CGSize(width: own.width, height: min(own.height, limit, proposal.height ?? .infinity))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: .init(bounds.size))
    }
}

/// A scrolled list fades at the edge it goes on behind.
struct FadesWhereItGoesOn: ViewModifier {
    private struct More: Equatable { var above = false, below = false }
    @State private var more = More(above: false, below: true)

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: More.self) {
                More(above: $0.contentOffset.y > 1, below: $0.contentOffset.y + $0.containerSize.height < $0.contentSize.height - 1)
            } action: { _, now in more = now }
            .mask {
                VStack(spacing: 0) {
                    LinearGradient(colors: [more.above ? .clear : .black, .black], startPoint: .top, endPoint: .bottom).frame(height: 36)
                    Rectangle().fill(.black)
                    LinearGradient(colors: [.black, more.below ? .clear : .black], startPoint: .top, endPoint: .bottom).frame(height: 36)
                }
            }
    }
}
