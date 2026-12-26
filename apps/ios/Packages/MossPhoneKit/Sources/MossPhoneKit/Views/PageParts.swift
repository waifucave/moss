import SwiftUI

/// The search at a page's foot, in glass: what is typed narrows the page.
struct PageSearch: View {
    @Binding var words: String
    let prompt: String, id: String
    @FocusState.Binding var typing: Bool
    var body: some View {
        HStack(spacing: 10) {
            MossGlyph(.search, size: 22).foregroundStyle(Color.primary)
            TextField("", text: $words, prompt: Text(prompt).foregroundStyle(Theme.subtle)).focused($typing).submitLabel(.search).autocorrectionDisabled()
                .accessibilityIdentifier(id)
            if !words.isEmpty {
                Button { words = "" } label: { MossGlyph(.close, size: 18).foregroundStyle(Theme.subtle).frame(width: 30, height: 44).contentShape(.rect) }.buttonStyle(.plain).accessibilityLabel("Clear")
            }
        }
        .padding(.leading, 14).padding(.trailing, 8).frame(height: 46).contentShape(.capsule).onTapGesture { typing = true }
        .glassEffect(.regular.interactive(), in: .capsule)
        // (So large that they still stand whole in it; the page itself grows on.)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

/// The tabs over a page's cards: one word each, the picked one on a grey ground. Where they don't fit they are moved sideways.
struct PageTabs<Choice: Hashable>: View {
    let items: [(Choice, String)]
    @Binding var picked: Choice
    /// In the strip beside a page.
    var small = false
    var body: some View {
        ScrollViewReader { at in
            ScrollView(.horizontal) {
                HStack(spacing: small ? 0 : 4) {
                    ForEach(items, id: \.0) { choice, name in
                        Button { withAnimation(.snappy(duration: 0.2)) { picked = choice; at.scrollTo(choice) } } label: {
                            Text(name).font((small ? Font.subheadline : .body).weight(.medium)).foregroundStyle(picked == choice ? Color.primary : Theme.subtle)
                                .padding(.horizontal, small ? 11 : 14).frame(height: small ? 34 : 40)
                                .background(picked == choice ? Color(uiColor: .secondarySystemFill) : .clear, in: .capsule).contentShape(.capsule)
                        }
                        .buttonStyle(.plain).hoverEffect(.highlight).accessibilityAddTraits(picked == choice ? .isSelected : []).id(choice)
                    }
                }
            }
            .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal).scrollClipDisabled(!small)
            // Where they go on past the strip's edge they fade there instead of being cut.
            .contentMargins(.trailing, small ? 28 : 0, for: .scrollContent)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .mask { if small { HStack(spacing: 0) { Color.black; LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 28) } } else { Rectangle().padding(-60) } }
        }
    }
}
