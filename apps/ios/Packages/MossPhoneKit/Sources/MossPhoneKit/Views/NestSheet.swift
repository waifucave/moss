import SwiftUI

/// Puts a session under another one: the sessions it can stand under, the last used first, each with its folder, and a search over both.
struct NestSheet: View {
    let places: [SessionRow]
    /// The one it stands under now.
    let under: String?
    let pick: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var letters
    @State private var query = ""

    private var found: [SessionRow] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace)
        return places.filter { row in
            let own = ((row.title ?? phoneText(row.untitled)) + " " + row.project).lowercased()
            return words.allSatisfy { own.contains($0) }
        }
    }

    var body: some View {
        // With very large letters the folder stands under the name.
        let line = letters.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        NavigationStack {
            List(found) { row in
                let name = row.title ?? phoneText(row.untitled), folder = row.project.isEmpty ? phoneText("No folder") : row.project
                Button {
                    dismiss()
                    pick(row.id)
                } label: {
                    HStack(spacing: 12) {
                        line {
                            Text(name).fadesWhenLong(alwaysFade: true).frame(maxWidth: .infinity, alignment: .leading)
                            Text(folder).foregroundStyle(Theme.subtle).lineLimit(1).fixedSize()
                        }
                        if row.id == under { MossGlyph(.check, size: 18) }
                    }
                    .frame(minHeight: 32).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(name).accessibilityValue(folder)
                .accessibilityAddTraits(row.id == under ? [.isButton, .isSelected] : .isButton)
                .accessibilityIdentifier("nest-under-" + row.id)
            }
            .listStyle(.plain)
            .overlay { if found.isEmpty { ContentUnavailableView.search(text: query) } }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: phoneText("Search sessions"))
            .navigationTitle("Nest under").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(.primary)
        .presentationDetents([.medium, .large])
        // Its words stand over a conversation: a bright bubble doesn't shine through them.
        .presentationBackground(Color(uiColor: .systemBackground))
        .accessibilityIdentifier("nest-sheet")
    }
}
