import SwiftUI

/// The two pills of the card: ink for the first thing to try, soft for the rest.
struct StartPill: ButtonStyle {
    var primary = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium)).multilineTextAlignment(.center)
            .foregroundStyle(primary ? Color(uiColor: .systemBackground) : .primary)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(primary ? Theme.inverse : Theme.softButton, in: Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// What the connecting screen has to say, in the system's own sheet. One sheet stays up while its words change. Closed by
/// the person it stays away until the state changes.
struct StartCard<Actions: View>: ViewModifier {
    let phase: DaybreakPhase
    let shown: Bool
    let title: String
    let detail: String
    /// The environment says the pairing is gone. Told in the same state as "can't reach", so it is said even to someone who
    /// closed that card.
    let gone: Bool
    /// Something the card opened (pairing) is up: the card stays under it.
    let held: Bool
    @ViewBuilder let actions: () -> Actions
    @Environment(\.startStage) private var stage
    @State private var closed: DaybreakPhase?

    private var speaks: Bool { phase == .waiting || phase == .unavailable || phase == .offline }

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: Binding(get: { shown && speaks && (held || closed != phase) }, set: { if !$0 { closed = phase } })) {
                StartCardFace(title: title, detail: detail, close: { closed = phase }, actions: actions)
                    .onAppear { stage?.cardUp = true }
                    .onDisappear { stage?.cardUp = false }
            }
            .onChange(of: phase) { if closed != phase { closed = nil } }
            .onChange(of: gone) { if gone { closed = nil } }
    }
}

private struct StartCardFace<Actions: View>: View {
    let title: String
    let detail: String
    let close: () -> Void
    @ViewBuilder let actions: () -> Actions
    @State private var height: CGFloat = 230
    @AccessibilityFocusState private var heard: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ScrollView {
            VStack(spacing: 6) {
                Text(title).font(.title3.weight(.semibold))
                    .accessibilityAddTraits(.isHeader).accessibilityFocused($heard).accessibilitySortPriority(1)
                Text(detail).font(.subheadline).foregroundStyle(Theme.subtle)
                VStack(spacing: 8) { actions() }.padding(.top, 14)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 20).padding(.top, 48)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .overlay(alignment: .topTrailing) {
            Button(action: close) {
                MossGlyph(.close, size: 16).foregroundStyle(Theme.subtle).frame(width: 32, height: 32).background(Theme.softButton, in: Circle())
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel("Close").padding(8)
        }
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.hidden)
        .modifier(SolidGround(on: typeSize.isAccessibilitySize))
        .presentationBackgroundInteraction(.enabled)
        .accessibilityElement(children: .contain).accessibilityIdentifier("start-card")
        .onAppear { heard = true }
        .onChange(of: title) { AccessibilityNotification.Announcement(title).post() }
    }
}

/// At the largest text sizes the page behind is made of letters as heavy as the card's own, and they show through its glass:
/// there the card stands on a solid ground. At every other size it stays the system's glass.
private struct SolidGround: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View {
        if on { content.presentationBackground(Color(uiColor: .systemBackground)) } else { content }
    }
}
