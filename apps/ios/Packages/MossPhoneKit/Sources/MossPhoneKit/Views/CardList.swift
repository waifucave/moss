import SwiftUI

extension Color {
    /// The ground of a page of cards: the screen's own black or white, in a sheet too (the system's is greyer there on dark).
    static let cardsPage = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .black : .white })
}
extension ContainerValues {
    /// Where a row's words begin, from the card's edge: the line under it begins there.
    @Entry var wordsBegin: CGFloat = 18
    /// Words about a card, which stand under it.
    @Entry var isCardNote = false
}
extension View {
    func cardNote() -> some View { font(.footnote).containerValue(\.isCardNote, true) }
}

/// A list of settings as cards: each section a card with the rim, its rows parted by thin lines, its title over it and its words under it.
struct CardList<Content: View>: View {
    @ViewBuilder let content: () -> Content
    static var margin: CGFloat { 19 }
    /// From the page's edge to the cards: on a page wider than the reading column they stand in it.
    @State private var side: CGFloat = 19

    var body: some View {
        List {
            Group {
                ForEach(sections: content()) { section in
                    if !section.header.isEmpty {
                        section.header
                            .listRowInsets(.init(top: 22, leading: side + 18, bottom: 6, trailing: side + 18))
                            .listRowBackground(Color.clear)
                    }
                    let rows = section.content.filter { !$0.containerValues.isCardNote }, first = rows.first?.id, last = rows.last?.id
                    ForEach(rows) { row in
                        row
                            .frame(minHeight: 44)
                            .listRowInsets(.init(top: 5, leading: side + 18, bottom: 5, trailing: side + 16))
                            .listRowBackground(RowCard(first: row.id == first, last: row.id == last, line: row.containerValues.wordsBegin, side: side))
                    }
                    // A section with no title gives its words among its rows.
                    ForEach(section.content.filter(\.containerValues.isCardNote) + Array(section.footer)) { words in
                        words
                            .listRowInsets(.init(top: 8, leading: side + 18, bottom: 0, trailing: side + 18))
                            .listRowBackground(Color.clear)
                    }
                    if !section.content.isEmpty { Color.clear.frame(height: 26).listRowInsets(.init()).listRowBackground(Color.clear).accessibilityHidden(true) }
                }
            }
            .listRowSeparator(.hidden)
            .listSectionSeparator(.hidden)
        }
        .listStyle(.plain)
        .onGeometryChange(for: CGFloat.self, of: { max(Self.margin, ($0.size.width - ReadingColumn.width) / 2 + Self.margin) }) { side = $0 }
        .environment(\.defaultMinListRowHeight, 1)
        .scrollContentBackground(.hidden)
        .background(Color.cardsPage)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .toolbarBackground(.hidden, for: .navigationBar)
        .tint(Theme.accent)
    }
}

/// A row's part of its card: the whole card, cut at the row.
private struct RowCard: View {
    let first: Bool, last: Bool
    let line: CGFloat, side: CGFloat
    private static let beyond: CGFloat = 60
    var body: some View {
        RoundedRectangle(cornerRadius: 25, style: .continuous).fill(Theme.botBubble)
            .cardRim(25)
            .padding(.top, first ? 0 : -Self.beyond).padding(.bottom, last ? 0 : -Self.beyond)
            .overlay(alignment: .bottom) { if !last { BubbleRim.colour.frame(height: 0.5).padding(.leading, line) } }
            .padding(.horizontal, side)
            .clipped()
    }
}
