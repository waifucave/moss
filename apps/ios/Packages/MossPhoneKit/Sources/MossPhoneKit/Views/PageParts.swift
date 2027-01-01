import SwiftUI

/// The search at a page's foot, in glass: what is typed narrows the page. It grows with the letters; its signs keep their size.
struct PageSearch: View {
    @Binding var words: String
    let prompt: String, id: String
    @FocusState.Binding var typing: Bool
    @Environment(\.dynamicTypeSize) private var letters
    /// The field, and at the largest letters its hint behind it on as many lines as it takes: the field's own would be cut.
    @ViewBuilder private var field: some View {
        let large = letters.isAccessibilitySize
        ZStack(alignment: .leading) {
            if large { Text(prompt).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).opacity(words.isEmpty ? 1 : 0).accessibilityHidden(true) }
            TextField("", text: $words, prompt: large ? nil : Text(prompt).foregroundStyle(Theme.subtle)).focused($typing).submitLabel(.search).autocorrectionDisabled()
                .accessibilityLabel(prompt).accessibilityIdentifier(id).accessibilityAddTraits(.isSearchField)
        }
    }
    var body: some View {
        HStack(spacing: 10) {
            MossGlyph(.search, size: 22).foregroundStyle(Color.primary).dynamicTypeSize(...ComposerMetrics.iconCap)
            field
            if !words.isEmpty {
                Button { words = "" } label: { MossGlyph(.close, size: 18).foregroundStyle(Theme.subtle).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 44, height: 44).contentShape(.rect) }.buttonStyle(.plain).accessibilityLabel("Clear")
            }
        }
        .padding(.leading, 14).padding(.trailing, 8).padding(.vertical, letters.isAccessibilitySize ? 6 : 0).frame(minHeight: 46).contentShape(.rect(cornerRadius: 23)).onTapGesture { typing = true }
        .glassEffect(.regular.interactive(), in: letters.isAccessibilitySize ? AnyShape(.rect(cornerRadius: 30, style: .continuous)) : AnyShape(.capsule))
    }
}

/// The tabs over a page's cards: one word each, the picked one on a grey ground. Where they don't fit they are moved sideways.
struct PageTabs<Choice: Hashable>: View {
    let items: [(Choice, String)]
    @Binding var picked: Choice
    /// In the strip beside a page.
    var small = false
    /// Takes one away, from its menu.
    var close: ((Choice) -> Void)? = nil
    @Environment(\.dynamicTypeSize) private var letters

    private func tabs(_ at: ScrollViewProxy?) -> some View {
        ForEach(items, id: \.0) { choice, name in
            Button { withAnimation(.snappy(duration: 0.2)) { picked = choice; at?.scrollTo(choice) } } label: {
                Text(name).font((small ? Font.subheadline : .body).weight(.medium)).foregroundStyle(picked == choice ? Color.primary : Theme.subtle)
                    .padding(.horizontal, small ? 11 : 14).padding(.vertical, 4).frame(minWidth: 44, minHeight: 44)
                    .background(picked == choice ? Color(uiColor: .secondarySystemFill) : .clear, in: .capsule).contentShape(.capsule)
            }
            .buttonStyle(.plain).hoverEffect(.highlight).accessibilityAddTraits(picked == choice ? .isSelected : []).id(choice)
            .modifier(ClosesTab(close: close.map { close in { close(choice) } }))
        }
    }

    var body: some View {
        if letters.isAccessibilitySize {
            VisualFlow(spacing: 4) { tabs(nil) }
        } else {
            ScrollViewReader { at in
                ScrollView(.horizontal) {
                    HStack(spacing: small ? 0 : 4) { tabs(at) }
                }
                .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal).scrollClipDisabled(!small)
                // (Right under the clock's row the system's soft edge would lie over the tabs themselves.)
                .scrollEdgeEffectHidden(true, for: .vertical)
                // Where they go on past the strip's edge they fade there instead of being cut.
                .contentMargins(.trailing, small ? 28 : 0, for: .scrollContent)
                .mask { if small { HStack(spacing: 0) { Color.black; LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 28) } } else { Rectangle().padding(-60) } }
            }
        }
    }
}

private struct ClosesTab: ViewModifier {
    let close: (() -> Void)?
    func body(content: Content) -> some View {
        if let close {
            content.contextMenu { Button(phoneText("Close tab"), moss: .close, action: close) }.accessibilityAction(named: phoneText("Close tab"), close)
        } else { content }
    }
}
